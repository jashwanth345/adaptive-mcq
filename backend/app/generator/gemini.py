"""Bounded server-side Gemini adapter. Keys and provider errors never enter responses."""
import json
import re
import time
import math
import threading
from datetime import datetime, timezone
from email.utils import parsedate_to_datetime

import httpx
from pydantic import ValidationError

from .client import fail
from .schemas import Generated
from .pacing import shared_pacer

API_ORIGIN = "https://generativelanguage.googleapis.com/v1beta"


def retry_after_seconds(value):
    if not value:
        return None
    try:
        if value.strip().isdigit():
            return min(int(value), 86400)
        target = parsedate_to_datetime(value)
        if target.tzinfo is None:
            target = target.replace(tzinfo=timezone.utc)
        return min(86400, max(0, math.ceil((target - datetime.now(timezone.utc)).total_seconds())))
    except (TypeError, ValueError, OverflowError):
        return None


class GeminiGenerator:
    def __init__(self, settings, *, transport=None):
        self.settings = settings
        self.transport = transport
        self._inspection = None
        self._inspected_at = 0
        self._http_client = None
        self._http_client_transport = None
        self._http_client_lock = threading.Lock()

    def _client(self):
        # Reuse TLS connections across the many small generation/review calls.
        # The one-minute keep-alive exceeds the normal request pacing interval.
        with self._http_client_lock:
            if self._http_client is not None and self._http_client_transport is not self.transport:
                self._http_client.close()
                self._http_client = None
            if self._http_client is None:
                self._http_client = httpx.Client(
                    base_url=API_ORIGIN,
                    trust_env=False,
                    follow_redirects=False,
                    transport=self.transport,
                    limits=httpx.Limits(
                        max_connections=4,
                        max_keepalive_connections=3,
                        keepalive_expiry=60,
                    ),
                    headers={"x-goog-api-key": self.settings.gemini_api_key.get_secret_value()},
                )
                self._http_client_transport = self.transport
            return self._http_client

    def close(self):
        with self._http_client_lock:
            if self._http_client is not None:
                self._http_client.close()
                self._http_client = None
                self._http_client_transport = None

    def configured(self):
        if self.settings.local_only:
            raise fail("GENERATOR_CLOUD_DISABLED")
        if not self.settings.gemini_api_key.get_secret_value().strip():
            raise fail("GENERATOR_API_KEY_MISSING")
        if not re.fullmatch(r"gemini-[a-zA-Z0-9.-]+", self.settings.generator_model):
            raise fail("GENERATOR_MODEL_UNSUPPORTED")

    def request(self, suffix="", body=None, *, timeout=8):
        self.configured()
        path = f"/models/{self.settings.generator_model}{suffix}"
        if body is not None:
            shared_pacer.wait(self.settings.gemini_api_key.get_secret_value(),
                              self.settings.generator_model, self.settings.gemini_requests_per_minute)
        try:
            client = self._client()
            with client.stream(
                "GET" if body is None else "POST",
                path,
                json=body,
                timeout=httpx.Timeout(timeout, connect=5),
            ) as response:
                if response.status_code != 200:
                    code = {400: "REQUEST_REJECTED", 401: "API_KEY_INVALID", 403: "API_ACCESS_DENIED",
                            404: "MODEL_MISSING", 408: "TIMEOUT", 429: "RATE_LIMITED",
                            503: "OVERLOADED", 504: "TIMEOUT"}.get(response.status_code, "SERVICE_ERROR")
                    error = fail("GENERATOR_" + code, 429 if response.status_code == 429 else 503)
                    error.retry_after = retry_after_seconds(response.headers.get("Retry-After"))
                    raise error
                data = bytearray()
                for part in response.iter_bytes():
                    data.extend(part)
                    if len(data) > 1024 * 1024:
                        raise fail("GENERATOR_RESPONSE_TOO_LARGE")
                result = json.loads(data)
                if not isinstance(result, dict):
                    raise fail("GENERATOR_INVALID_OUTPUT", 422)
                return result
        except httpx.TimeoutException:
            raise fail("GENERATOR_TIMEOUT") from None
        except httpx.HTTPError:
            raise fail("GENERATOR_OFFLINE") from None
        except (ValueError, UnicodeError):
            raise fail("GENERATOR_INVALID_OUTPUT", 422) from None

    def inspect(self):
        self.configured()
        if self._inspection is not None and time.monotonic() - self._inspected_at < 60:
            return self._inspection
        result = self.request()
        methods = result.get("supportedGenerationMethods", [])
        if "generateContent" not in methods:
            raise fail("GENERATOR_MODEL_UNSUPPORTED")
        self._inspection = {"model": self.settings.generator_model, "provider": "google_gemini", "hardware": {}}
        self._inspected_at = time.monotonic()
        return self._inspection

    def generate(self, prompt, prompt_tokens, *, schema=Generated, seed=42):
        self.configured()
        if not isinstance(prompt, dict) or set(prompt) != {"system", "user"}:
            raise fail("GENERATOR_INVALID_OUTPUT", 422)
        # Conservative byte bound keeps requests bounded without a Qwen tokenizer.
        if prompt_tokens + self.settings.gemini_output_tokens > self.settings.gemini_context_tokens:
            raise fail("GENERATOR_CONTEXT_LIMIT", 422)
        body = {
            "systemInstruction": {"parts": [{"text": prompt["system"]}]},
            "contents": [{"role": "user", "parts": [{"text": prompt["user"]}]}],
            "generationConfig": {
                "responseMimeType": "application/json",
                "responseJsonSchema": schema.model_json_schema(),
                "maxOutputTokens": self.settings.gemini_output_tokens,
                "thinkingConfig": {"thinkingLevel": "LOW", "includeThoughts": False},
            },
        }
        started = time.monotonic()
        reply = self.request(":generateContent", body, timeout=self.settings.gemini_timeout_seconds)
        try:
            if reply.get("promptFeedback", {}).get("blockReason"):
                raise fail("GENERATOR_BLOCKED", 422)
            candidates = reply.get("candidates", [])
            if len(candidates) != 1:
                raise fail("GENERATOR_INVALID_OUTPUT", 422)
            candidate = candidates[0]
            if candidate.get("finishReason") == "MAX_TOKENS":
                raise fail("GENERATOR_TRUNCATED", 422)
            if candidate.get("finishReason") != "STOP":
                raise fail("GENERATOR_BLOCKED", 422)
            parts = candidate["content"]["parts"]
            output = "".join(part["text"] for part in parts if "text" in part and not part.get("thought"))
            result = schema.model_validate_json(output)
            version = reply.get("modelVersion")
            if not isinstance(version, str) or not re.fullmatch(r"[a-zA-Z0-9._:/-]{1,150}", version):
                version = None
            usage = reply.get("usageMetadata", {})
            usage = {key: value for key, value in usage.items() if key in {
                "promptTokenCount", "candidatesTokenCount", "thoughtsTokenCount", "totalTokenCount"
            } and type(value) is int and value >= 0}
        except (ValidationError, TypeError, KeyError, ValueError, AttributeError):
            raise fail("GENERATOR_INVALID_OUTPUT", 422) from None
        return result, {
            "model": self.settings.generator_model, "provider": "google_gemini",
            "resolved_model": version, "digest": f"google-version:{version or 'unreported'}",
            "model_identity_kind": "provider_reported_version_not_weight_digest",
            "usage": usage, "prompt_tokens": usage.get("promptTokenCount"),
            "input_byte_bound": prompt_tokens, "elapsed_seconds": round(time.monotonic() - started, 3),
        }
