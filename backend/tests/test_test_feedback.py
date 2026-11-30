from uuid import uuid4
import pytest
from pydantic import ValidationError
from sqlalchemy import text
from backend.app.feedback import TestSurvey as Survey
from backend.tests.test_assessments import command, student_account, post
from backend.tests.test_attempts import prepared, submit
from backend.tests.test_teacher import integration, owner, teachers  # noqa: F401

FIELDS=['question_quality','explanation_clarity','source_relevance','difficulty_fit','ease_of_use','overall']
def payload():return command(ratings=dict.fromkeys(FIELDS,4),suggestions={'overall':'More varied examples please.'})

@pytest.mark.parametrize('bad',[0,6,True,3.5,'4',None])
def test_ratings_require_integer_one_to_five(bad):
    body=payload();body['ratings']['overall']=bad
    with pytest.raises(ValidationError):Survey(**body)

def test_every_rating_required_and_suggestions_bounded():
    body=payload();del body['ratings']['source_relevance']
    with pytest.raises(ValidationError):Survey(**body)
    body=payload();body['suggestions']['overall']='x'*501
    with pytest.raises(ValidationError):Survey(**body)
    body=payload();body['ratings']['score']=5
    with pytest.raises(ValidationError):Survey(**body)

@integration
def test_required_feedback_persists_and_blocks_next_test(request,tmp_path,monkeypatch):
    client,app,tokens,student,sid,version,target,attempt=prepared(request,tmp_path,monkeypatch)
    url=f"/api/v1/student/attempts/{attempt['id']}/test-feedback"
    assert client.get(url).status_code==401
    assert client.post(url,json=payload(),headers=student).status_code==409
    done=submit(client,student,attempt).json()
    score=done['result']
    state=client.get(url,headers=student)
    assert state.status_code==200,state.text
    assert state.json()['required'] and not state.json()['submitted']
    stranger,_=student_account(client,'feedback.stranger@example.com')
    assert client.get(url,headers=stranger).status_code==404
    assert client.post(url,headers=stranger,json=payload()).status_code==404
    pending=client.get('/api/v1/student/test-feedback',headers=student).json()['pending']
    assert pending[0]['attempt_id']==attempt['id']
    blocked=client.post(f'/api/v1/student/assessments/{target}/attempts',headers=student,json=command())
    assert blocked.status_code==409 and blocked.json()['error']['code']=='TEST_FEEDBACK_REQUIRED'
    for start_url,body in [('/api/v1/student/practice/start',command(version_id=version)),('/api/v1/student/practice/sets/start',command(version_ids=[version]))]:
        assert client.post(start_url,headers=student,json=body).json()['error']['code']=='TEST_FEEDBACK_REQUIRED'
    body=payload();saved=client.post(url,headers=student,json=body)
    assert saved.status_code==200,saved.text
    assert saved.json()['submitted']
    assert client.post(url,headers=student,json=body).json()==saved.json()
    altered={**body,'ratings':dict.fromkeys(FIELDS,1)}
    assert client.post(url,headers=student,json=altered).status_code==409
    assert client.get(url,headers=student).json()==saved.json()
    history=client.get('/api/v1/student/test-feedback',headers=student).json()
    assert history['pending']==[] and history['items'][0]['ratings']['overall']==4
    assert client.get('/api/v1/student/test-feedback',headers=stranger).json()=={'items':[],'pending':[]}
    assert client.get(f"/api/v1/student/attempts/{attempt['id']}",headers=student).json()['result']==score
    next_attempt=client.post(f'/api/v1/student/assessments/{target}/attempts',headers=student,json=command())
    assert next_attempt.status_code==200,next_attempt.text
    with app.state.database.session() as session:
        assert not session.execute(text("SELECT has_table_privilege(current_user,'mcq.test_feedback','INSERT,UPDATE,DELETE')")).scalar_one()

@integration
def test_feedback_waits_for_explanations_to_be_released(request,tmp_path,monkeypatch):
    client,app,tokens,student,sid,version,target,attempt=prepared(request,tmp_path,monkeypatch,release='after_close')
    submit(client,student,attempt)
    url=f"/api/v1/student/attempts/{attempt['id']}/test-feedback"
    assert client.get(url,headers=student).status_code==409
    assert client.get('/api/v1/student/test-feedback',headers=student).json()['pending']==[]
    assert post(client,target,'close',tokens[0]).status_code==200
    assert client.get(url,headers=student).json()['required']
    assert len(client.get('/api/v1/student/test-feedback',headers=student).json()['pending'])==1
