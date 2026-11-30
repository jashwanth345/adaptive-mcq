import os
import secrets
import pytest
from fastapi.testclient import TestClient
from sqlalchemy import text
from backend.app.main import create_app
from backend.app.auth import recovery

ORIGIN='http://localhost:5173'
EMAIL='reset.fixture@example.com'
OLD='Original password 123!'
NEW='Changed password 456!'

@pytest.fixture
def context(settings,postgres_fixture,monkeypatch):
    if os.getenv('MCQ_RUN_DB_TESTS')!='1': pytest.skip('Disposable DB tests disabled')
    config=settings.model_copy(update=dict(database_port=postgres_fixture(),database_name='postgres',database_user='postgres',database_pool_size=1,
        smtp_host='smtp.example.com',smtp_username=EMAIL,smtp_from=EMAIL,smtp_password=__import__('pydantic').SecretStr('fixture-mail-secret')))
    app=create_app(config); sent=[]
    monkeypatch.setattr(recovery,'send_reset',lambda settings,email,token: sent.append((email,token)))
    with TestClient(app,base_url=ORIGIN,headers={'Origin':ORIGIN}) as client:
        assert client.post('/api/v1/auth/register',json={'email':EMAIL,'display_name':'Reset User','password':OLD}).status_code==201
        yield client,app,sent

def issue(client,sent):
    response=client.post('/api/v1/auth/forgot-password',json={'email':EMAIL.upper()})
    assert response.status_code==202,response.text
    assert response.json()=={'status':'accepted'}
    assert sent[-1][0]==EMAIL
    return sent[-1][1]

def test_reset_single_use_and_revokes_sessions(context):
    client,app,sent=context
    login=client.post('/api/v1/auth/login',json={'email':EMAIL,'password':OLD}).json()
    token=issue(client,sent)
    with app.state.database.session() as session:
        stored=session.execute(text('SELECT token_hash FROM mcq.password_reset_tokens')).scalar_one()
        assert stored==recovery.digest(token) and stored!=token
    payload={'token':token,'new_password':NEW}
    assert client.post('/api/v1/auth/reset-password',json=payload).status_code==204
    assert client.get('/api/v1/auth/me',headers={'Authorization':'Bearer '+login['access_token']}).status_code==401
    assert client.post('/api/v1/auth/login',json={'email':EMAIL,'password':OLD}).status_code==401
    assert client.post('/api/v1/auth/login',json={'email':EMAIL,'password':NEW}).status_code==200
    assert client.post('/api/v1/auth/reset-password',json=payload).json()['error']['code']=='RESET_INVALID'

def test_unknown_email_same_response_and_no_email(context):
    client,app,sent=context
    known=client.post('/api/v1/auth/forgot-password',json={'email':EMAIL})
    unknown=client.post('/api/v1/auth/forgot-password',json={'email':'unknown@example.com'})
    assert known.status_code==unknown.status_code==202
    assert known.json()==unknown.json()
    assert len(sent)==1
    assert client.post('/api/v1/auth/reset-password',json={'token':secrets.token_urlsafe(32),'new_password':NEW}).status_code==400

def test_password_change_invalidates_link_and_origin_required(context):
    client,app,sent=context
    assert client.post('/api/v1/auth/forgot-password',json={'email':EMAIL},headers={'Origin':'https://wrong.example'}).status_code==403
    token=issue(client,sent)
    login=client.post('/api/v1/auth/login',json={'email':EMAIL,'password':OLD}).json()
    assert client.post('/api/v1/auth/change-password',json={'current_password':OLD,'new_password':NEW},headers={'Authorization':'Bearer '+login['access_token']}).status_code==204
    assert client.post('/api/v1/auth/reset-password',json={'token':token,'new_password':OLD}).status_code==400

def test_expired_and_bad_password_rejected(context):
    client,app,sent=context
    token=issue(client,sent)
    assert client.post('/api/v1/auth/reset-password',json={'token':token,'new_password':'short'}).status_code==422
    # Runtime cannot update tokens; reinsert an already-expired fixture using its allowed INSERT/DELETE privileges.
    with app.state.database.session() as session,session.begin():
        row=session.execute(text('DELETE FROM mcq.password_reset_tokens RETURNING token_hash,user_id,password_stamp')).mappings().one()
        session.execute(text("INSERT INTO mcq.password_reset_tokens(token_hash,user_id,password_stamp,expires_at) VALUES(:token_hash,:user_id,:password_stamp,clock_timestamp()-interval '1 second')"),dict(row))
    assert client.post('/api/v1/auth/reset-password',json={'token':token,'new_password':NEW}).status_code==400

def test_delivery_failure_no_secret_leak_and_token_removed(context,monkeypatch,caplog):
    client,app,sent=context
    def fail(*args): raise RuntimeError('private-provider-response-token')
    monkeypatch.setattr(recovery,'send_reset',fail)
    response=client.post('/api/v1/auth/forgot-password',json={'email':EMAIL})
    assert response.status_code==202
    assert 'private-provider' not in response.text+caplog.text
    with app.state.database.session() as session:
        assert session.execute(text('SELECT count(*) FROM mcq.password_reset_tokens')).scalar()==0

def test_disabled_and_rate_limited(context):
    client,app,sent=context
    for _ in range(3): assert client.post('/api/v1/auth/forgot-password',json={'email':EMAIL}).status_code==202
    assert client.post('/api/v1/auth/forgot-password',json={'email':EMAIL}).status_code==429
    app.state.auth.settings=app.state.auth.settings.model_copy(update={'smtp_host':''})
    assert client.post('/api/v1/auth/forgot-password',json={'email':EMAIL}).json()['error']['code']=='RECOVERY_UNAVAILABLE'
