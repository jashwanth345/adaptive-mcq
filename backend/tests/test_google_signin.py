import os
from uuid import uuid4
import pytest
from fastapi.testclient import TestClient
from sqlalchemy import text
from backend.app.main import create_app
from backend.app.auth import google

CLIENT='123456-test.apps.googleusercontent.com'
ORIGIN='http://localhost:5173'

@pytest.fixture
def context(settings, postgres_fixture, monkeypatch):
    if os.getenv('MCQ_RUN_DB_TESTS')!='1': pytest.skip('Disposable DB tests disabled')
    config=settings.model_copy(update=dict(database_port=postgres_fixture(),database_name='postgres',database_user='postgres',database_pool_size=1,google_client_id=CLIENT,auth_login_account_limit=10))
    app=create_app(config)
    claims={'sub':'google-fixture-subject','email':'google-fixture@example.com','email_verified':True,'name':'Google Fixture'}
    monkeypatch.setattr(google,'verify_token',lambda token,audience: dict(claims))
    with TestClient(app,base_url=ORIGIN,headers={'Origin':ORIGIN}) as client:
        yield client,app,claims

def begin(client,claims,role='student'):
    result=client.post('/api/v1/auth/google/challenge',json={'role':role})
    assert result.status_code==200,result.text
    body=result.json(); claims['nonce']=body['nonce']
    assert 'HttpOnly' in result.headers['set-cookie']
    assert 'SameSite=strict' in result.headers['set-cookie']
    return {'credential':'fixture-id-token-value','challenge_id':body['challenge_id']}

def test_new_account_replay_and_role_retention(context):
    client,app,claims=context
    payload=begin(client,claims)
    response=client.post('/api/v1/auth/google/login',json=payload)
    assert response.status_code==200,response.text
    original=response.json()['user']; assert original['roles']==['student']
    assert client.post('/api/v1/auth/google/login',json=payload).status_code==401
    # Subject identifies the same user even if Google later changes its email.
    claims['email']='changed@example.com'
    response=client.post('/api/v1/auth/google/login',json=begin(client,claims,'teacher'))
    assert response.status_code==200,response.text
    assert response.json()['user']['id']==original['id']
    assert response.json()['user']['roles']==['student']
    token=response.json()['access_token']
    assert client.get('/api/v1/auth/me',headers={'Authorization':f'Bearer {token}'}).status_code==200
    assert client.post('/api/v1/auth/logout',headers={'Authorization':f'Bearer {token}'}).status_code==204
    assert client.get('/api/v1/auth/me',headers={'Authorization':f'Bearer {token}'}).status_code==401

def test_browser_origin_nonce_and_role(context):
    client,app,claims=context
    assert client.post('/api/v1/auth/google/challenge',headers={'Origin':'https://untrusted.example'},json={}).status_code==403
    assert client.post('/api/v1/auth/google/challenge',json={'role':'admin'}).status_code==422
    payload=begin(client,claims)
    realnonce=claims['nonce']; claims['nonce']='attacker-nonce'
    assert client.post('/api/v1/auth/google/login',json=payload).status_code==401
    claims['nonce']=realnonce
    client.cookies.clear()
    assert client.post('/api/v1/auth/google/login',json=payload).status_code==401
    with app.state.database.session() as session:
        assert session.execute(text('SELECT count(*) FROM mcq.google_identities')).scalar()==0

def test_existing_account_requires_password_and_preserves_role(context):
    client,app,claims=context
    password='Existing local password 123!'
    local=client.post('/api/v1/auth/register',json={'display_name':'Local Student','email':claims['email'],'password':password})
    assert local.status_code==201,local.text
    payload=begin(client,claims,'teacher')
    assert client.post('/api/v1/auth/google/login',json=payload).json()['error']['code']=='GOOGLE_PASSWORD_REQUIRED'
    assert client.post('/api/v1/auth/google/login',json=payload|{'password':'incorrect'}).json()['error']['code']=='GOOGLE_PASSWORD_INVALID'
    result=client.post('/api/v1/auth/google/login',json=payload|{'password':password})
    assert result.status_code==200,result.text
    assert result.json()['user']['id']==local.json()['id']
    assert result.json()['user']['roles']==['student']

