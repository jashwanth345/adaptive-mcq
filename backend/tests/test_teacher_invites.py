"""Teacher signup completes identity first and requires a private photo after login."""
import base64
import pytest
from sqlalchemy import text, event
from sqlalchemy.exc import SQLAlchemyError
from backend.app.auth.security import AuthError
from backend.app.auth.teacher_signup import TeacherProof, photo_bytes
from backend.tests.teacher_invite_fixtures import teacher_proof, image_bytes
from backend.tests.test_google_signin import context, begin  # noqa: F401
from backend.tests.test_teacher import owner

ROOT='/api/v1/auth/register-teacher'
PROFILE='/api/v1/auth/teacher-profile'


def registration(email='teacher@example.com'):
    return dict(email=email,display_name='Synthetic Teacher',password='Teacher fixture 42!')


def teacher_session(client):
    assert client.post(ROOT,json=registration()).status_code==201
    result=client.post('/api/v1/auth/login',json={'email':'teacher@example.com','password':'Teacher fixture 42!'}).json()
    assert result['user']['teacher_profile_required'] is True
    return {'Authorization':'Bearer '+result['access_token']}


def test_signup_then_photo_then_workspace(context):
    client,app,_=context
    headers=teacher_session(client)
    for path in ('/api/v1/teacher/dashboard','/api/v1/materials','/api/v1/roles/teacher'):
        result=client.get(path,headers=headers)
        assert result.status_code==403 and result.json()['error']['code']=='TEACHER_PROFILE_REQUIRED'
    assert client.get('/api/v1/auth/me',headers=headers).status_code==200
    assert client.post('/api/v1/auth/renew',headers=headers).status_code==200
    result=client.post(PROFILE,headers=headers,json=teacher_proof())
    assert result.status_code==200,result.text
    assert result.json()['teacher_profile_required'] is False
    assert client.get('/api/v1/teacher/dashboard',headers=headers).status_code==200
    assert client.post(PROFILE,headers=headers,json=teacher_proof()).status_code==200
    with owner(app.state.database),app.state.database.session() as session:
        assert session.execute(text('SELECT count(*) FROM mcq.teacher_identity_photos')).scalar_one()==1
        assert session.execute(text('SELECT invite_hash FROM mcq.teacher_identity_photos')).scalar_one() is None


def test_google_first_then_photo_and_no_repeat_after_relogin(context):
    client,app,claims=context
    response=client.post('/api/v1/auth/google/login',json=begin(client,claims,'teacher'))
    assert response.status_code==200,response.text
    assert response.json()['user']['teacher_profile_required'] is True
    headers={'Authorization':'Bearer '+response.json()['access_token']}
    assert client.post(PROFILE,headers=headers,json=teacher_proof()).status_code==200
    response=client.post('/api/v1/auth/google/login',json=begin(client,claims))
    assert response.status_code==200 and response.json()['user']['teacher_profile_required'] is False


def test_bad_photo_is_rejected_and_pending_state_survives(context):
    client,app,_=context
    headers=teacher_session(client)
    bad={'photo_base64':base64.b64encode(b'not an image').decode()}
    assert client.post(PROFILE,headers=headers,json={}).status_code==422
    result=client.post(PROFILE,headers=headers,json=bad)
    assert result.status_code==422 and bad['photo_base64'] not in result.text
    assert client.post(PROFILE,headers=headers,content=b'x'*(3*1024*1024+1)).status_code==413
    assert client.get('/api/v1/auth/me',headers=headers).json()['teacher_profile_required'] is True
    assert client.post('/api/v1/auth/logout',headers=headers).status_code==204


def test_student_cannot_use_teacher_onboarding_or_promote_account(context):
    client,app,_=context
    assert client.post('/api/v1/auth/register',json=registration()).status_code==201
    result=client.post('/api/v1/auth/login',json={'email':'teacher@example.com','password':'Teacher fixture 42!'}).json()
    headers={'Authorization':'Bearer '+result['access_token']}
    assert client.post(PROFILE,headers=headers,json=teacher_proof()).status_code==403
    assert client.post(ROOT,json=registration()).status_code==409
    assert client.get('/api/v1/auth/me',headers=headers).json()['roles']==['student']


def test_upload_failure_rolls_back_photo_and_profile_flag(context):
    client,app,_=context
    headers=teacher_session(client)
    def interrupt(conn,cursor,statement,parameters,context,executemany):
        if 'SELECT mcq.complete_teacher_profile' in statement: raise SQLAlchemyError('Synthetic interruption')
    event.listen(app.state.database.engine,'after_cursor_execute',interrupt)
    try: assert client.post(PROFILE,headers=headers,json=teacher_proof()).status_code==503
    finally: event.remove(app.state.database.engine,'after_cursor_execute',interrupt)
    assert client.get('/api/v1/auth/me',headers=headers).json()['teacher_profile_required'] is True
    with owner(app.state.database),app.state.database.session() as session:
        assert session.execute(text('SELECT count(*) FROM mcq.teacher_identity_photos')).scalar_one()==0
    assert client.post(PROFILE,headers=headers,json=teacher_proof()).status_code==200


def test_photo_privacy_and_no_direct_flag_change(context):
    client,app,_=context
    with app.state.database.session() as session:
        assert not session.execute(text("SELECT has_table_privilege(current_user,'mcq.teacher_identity_photos','SELECT,INSERT,UPDATE,DELETE')")).scalar_one()
        assert not session.execute(text("SELECT has_column_privilege(current_user,'mcq.users','teacher_profile_required','UPDATE')")).scalar_one()
        assert not session.execute(text("SELECT has_function_privilege(current_user,'mcq.register_teacher_with_photo(text,text,text,bytea)','EXECUTE')")).scalar_one()
    assert client.post(PROFILE,json=teacher_proof()).status_code==401


def test_photo_decoding_and_limits():
    for raw in (b'<svg/>',b'%PDF invalid',b'\xff\xd8\xffbroken'):
        with pytest.raises((AuthError,ValueError)): photo_bytes(TeacherProof(photo_base64=base64.b64encode(raw).decode()))
    clean=photo_bytes(TeacherProof(photo_base64=base64.b64encode(image_bytes()+b'PRIVATE_TRAILER').decode()))
    assert clean.startswith(b'\xff\xd8\xff') and b'PRIVATE_TRAILER' not in clean
    huge=bytearray(image_bytes());huge[16:20]=(100000).to_bytes(4,'big')
    with pytest.raises(AuthError):photo_bytes(TeacherProof(photo_base64=base64.b64encode(huge).decode()))
