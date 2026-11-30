from datetime import timedelta
import pytest
from sqlalchemy import text
from backend.tests.test_auth_integration import auth_context, signup, login, headers, operator
from backend.app.auth.security import utc_now, AuthError

pytestmark = pytest.mark.integration

def test_renew_extends_same_session_and_logout_revokes_both_tokens(auth_context):
    client, app, _ = auth_context
    signup(client)
    token=login(client)
    claims=app.state.auth.security.decode(token)
    with app.state.database.session() as db:
        before=db.execute(text('SELECT expires_at FROM mcq.auth_sessions WHERE id=:id'), {'id':claims['jti']}).scalar_one()
    response=client.post('/api/v1/auth/renew',headers=headers(token))
    assert response.status_code==200, response.text
    assert response.headers['cache-control']=='no-store'
    renewed=response.json()['access_token']
    assert app.state.auth.security.decode(renewed)['jti']==claims['jti']
    with app.state.database.session() as db:
        after=db.execute(text('SELECT expires_at FROM mcq.auth_sessions WHERE id=:id'), {'id':claims['jti']}).scalar_one()
        assert db.execute(text('SELECT count(*) FROM mcq.auth_sessions')).scalar_one()==1
    assert after>=before
    assert client.post('/api/v1/auth/logout',headers=headers(renewed)).status_code==204
    for candidate in (token,renewed):
        assert client.post('/api/v1/auth/renew',headers=headers(candidate)).status_code==401
        assert client.get('/api/v1/auth/me',headers=headers(candidate)).status_code==401

def test_renew_never_revives_expired_token_or_disabled_user(auth_context):
    client,app,_=auth_context
    account=signup(client); token=login(client)
    claims=app.state.auth.security.decode(token)
    expired,_=app.state.auth.security.issue(claims['sub'],claims['jti'],utc_now()-timedelta(hours=1))
    assert client.post('/api/v1/auth/renew',headers=headers(expired)).status_code==401
    assert client.post('/api/v1/auth/renew').status_code==401
    with operator(app.state.database):
        with app.state.database.session() as db, db.begin():
            db.execute(text('UPDATE mcq.users SET active=false WHERE id=:id'),{'id':account['id']})
    assert client.post('/api/v1/auth/renew',headers=headers(token)).status_code==401

def test_rechecks_revocation_after_authentication_and_bounds_extension(auth_context):
    client,app,_=auth_context
    signup(client); token=login(client)
    principal=app.state.auth.authenticate(token)
    with app.state.database.session() as db:
        assert db.execute(text('SELECT mcq.renew_auth_session(:uid,:sid,:expires)'),
            {'uid':principal.user['id'],'sid':principal.session_id,'expires':utc_now()+timedelta(days=1)}).scalar_one() is False
        assert db.execute(text("SELECT has_column_privilege(current_user,'mcq.auth_sessions','expires_at','UPDATE')")).scalar_one() is False
    app.state.auth.logout(principal,all_sessions=True)
    with pytest.raises(AuthError): app.state.auth.renew(principal)
