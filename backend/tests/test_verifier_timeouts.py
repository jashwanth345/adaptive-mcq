import pytest
from backend.app.auth.security import AuthError
from backend.app.verifier.client import LocalVerifier
from backend.app.verifier.schemas import BlindAnswer, Critique
from backend.tests.test_gemini import config
from backend.tests.test_verifier import answer, critique, draft_fixture

@pytest.mark.parametrize('stage', [BlindAnswer, Critique])
def test_timeout_retries_only_failed_stage_once(monkeypatch, stage):
    client = LocalVerifier(config())
    calls = []
    sleeps = []
    monkeypatch.setattr('backend.app.verifier.client.time.sleep', sleeps.append)
    def generate(prompt, tokens, *, schema):
        calls.append(schema)
        if schema is stage and calls.count(stage) == 1:
            raise AuthError(503, 'GENERATOR_TIMEOUT', 'fixture')
        return (answer() if schema is BlindAnswer else critique()), {'digest': 'fixture'}
    monkeypatch.setattr(client.transport, 'generate', generate)
    _, _, metadata = client.review(draft_fixture())
    assert calls == ([BlindAnswer, BlindAnswer, Critique] if stage is BlindAnswer else [BlindAnswer, Critique, Critique])
    assert sleeps == [2]
    assert metadata['timeout_retry_stage'] == stage.__name__

@pytest.mark.parametrize('code', ['TIMEOUT', 'RATE_LIMITED', 'OVERLOADED', 'API_KEY_INVALID'])
def test_persistent_errors_stop_and_quota_errors_are_not_retried(monkeypatch, code):
    client = LocalVerifier(config())
    calls = []
    monkeypatch.setattr('backend.app.verifier.client.time.sleep', lambda _: None)
    def generate(*args, **kwargs):
        calls.append(1)
        raise AuthError(503, 'GENERATOR_' + code, 'fixture')
    monkeypatch.setattr(client.transport, 'generate', generate)
    with pytest.raises(AuthError) as error:
        client.review(draft_fixture())
    assert error.value.code == 'VERIFIER_' + code
    assert len(calls) == (2 if code == 'TIMEOUT' else 3 if code == 'OVERLOADED' else 1)

def test_one_retry_budget_is_shared_across_stages(monkeypatch):
    client = LocalVerifier(config())
    calls = []
    monkeypatch.setattr('backend.app.verifier.client.time.sleep', lambda _: None)
    def generate(prompt, tokens, *, schema):
        calls.append(schema)
        if len(calls) == 2:
            return answer(), {'digest': 'fixture'}
        raise AuthError(503, 'GENERATOR_TIMEOUT', 'fixture')
    monkeypatch.setattr(client.transport, 'generate', generate)
    with pytest.raises(AuthError) as error:
        client.review(draft_fixture())
    assert error.value.code == 'VERIFIER_TIMEOUT'
    assert calls == [BlindAnswer, BlindAnswer, Critique]


@pytest.mark.parametrize('stage', [BlindAnswer, Critique])
@pytest.mark.parametrize('code', ['OVERLOADED', 'SERVICE_ERROR', 'OFFLINE'])
def test_temporary_provider_errors_recover_without_repeating_successful_stages(monkeypatch, stage, code):
    client=LocalVerifier(config()); calls=[]; sleeps=[]
    monkeypatch.setattr('backend.app.verifier.client.time.sleep', sleeps.append)
    def generate(prompt,tokens,*,schema):
        calls.append(schema)
        if schema is stage and calls.count(stage)<=2:
            raise AuthError(503,'GENERATOR_'+code,'fixture')
        return (answer() if schema is BlindAnswer else critique()), {'digest':'fixture'}
    monkeypatch.setattr(client.transport,'generate',generate)
    _,_,metadata=client.review(draft_fixture())
    assert sleeps==[10,20]
    assert calls.count(stage)==3
    assert calls.count(Critique if stage is BlindAnswer else BlindAnswer)==1
    assert len(metadata['transient_retries'])==2


def test_overload_retry_after_is_respected_and_long_cooldowns_stop(monkeypatch):
    client=LocalVerifier(config()); calls=[]; sleeps=[]
    monkeypatch.setattr('backend.app.verifier.client.time.sleep',sleeps.append)
    def generate(*args,**kwargs):
        calls.append(1)
        raise AuthError(503,'GENERATOR_OVERLOADED','fixture',retry_after=25 if len(calls)==1 else 120)
    monkeypatch.setattr(client.transport,'generate',generate)
    with pytest.raises(AuthError) as error:client.review(draft_fixture())
    assert sleeps==[25] and len(calls)==2
    assert error.value.retry_after==120


def test_total_review_time_prevents_another_long_call(monkeypatch):
    client=LocalVerifier(config()); now=[0]; calls=[]
    monkeypatch.setattr('backend.app.verifier.client.time.monotonic',lambda:now[0])
    def generate(*args,**kwargs):
        calls.append(1);now[0]=350
        return answer(),{'digest':'fixture'}
    monkeypatch.setattr(client.transport,'generate',generate)
    with pytest.raises(AuthError) as error:client.review(draft_fixture())
    assert error.value.code=='VERIFIER_TIMEOUT' and len(calls)==1


def test_retry_after_header_parsing():
    from backend.app.generator.gemini import retry_after_seconds
    assert retry_after_seconds('25')==25
    assert retry_after_seconds('garbage') is None
    assert retry_after_seconds(None) is None
    assert retry_after_seconds('Wed, 21 Oct 2015 07:28:00 GMT')==0


def test_real_adapter_recovers_http_503_during_critique_without_repeating_blind(monkeypatch):
    import json
    import httpx
    from backend.tests.test_gemini import response
    client=LocalVerifier(config()); calls=[]; sleeps=[]
    monkeypatch.setattr('backend.app.generator.gemini.shared_pacer.wait',lambda *args:None)
    monkeypatch.setattr('backend.app.verifier.client.time.sleep',sleeps.append)
    def handle(request):
        schema=json.loads(request.content)['generationConfig']['responseJsonSchema']['title']
        calls.append(schema)
        if schema=='Critique' and calls.count(schema)==1:
            return httpx.Response(503,headers={'Retry-After':'12'},json={'error':{'message':'synthetic overload'}})
        result=answer() if schema=='BlindAnswer' else critique()
        return httpx.Response(200,json=response(result.model_dump()))
    client.transport.transport=httpx.MockTransport(handle)
    blind,_,metadata=client.review(draft_fixture())
    assert blind.answerable
    assert calls==['BlindAnswer','Critique','Critique'] and sleeps==[12]
    assert metadata['transient_retries']==[{'stage':'Critique','code':'VERIFIER_OVERLOADED','delay_seconds':12}]
