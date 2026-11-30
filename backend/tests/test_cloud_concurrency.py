import json
from concurrent.futures import ThreadPoolExecutor
from threading import Event, Lock
from uuid import uuid4

import httpx
from pydantic import SecretStr

from backend.app.generator.service import GeneratorService
from backend.app.verifier.service import VerifierService
from backend.app.validation.service import ValidationService
from backend.tests.test_gemini import candidate, response
from backend.tests.test_materials import pdf_bytes
from backend.tests.test_rag import FakeEncoder
from backend.tests.test_student import integration, students  # noqa: F401


@integration
def test_cloud_jobs_overlap_with_shared_limit_and_safe_saves(students, tmp_path, monkeypatch):
    client, app, ids, tokens = students
    monkeypatch.setattr('backend.app.generator.gemini.shared_pacer.wait', lambda *args: None)
    settings = app.state.generator.settings.model_copy(update={
        'generator_mode':'gemini', 'verifier_mode':'gemini', 'local_only':False,
        'generator_model':'gemini-3.5-flash-lite', 'verifier_model':'gemini-3.5-flash-lite',
        'gemini_api_key':SecretStr('synthetic-key-only'),
    })
    app.state.materials.root=tmp_path/'uploads'
    app.state.rag.encoder=FakeEncoder()
    app.state.generator=GeneratorService(app.state.database,settings,app.state.rag)
    app.state.verifier=VerifierService(app.state.database,settings,app.state.generator,app.state.rag)
    app.state.validation=ValidationService(app.state.database,app.state.generator,app.state.verifier,app.state.rag)
    upload=client.post('/api/v1/materials?title=Concurrency%20fixture',content=pdf_bytes(('Normalization reduces redundant data.',)),headers={**tokens[0],'Content-Type':'application/pdf'})
    assert upload.status_code==201,upload.text
    mid=upload.json()['id']
    assert client.post(f'/api/v1/rag/materials/{mid}/index',headers=tokens[0]).status_code==200
    entered=Event();release=Event();lock=Lock();active=0;peak=0;stage='Generated'
    def handle(request):
        nonlocal active,peak
        if request.method=='GET':return httpx.Response(200,json={'supportedGenerationMethods':['generateContent']})
        body=json.loads(request.content);kind=body['generationConfig']['responseJsonSchema']['title']
        if kind==stage:
            with lock:
                active+=1;peak=max(peak,active)
                if active==3:entered.set()
            try:assert release.wait(15), 'Three cloud jobs did not overlap'
            finally:
                with lock:active-=1
        if kind=='Generated':
            n=json.loads(body['contents'][0]['parts'][0]['text'])['question_number']
            output=candidate()
            output['question']['stem']=[
                'Which process reduces redundant data?',
                'What is the benefit of removing repeated information?',
                'How is the structure of stored records improved?',
                'Why are repeated records undesirable?',
            ][n-1]
        elif kind=='BlindAnswer':output={'answerable':True,'selected_option':0,'evidence_quote':'Normalization reduces redundant data.','reason':'Supported by source.'}
        else:output={**dict.fromkeys(['factual_correctness','clarity','distractors','explanation','difficulty'],'acceptable'),'reason':'Supported by source.'}
        return httpx.Response(200,json=response(output))
    app.state.generator.client.transport=httpx.MockTransport(handle)
    app.state.verifier.client.transport.transport=httpx.MockTransport(handle)
    batch=str(uuid4())
    bodies=[{'material_ids':[mid],'topic':'Normalization','batch_count':10,'batch_index':i,'batch_id':batch,'idempotency_key':str(uuid4())} for i in range(4)]
    def generate(i):return client.post('/api/v1/generator/drafts',json=bodies[i],headers=tokens[0])
    with ThreadPoolExecutor(max_workers=3) as pool:
        futures=[pool.submit(generate,i) for i in range(3)]
        try:
            assert entered.wait(10), 'Generation is still serialized'
            assert peak==3
            # The same slots protect the fourth job; no inference runs for it.
            busy=generate(3)
            assert busy.status_code==409 and busy.json()['error']['code']=='GENERATOR_BUSY'
        finally:release.set()
        drafts=[]
        for future in futures:
            result=future.result(timeout=10);assert result.status_code==200,result.text;drafts.append(result.json())
    assert len({d['id'] for d in drafts})==3
    # Completed work still uses idempotency, despite concurrent saves.
    assert generate(0).json()['id']==drafts[0]['id']
    stage='BlindAnswer';entered.clear();release.clear();peak=0
    def review(draft):return client.post(f"/api/v1/verifier/drafts/{draft['id']}/reports",json={'idempotency_key':str(uuid4())},headers=tokens[0])
    with ThreadPoolExecutor(max_workers=3) as pool:
        futures=[pool.submit(review,draft) for draft in drafts]
        try:
            assert entered.wait(10), 'Verification is still serialized'
            assert peak==3
            assert generate(3).status_code==409  # generator and verifier share the cap
        finally:release.set()
        for future in futures:
            result=future.result(timeout=10);assert result.status_code==200,result.text
            assert result.json()['recommendation']=='PASS'
    for draft in drafts:
        checked=client.post(f"/api/v1/validation/drafts/{draft['id']}/reports",json={'idempotency_key':str(uuid4())},headers=tokens[0])
        assert checked.status_code==200,checked.text
        assert checked.json()['technical_pass']
    # Slots are released after both stages.
    assert generate(3).status_code==200

    # Concurrent identical proposals must still save only one draft in a batch.
    from threading import Barrier
    barrier = Barrier(3)
    def duplicate_response(request):
        barrier.wait(timeout=10)
        return httpx.Response(200,json=response(candidate()))
    app.state.generator.client.transport = httpx.MockTransport(duplicate_response)
    another = str(uuid4())
    duplicate_bodies = [{**bodies[i], 'batch_id':another, 'idempotency_key':str(uuid4())} for i in range(3)]
    with ThreadPoolExecutor(max_workers=3) as pool:
        results = list(pool.map(lambda body: client.post('/api/v1/generator/drafts',json=body,headers=tokens[0]), duplicate_bodies))
    assert sorted(result.status_code for result in results) == [200,422,422]
    assert all(result.json()['error']['code']=='GENERATOR_DUPLICATE' for result in results if result.status_code==422)
