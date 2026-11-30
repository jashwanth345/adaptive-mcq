import json
from contextlib import contextmanager
from threading import Lock
from types import SimpleNamespace
from uuid import uuid4

import pytest

from backend.app.auth.security import AuthError
from backend.app.generator.evidence import exact_source_quote, bind_evidence
from backend.app.generator.schemas import Generated, GenerateRequest
from backend.app.generator.service import GeneratorService
from backend.tests.test_gemini import candidate, config


@pytest.mark.parametrize("source,quote", [
    ("Normalization reduces\nredundant data.", "Normalization reduces redundant data."),
    ("Normalization  reduces\t redundant data.", "Normalization reduces redundant data."),
    ("Normalization\u00a0reduces redundant data.", "Normalization reduces redundant data."),
    ("Normalization reduces redundant data.", "Normalization reduces redundant data."),
])
def test_whitespace_only_quotes_keep_exact_original_source(source, quote):
    result = exact_source_quote(quote, source)
    assert result == source
    assert result in source


@pytest.mark.parametrize("quote", [
    "Normalization increases redundant data.",
    "normalization reduces redundant data.",
    "Normalization reduces, redundant data.",
    "Normalization ... redundant data.",
    "Normalizationreduces redundant data.",
    "redundant", "", "    ",
])
def test_changed_or_discontinuous_evidence_is_not_accepted(quote):
    source = "Normalization reduces duplication. It does not guarantee redundant data."
    if quote == "redundant":
        source = "No such word here."
    assert exact_source_quote(quote, source) is None


def test_matching_is_bounded_and_does_not_change_citation():
    assert exact_source_quote("Alpha beta", "Alpha" + " " * 300 + "beta") is None
    question = Generated.model_validate(candidate()).question
    assert not bind_evidence(question, [{"citation": "S2", "excerpt": question.evidence_quote}])


class Stored(Exception):
    pass


@pytest.mark.parametrize("repaired", [False, True])
def test_service_retries_bad_evidence_once_before_any_database_write(monkeypatch, repaired):
    @contextmanager
    def session():
        yield SimpleNamespace(begin=lambda: (_ for _ in ()).throw(Stored()))

    settings = config()
    sources = [{"citation": "S1", "excerpt": "Normalization reduces\nredundant data."}]
    rag = SimpleNamespace(gate=Lock(), search=lambda *_: {"sources": sources})
    service = GeneratorService(SimpleNamespace(session=session), settings, rag)
    monkeypatch.setattr(service, "existing", lambda *_: None)
    monkeypatch.setattr(service.client, "inspect", lambda: {})
    calls = []

    def generate(prompt, tokens):
        calls.append(prompt)
        output = candidate()
        if len(calls) == 1 or not repaired:
            output["question"]["evidence_quote"] = "An invented supporting passage."
        return Generated.model_validate(output), {"model": "fixture", "digest": "fixture"}

    monkeypatch.setattr(service.client, "generate", generate)
    payload = GenerateRequest(material_ids=[uuid4()], topic="Normalization", idempotency_key=uuid4())
    if repaired:
        with pytest.raises(Stored):
            service.generate(uuid4(), payload)
    else:
        with pytest.raises(AuthError) as error:
            service.generate(uuid4(), payload)
        assert error.value.code == "GENERATOR_EVIDENCE_MISMATCH"
    assert len(calls) == 2
    assert "previous response failed" not in calls[0]["system"]
    assert "previous response failed" in calls[1]["system"]
    assert json.loads(calls[0]["user"])["sources"] == json.loads(calls[1]["user"])["sources"]
    assert not rag.gate.locked()
