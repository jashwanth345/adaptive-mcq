from sqlalchemy import text

from .security import AuthError


def create_user(session, email, name, hashed):
    result = session.execute(text('SELECT mcq.register_pending_teacher(:email,:name,:hash)'),
        dict(email=email, name=name, hash=hashed)).scalar_one()
    if 'error' in result:
        code = result['error']
        raise AuthError(409 if code == 'ACCOUNT_UNAVAILABLE' else 422, code, 'Teacher signup could not be completed. Check your account details.')
    return result['user_id']


def register(auth, payload, peer):
    from .service import public_user
    auth.ensure_ready()
    auth.consume_rate('register-ip', peer, auth.settings.auth_register_ip_limit)
    hashed = auth.security.hash_password(payload.password.get_secret_value())
    with auth.database.session() as session, session.begin():
        uid = create_user(session, payload.email, payload.display_name, hashed)
        row = session.execute(text('SELECT id,email,display_name,created_at FROM mcq.users WHERE id=:id'), {'id': uid}).mappings().one()
        return public_user(session, row)