def test_teacher_signup_and_disabled_configuration(context):
    client,app,claims=context
    from backend.tests.teacher_invite_fixtures import teacher_proof
    result=client.post('/api/v1/auth/google/login',json=begin(client,claims,'teacher')|{'teacher_proof':teacher_proof(app.state.database)})
    assert result.status_code==200,result.text
    assert result.json()['user']['roles']==['teacher']
    app.state.auth.settings=app.state.auth.settings.model_copy(update={'google_client_id':''})
    assert client.get('/api/v1/auth/google/config').json()=={'enabled':False}
    assert client.post('/api/v1/auth/google/challenge',json={}).status_code==503

@pytest.mark.parametrize('bad', ['signature','audience','expired','issuer'])
def test_google_library_rejections_are_not_accepted(monkeypatch,bad):
    def reject(*args,**kwargs):
        assert kwargs['audience']==CLIENT
        raise ValueError(bad)
    monkeypatch.setattr(google.id_token,'verify_oauth2_token',reject)
    with pytest.raises(google.AuthError) as error:
        google.verify_token('fixture-token',CLIENT)
    assert error.value.code=='GOOGLE_INVALID'

def test_unverified_email_rejected(monkeypatch):
    monkeypatch.setattr(google.id_token,'verify_oauth2_token',lambda *args,**kwargs: {'sub':'123','email':'a@example.com','email_verified':False,'nonce':'n'})
    with pytest.raises(google.AuthError): google.verify_token('fixture-token',CLIENT)

def test_real_signature_audience_expiry_and_issuer(monkeypatch):
    import json
    import time
    import jwt
    from types import SimpleNamespace
    from datetime import datetime, timedelta, timezone
    from cryptography import x509
    from cryptography.x509.oid import NameOID
    from cryptography.hazmat.primitives import hashes, serialization
    from cryptography.hazmat.primitives.asymmetric import rsa
    key=rsa.generate_private_key(public_exponent=65537,key_size=2048)
    name=x509.Name([x509.NameAttribute(NameOID.COMMON_NAME,'Disposable Google auth test')])
    now=datetime.now(timezone.utc)
    cert=x509.CertificateBuilder().subject_name(name).issuer_name(name).public_key(key.public_key()).serial_number(1).not_valid_before(now-timedelta(days=1)).not_valid_after(now+timedelta(days=1)).sign(key,hashes.SHA256())
    payload=json.dumps({'fixture':cert.public_bytes(serialization.Encoding.PEM).decode()}).encode()
    def transport(url,**kwargs):
        assert url=='https://www.googleapis.com/oauth2/v1/certs'
        assert kwargs['timeout']==5
        return SimpleNamespace(status=200,data=payload)
    monkeypatch.setattr(google,'GoogleRequest',lambda:transport)
    claims=dict(sub='fixture-subject',email='fixture@example.com',email_verified=True,nonce='nonce',aud=CLIENT,iss='https://accounts.google.com',iat=int(time.time())-30,exp=int(time.time())+300)
    def token(data,signing_key=key): return jwt.encode(data,signing_key,algorithm='RS256',headers={'kid':'fixture'})
    assert google.verify_token(token(claims),CLIENT)['sub']=='fixture-subject'
    for changes in [{'aud':'other-client'},{'exp':int(time.time())-10},{'iss':'https://attacker.example'},{'email_verified':False}]:
        with pytest.raises(google.AuthError) as err: google.verify_token(token(claims|changes),CLIENT)
        assert err.value.code=='GOOGLE_INVALID'
    other_key=rsa.generate_private_key(public_exponent=65537,key_size=2048)
    with pytest.raises(google.AuthError): google.verify_token(token(claims,other_key),CLIENT)
