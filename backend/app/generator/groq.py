"""Groq chat completions for source-grounded generation and blind review."""
import json
import time
import math
import threading
import httpx
from pydantic import ValidationError
from .client import fail
from .gemini import retry_after_seconds
from .pacing import shared_pacer
from .schemas import Generated


class GroqGenerator:
    def __init__(self, settings):
        self.settings = settings
        self.model = settings.generator_model
        self.client = httpx.Client(base_url="https://api.groq.com/openai/v1/",
            trust_env=False, follow_redirects=False, timeout=httpx.Timeout(90, connect=5))
        self.inspected = 0
        self.cooldown_until = 0.0
        self.cooldown_lock = threading.Lock()

    def close(self):
        self.client.close()

    def request(self, method, path, body=None):
        key = self.settings.groq_api_key.get_secret_value()
        if self.settings.local_only or not key:
            raise fail("GENERATOR_API_KEY_MISSING")
        deadline = time.monotonic() + 75
        try:
            for attempt in range(3):
                while True:
                    with self.cooldown_lock:
                        wait = self.cooldown_until - time.monotonic()
                    if wait > 0:
                        if time.monotonic() + wait > deadline:
                            error = fail("GENERATOR_RATE_LIMITED", 429)
                            error.retry_after = math.ceil(wait)
                            raise error
                        time.sleep(wait)
                    if body is not None:
                        shared_pacer.wait(key, self.model, self.settings.groq_requests_per_minute)
                    with self.cooldown_lock:
                        if time.monotonic() >= self.cooldown_until:
                            break
                response = self.client.request(method, path, json=body, headers={"Authorization": "Bearer " + key})
                if response.status_code != 429:
                    break
                header = response.headers.get("Retry-After", "")
                try:
                    delay = max(1, math.ceil(float(header)))
                except (ValueError, OverflowError):
                    delay = retry_after_seconds(header) or 30 * (attempt + 1)
                with self.cooldown_lock:
                    self.cooldown_until = max(self.cooldown_until, time.monotonic() + delay)
                if attempt == 2 or time.monotonic() + delay > deadline:
                    error = fail("GENERATOR_RATE_LIMITED", 429)
                    error.retry_after = delay
                    raise error
            if response.status_code != 200:
                code = {400:"REQUEST_REJECTED",401:"API_KEY_INVALID",403:"API_ACCESS_DENIED",
                    404:"MODEL_MISSING",429:"RATE_LIMITED",503:"OVERLOADED",504:"TIMEOUT"}.get(response.status_code,"SERVICE_ERROR")
                if response.status_code == 400:
                    try:
                        detail = response.json()["error"]["code"]
                    except (KeyError, TypeError, ValueError):
                        detail = None
                    if detail == "json_validate_failed":
                        code = "INVALID_OUTPUT"
                    elif detail == "context_length_exceeded":
                        code = "CONTEXT_LIMIT"
                error = fail("GENERATOR_" + code, 429 if response.status_code == 429 else 503)
                error.retry_after = retry_after_seconds(response.headers.get("Retry-After"))
                raise error
            return response.json()
        except httpx.TimeoutException:
            raise fail("GENERATOR_TIMEOUT") from None
        except httpx.HTTPError:
            raise fail("GENERATOR_OFFLINE") from None
        except ValueError:
            raise fail("GENERATOR_INVALID_OUTPUT", 422) from None

    def inspect(self):
        if not self.inspected or time.monotonic() - self.inspected > 60:
            models = self.request("GET", "models")
            if not any(m.get("id") == self.model for m in models.get("data", [])):
                raise fail("GENERATOR_MODEL_MISSING")
            self.inspected = time.monotonic()
        return {"model":self.model, "provider":"groq", "hardware":{}}

    def generate(self, prompt, prompt_tokens, *, schema=Generated, seed=42):
        started = time.monotonic()
        output_schema = schema.model_json_schema()
        passages = {}
        if schema is Generated:
            candidate = output_schema["$defs"]["Candidate"]
            del candidate["properties"]["evidence_quote"]
            candidate["properties"]["evidence_id"] = {"type": "string"}
            candidate["required"] = ["evidence_id" if name == "evidence_quote" else name
                                     for name in candidate["required"]]
            passages = {s["citation"]: s["passages"] for s in json.loads(prompt["user"])["sources"]}
        schema_text = json.dumps(output_schema, separators=(",", ":"))
        reply = self.request("POST", "chat/completions", {
            "model":self.model, "messages":[{"role":"system","content":prompt["system"] + "\nReturn JSON matching this schema: " + schema_text},
                {"role":"user","content":prompt["user"]}], "response_format":{"type":"json_object"},
            "reasoning_effort":"low", "max_completion_tokens":self.settings.gemini_output_tokens})
        try:
            choice = reply["choices"][0]
            if choice["finish_reason"] != "stop":
                raise fail("GENERATOR_TRUNCATED",422)
            data = json.loads(choice["message"]["content"])
            if schema is Generated and data["status"] == "draft":
                question = data["question"]
                evidence_id = question.pop("evidence_id")
                question["evidence_quote"] = passages[question["citation"]][evidence_id]
            result = schema.model_validate(data)
            resolved = reply["model"]
        except (ValueError, KeyError, TypeError, IndexError):
            raise fail("GENERATOR_INVALID_OUTPUT",422) from None
        return result, {"model":self.model,"resolved_model":resolved,"provider":"groq",
            "digest":"groq-model:" + resolved,"elapsed_seconds":round(time.monotonic()-started,3)}
