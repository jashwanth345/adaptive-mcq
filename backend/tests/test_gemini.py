import json
from uuid import uuid4

import httpx
import pytest
from pydantic import ValidationError

from backend.app.auth.security import AuthError
from backend.app.config import Settings
from backend.app.generator.gemini import GeminiGenerator
from backend.app.generator.prompt import build_prompt
from backend.app.generator.schemas import GenerateRequest
from backend.app.verifier.client import LocalVerifier, prompt_for
from backend.tests.test_student import integration, students  # noqa: F401


@pytest.fixture(autouse=True)
def no_real_quota_wait(monkeypatch):
    # Dedicated pacing tests exercise timing with a deterministic clock.
    monkeypatch.setattr("backend.app.generator.gemini.shared_pacer.wait", lambda *args: None)


def config(**changes):
    return Settings(_env_file=None, database_password="fixture-password",
        jwt_secret="fixture-secret-not-for-real-use-123456789",
        **{"generator_mode": "gemini", "verifier_mode": "gemini", "local_only": False,
           "generator_model": "gemini-3.7-flash", "verifier_model": "gemini-3.8-flash",
           "gemini_api_key": "test-only-private-key-12345", **changes})


def candidate():
    return {"status": "draft", "question": {"stem": "Which process reduces redundant data?",
        "options": ["Normalization", "Replication", "Sorting", "Indexing"], "correct_option": 0,
        "explanation": "The source states that normalization reduces redundant data.",
        "citation": "S1", "evidence_quote": "Normalization reduces redundant data."}}


def response(output=None, **changes):
    return {"candidates": [{"finishReason": "STOP", "content": {"parts": [{"text": json.dumps(output or candidate())}]}}],
            "modelVersion": "gemini-3.8-flash", "usageMetadata": {"promptTokenCount": 200, "totalTokenCount": 400}, **changes}


def test_gemini_uses_fixed_https_header_and_validates_schema():
    calls = []
    def handle(request):
        calls.append(request)
        assert request.url.scheme == "https"
        assert request.url.host == "generativelanguage.googleapis.com"
        assert request.url.path == "/v1beta/models/gemini-3.7-flash:generateContent"
        assert not request.url.query
        assert request.headers["x-goog-api-key"] == "test-only-private-key-12345"
        body = json.loads(request.content)
        assert body["generationConfig"]["responseMimeType"] == "application/json"
        assert "candidateCount" not in body["generationConfig"]
        assert "$defs" in body["generationConfig"]["responseJsonSchema"]
        assert body["contents"][0]["parts"][0]["text"] == "source text"
        return httpx.Response(200, json=response())
    client = GeminiGenerator(config(), transport=httpx.MockTransport(handle))
    result, metadata = client.generate({"system": "instruction", "user": "source text"}, 100)
    assert result.question.correct_option == 0
    assert metadata["model"] == "gemini-3.7-flash"
    assert metadata["resolved_model"] == "gemini-3.8-flash"
    assert "test-only-private-key" not in json.dumps(metadata)
    assert len(calls) == 1


@pytest.mark.parametrize("status,code", [(400,"REQUEST_REJECTED"),(401,"API_KEY_INVALID"),(403,"API_ACCESS_DENIED"),(404,"MODEL_MISSING"),(408,"TIMEOUT"),(429,"RATE_LIMITED"),(500,"SERVICE_ERROR"),(503,"OVERLOADED"),(504,"TIMEOUT"),(302,"SERVICE_ERROR")])
def test_errors_redact_provider_content_and_do_not_retry(status, code):
    calls = []
    def handle(request):
        calls.append(request)
        return httpx.Response(status, json={"error": "test-only-private-key-12345 sensitive source"})
    client = GeminiGenerator(config(), transport=httpx.MockTransport(handle))
    with pytest.raises(AuthError) as error:
        client.generate({"system": "rules", "user": "source"}, 100)
    assert error.value.code == "GENERATOR_" + code
    assert "sensitive" not in str(error.value)
    assert "private-key" not in str(error.value)
    assert len(calls) == 1


@pytest.mark.parametrize("reply,code", [
    ({"promptFeedback":{"blockReason":"SAFETY"}}, "BLOCKED"),
    ({"candidates":[{"finishReason":"MAX_TOKENS"}]}, "TRUNCATED"),
    (response({"status":"draft","question":None}), "INVALID_OUTPUT"),
    ({"candidates":[]}, "INVALID_OUTPUT"),
    ({"candidates":None}, "INVALID_OUTPUT"),
])
def test_bad_output_is_never_a_draft(reply, code):
    client = GeminiGenerator(config(), transport=httpx.MockTransport(lambda request: httpx.Response(200,json=reply)))
    with pytest.raises(AuthError) as error:
        client.generate({"system":"rules","user":"source"},100)
    assert error.value.code == "GENERATOR_" + code


def test_missing_key_fails_before_network():
    client = GeminiGenerator(config(gemini_api_key=""), transport=httpx.MockTransport(lambda req: pytest.fail("network must not run")))
    with pytest.raises(AuthError, match="unavailable") as error:
        client.inspect()
    assert error.value.code == "GENERATOR_API_KEY_MISSING"


