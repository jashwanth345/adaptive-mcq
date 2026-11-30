import json

import pytest

from backend.app.auth.security import AuthError
from backend.app.verifier.client import LocalVerifier
from backend.app.verifier.evidence_selection import EvidenceAnswer, evidence_spans
from backend.app.verifier.schemas import BlindAnswer, Critique
from backend.tests.test_gemini import config
from backend.tests.test_verifier import answer, critique, draft_fixture


def test_spans_are_bounded_verbatim_and_cover_every_normal_source_word():
    source = ("Normalization\nreduces\u00a0redundant data. Databases  store information. " * 19).strip()
    spans = evidence_spans(source)
    assert len(spans) > 1
    assert all(5 <= len(text) <= 240 and text in source for text in spans.values())
    assert set(source.split()) <= set(" ".join(spans.values()).split())
    assert evidence_spans("   ") == {}
    assert evidence_spans("x" * 241) == {}


@pytest.mark.parametrize("outcome", ["valid", "unknown_id", "unanswerable", "rate_limit", "changed_model"])
def test_gemini_quote_recovery_is_blind_bounded_and_never_fabricates_evidence(monkeypatch, outcome):
    client = LocalVerifier(config())
    draft = draft_fixture()
    draft["source"]["excerpt"] = "Normalization\nreduces redundant data."
    calls = []

    def generate(prompt, tokens, *, schema):
        calls.append(schema)
        assert tokens + client.settings.gemini_output_tokens <= client.settings.gemini_context_tokens
        if schema is BlindAnswer:
            return answer().model_copy(update={"evidence_quote": "The source does not contain this."}), {"digest": "same-model"}
        if schema is EvidenceAnswer:
            data = json.loads(prompt["user"])
            assert set(data) == {"source", "question", "options", "evidence"}
            assert "EXPLANATION_SENTINEL" not in json.dumps(prompt)
            assert "proposed_key" not in json.dumps(prompt)
            assert data["source"] == draft["source"]["excerpt"]
            assert all(quote in data["source"] for quote in data["evidence"].values())
            if outcome == "rate_limit":
                raise AuthError(429, "GENERATOR_RATE_LIMITED", "fixture")
            supported = outcome != "unanswerable"
            return EvidenceAnswer(answerable=supported, selected_option=0 if supported else None,
                evidence_id=("E9999" if outcome == "unknown_id" else next(iter(data["evidence"]))) if supported else None,
                reason="The passage identifies the process."), {"digest": "same-model"}
        return critique(), {"digest": "different-model" if outcome == "changed_model" else "same-model"}

    monkeypatch.setattr(client.transport, "generate", generate)
    if outcome in {"unknown_id", "rate_limit", "changed_model"}:
        with pytest.raises(AuthError) as error:
            client.review(draft)
        assert error.value.code == {"unknown_id": "VERIFIER_EVIDENCE_MISMATCH", "rate_limit": "VERIFIER_RATE_LIMITED", "changed_model": "VERIFIER_MODEL_CHANGED"}[outcome]
        assert calls == [BlindAnswer, EvidenceAnswer] + ([Critique] if outcome == "changed_model" else [])
    else:
        blind, _, metadata = client.review(draft)
        assert calls == [BlindAnswer, EvidenceAnswer, Critique]
        assert metadata["evidence_retry"]["method"] == "source_span_selection"
        assert blind.answerable == (outcome == "valid")
        assert blind.evidence_quote == (draft["source"]["excerpt"] if outcome == "valid" else "")


def test_ordinary_verifier_still_uses_only_two_calls(monkeypatch):
    client = LocalVerifier(config())
    calls = []
    def generate(prompt, tokens, *, schema):
        calls.append(schema)
        return (answer() if schema is BlindAnswer else critique()), {"digest": "fixture"}
    monkeypatch.setattr(client.transport, "generate", generate)
    _, _, metadata = client.review(draft_fixture())
    assert calls == [BlindAnswer, Critique]
    assert "evidence_retry" not in metadata