def test_cloud_requires_explicit_mode_and_consent():
    with pytest.raises(ValidationError):
        config(local_only=True)
    with pytest.raises(ValidationError):
        config(generator_model="../../host")
    assert "test-only-private-key" not in repr(config())


def test_cloud_prompts_do_not_load_qwen_tokenizer(monkeypatch):
    monkeypatch.setattr("backend.app.generator.prompt.tokenizer", lambda: pytest.fail("local tokenizer"))
    monkeypatch.setattr("backend.app.verifier.client.tokenizer", lambda: pytest.fail("local tokenizer"))
    payload = GenerateRequest(material_ids=[uuid4()], topic="Normalization", idempotency_key=uuid4())
    prompt, sources, size = build_prompt(payload,[{"citation":"S1","excerpt":"Normalization reduces redundant data."}],32768,4096,provider="gemini")
    assert isinstance(prompt,dict) and size > 0 and sources[0]["excerpt_sha256"]
    draft = {**candidate()["question"],"difficulty":"easy", "source":{"excerpt":"Normalization reduces redundant data."}}
    blind, _ = prompt_for("blind",draft,config())
    assert "proposed_key" not in json.loads(blind["user"])
    assert "explanation" not in json.loads(blind["user"])


def test_verifier_uses_its_model_and_two_separate_calls():
    client = LocalVerifier(config())
    seen = []
    def handle(request):
        assert "gemini-3.8-flash:generateContent" in request.url.path
        data = json.loads(json.loads(request.content)["contents"][0]["parts"][0]["text"])
        seen.append(data)
        output = {"answerable":True,"selected_option":0,"evidence_quote":"Normalization reduces redundant data.","reason":"The source supports normalization."} if len(seen)==1 else {
            **dict.fromkeys(["factual_correctness","clarity","distractors","explanation","difficulty"],"acceptable"),"reason":"The answer agrees with the source."}
        return httpx.Response(200,json=response(output))
    client.transport.transport = httpx.MockTransport(handle)
    draft = {**candidate()["question"], "difficulty":"easy", "source":{"excerpt":"Normalization reduces redundant data."}}
    blind, critique, meta = client.review(draft)
    assert len(seen)==2 and "proposed_key" not in seen[0] and seen[1]["proposed_key"]==0
    assert blind.selected_option==0 and critique.factual_correctness=="acceptable"
    assert meta["blind"]["resolved_model"]=="gemini-3.8-flash"


def test_inspection_is_cached_and_does_not_claim_inference():
    calls=[]
    def handle(request):
        calls.append(request)
        return httpx.Response(200,json={"supportedGenerationMethods":["generateContent"]})
    client=GeminiGenerator(config(),transport=httpx.MockTransport(handle))
    assert client.inspect()["provider"]=="google_gemini"
    client.inspect()
    assert len(calls)==1 and calls[0].method=="GET"


@integration
@pytest.mark.parametrize("quote_retry", [False, True])
def test_gemini_pdf_to_validation_with_disposable_database(students, tmp_path, quote_retry):
    from backend.tests.test_materials import pdf_bytes
    from backend.tests.test_rag import FakeEncoder
    from backend.app.generator.service import GeneratorService
    from backend.app.verifier.service import VerifierService
    from backend.app.validation.service import ValidationService
    client, app, ids, tokens = students
    settings = app.state.generator.settings.model_copy(update={
        "generator_mode":"gemini", "verifier_mode":"gemini", "local_only":False,
        "generator_model":"gemini-3.7-flash", "verifier_model":"gemini-3.8-flash",
        "gemini_api_key":config().gemini_api_key,
    })
    app.state.materials.root = tmp_path / "uploads"
    app.state.rag.encoder = FakeEncoder()
    app.state.generator = GeneratorService(app.state.database,settings,app.state.rag)
    app.state.verifier = VerifierService(app.state.database,settings,app.state.generator,app.state.rag)
    app.state.validation = ValidationService(app.state.database,app.state.generator,app.state.verifier,app.state.rag)
    inference=[]
    def handle(request):
        if request.method=="GET":
            return httpx.Response(200,json={"supportedGenerationMethods":["generateContent"]})
        payload=json.loads(request.content)
        title=payload["generationConfig"]["responseJsonSchema"]["title"]
        inference.append(title)
        if title=="Generated":
            result=candidate()
        elif title=="BlindAnswer":
            assert "proposed_key" not in payload["contents"][0]["parts"][0]["text"]
            result={"answerable":True,"selected_option":0,"evidence_quote":"Normalization reduces redundant data.","reason":"Supported directly by the source."}
            if quote_retry:
                result["evidence_quote"] = "A paraphrase absent from the source."
        elif title=="EvidenceAnswer":
            evidence_input = json.loads(payload["contents"][0]["parts"][0]["text"])
            assert "proposed_key" not in evidence_input and "explanation" not in evidence_input
            result={"answerable":True,"selected_option":0,"evidence_id":"E1","reason":"Supported directly by the source."}
        else:
            result={**dict.fromkeys(["factual_correctness","clarity","distractors","explanation","difficulty"],"acceptable"),"reason":"The proposed answer matches the source."}
        return httpx.Response(200,json=response(result))
    app.state.generator.client.transport=httpx.MockTransport(handle)
    app.state.verifier.client.transport.transport=httpx.MockTransport(handle)
    for route in ("generator","verifier"):
        status=client.get(f"/api/v1/{route}/status",headers=tokens[0])
        assert status.status_code==200 and status.json()["mode"]=="gemini" and status.json()["ready"]
    upload=client.post("/api/v1/materials?title=Gemini%20synthetic%20test",content=pdf_bytes(("Normalization reduces redundant data.",)),headers={**tokens[0],"Content-Type":"application/pdf"})
    assert upload.status_code==201,upload.text
    mid=upload.json()["id"]
    assert client.post(f"/api/v1/rag/materials/{mid}/index",headers=tokens[0]).status_code==200
    body={"material_ids":[mid],"topic":"Normalization","idempotency_key":str(uuid4()),"batch_id":str(uuid4()),"batch_count":10,"batch_index":0}
    generated=client.post("/api/v1/generator/drafts",json=body,headers=tokens[0])
    assert generated.status_code==200,generated.text
    draft=generated.json()
    assert draft["mode"]=="gemini" and draft["retrieval"]=="semantic"
    assert client.post("/api/v1/generator/drafts",json=body,headers=tokens[0]).json()["id"]==draft["id"]
    review_url=f"/api/v1/verifier/drafts/{draft['id']}/reports"
    assert client.post(review_url,json={"idempotency_key":str(uuid4())},headers=tokens[1]).status_code==404
    reviewed=client.post(review_url,json={"idempotency_key":str(uuid4())},headers=tokens[0])
    assert reviewed.status_code==200,reviewed.text
    assert reviewed.json()["mode"]=="gemini" and reviewed.json()["recommendation"]=="PASS"
    assert reviewed.json()["model_relationship"]=="same_provider_model"
    validated=client.post(f"/api/v1/validation/drafts/{draft['id']}/reports",json={"idempotency_key":str(uuid4())},headers=tokens[0])
    assert validated.status_code==200,validated.text
    assert validated.json()["technical_pass"] and not validated.json()["publication_eligible"]
    assert inference==["Generated","BlindAnswer"] + (["EvidenceAnswer"] if quote_retry else []) + ["Critique"]

    resume_url = "/api/v1/generator/batches/resume"
    assert client.post(resume_url, json=body).status_code == 401
    assert client.post(resume_url, json=body, headers=tokens[1]).status_code == 404
    recovered = client.post(resume_url, json=body, headers=tokens[0])
    assert recovered.status_code == 200, recovered.text
    assert recovered.json()["id"] == body["batch_id"]
    assert recovered.json()["items"][0]["draft"]["id"] == draft["id"]
    assert recovered.json()["items"][0]["reviewed"] == "PASS"
    assert client.post(resume_url, json={**body,"topic":"Different topic"}, headers=tokens[0]).json() is None
    assert client.post(resume_url, json={**body,"batch_count":15}, headers=tokens[0]).json() is None
    # Recovering reads saved results and never spends inference quota.
    before = len(inference)
    assert client.post(resume_url, json=body, headers=tokens[0]).status_code == 200
    assert len(inference) == before
    def replacement_response(request):
        body = json.loads(request.content)
        prompt = json.loads(body['contents'][0]['parts'][0]['text'])
        assert prompt['replacement_attempt'] == 1
        assert prompt['do_not_repeat'][0] == draft['stem']
        assert 'different source-supported fact' in body['systemInstruction']['parts'][0]['text']
        result = candidate()
        result["question"]["stem"] = "Why does normalization matter for redundant data?"
        return httpx.Response(200, json=response(result))
    app.state.generator.client.transport = httpx.MockTransport(replacement_response)
    replacement = client.post("/api/v1/generator/drafts", json={**body,"idempotency_key":str(uuid4())}, headers=tokens[0])
    assert replacement.status_code == 200, replacement.text
    recovered = client.post(resume_url, json=body, headers=tokens[0]).json()
    assert len(recovered["items"]) == 1
    assert recovered["items"][0]["draft"]["id"] == replacement.json()["id"]
    assert recovered["items"][0]["reviewed"] is None


def test_replacement_rotates_relevant_sources_and_keeps_exclusions():
    from backend.app.generator.prompt import batch_context
    sources=[{'citation':'S1','excerpt':'First relevant fact.'},{'citation':'S2','excerpt':'Second relevant fact.'},{'citation':'S3','excerpt':'Third relevant fact.'}]
    original,_,attempt=batch_context(sources,[],4)
    assert attempt==0 and original[0]['citation']=='S2'
    rotated,previous,attempt=batch_context(sources,[{'stem':'Failed old question','same_slot':True},{'stem':'Passing other question','same_slot':False}],4)
    assert attempt==1 and rotated[0]['citation']=='S3'
    assert previous==['Failed old question','Passing other question']
    assert {s['citation'] for s in rotated}=={s['citation'] for s in sources}
    assert sources[0]['citation']=='S1'
