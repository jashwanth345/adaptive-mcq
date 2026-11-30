"""Single-use email recovery. Tokens and SMTP credentials never enter logs or responses."""
import hashlib
import logging
import secrets
import smtplib
import ssl
from email.message import EmailMessage
from pydantic import BaseModel, ConfigDict, EmailStr, Field, SecretStr, field_validator
from sqlalchemy import text
from .security import AuthError
from .service import audit

logger = logging.getLogger(__name__)

class ForgotRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", hide_input_in_errors=True)
    email: EmailStr = Field(max_length=254)
    @field_validator("email")
    @classmethod
    def normalize(cls, value): return value.lower()

class ResetRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", hide_input_in_errors=True)
    token: SecretStr = Field(min_length=43, max_length=43)
    new_password: SecretStr = Field(min_length=12, max_length=128)

def digest(value): return hashlib.sha256(value.encode()).hexdigest()

def enabled(settings):
    return bool(settings.smtp_host and settings.smtp_username and settings.smtp_from and settings.smtp_password.get_secret_value())

def check_origin(auth, request):
    if request.headers.get("origin") != auth.settings.frontend_origin:
        raise AuthError(403,"RECOVERY_ORIGIN","Open recovery from the application address.")

def smtp_connection(settings):
    context=ssl.create_default_context()
    if settings.smtp_security == "ssl":
        server=smtplib.SMTP_SSL(settings.smtp_host,settings.smtp_port,timeout=10,context=context)
    else:
        server=smtplib.SMTP(settings.smtp_host,settings.smtp_port,timeout=10)
        try:
            server.ehlo(); server.starttls(context=context); server.ehlo()
        except Exception:
            server.close(); raise
    try:
        server.login(settings.smtp_username,settings.smtp_password.get_secret_value())
        return server
    except Exception:
        server.close(); raise

def send_reset(settings, recipient, token):
    message=EmailMessage()
    message['Subject']='Reset your Adaptive MCQ password'
    message['From']=settings.smtp_from; message['To']=recipient
    link=settings.frontend_origin+'/reset-password#token='+token
    message.set_content('A password reset was requested for your Adaptive MCQ account.\n\n'
        'Open this link to choose a new password (expires in 15 minutes):\n'+link+'\n\n'
        'For this local installation, open the link on the computer running Adaptive MCQ.\n'
        'If you did not request this, ignore this email. Your password has not changed.\n')
    with smtp_connection(settings) as server:
        server.send_message(message)

def prepare_request(auth, email, peer):
    auth.ensure_ready()
    if not enabled(auth.settings):
        raise AuthError(503,'RECOVERY_UNAVAILABLE','Email recovery is not configured yet.')
    auth.consume_rate('recovery-ip',peer,10)
    auth.consume_rate('recovery-email',email,3)
    auth.consume_rate('recovery-global','mail',50)

def deliver(auth, email):
    # Background execution keeps the HTTP response identical for known/unknown accounts.
    token_hash=None
    try:
        with auth.database.session() as session, session.begin():
            session.execute(text('DELETE FROM mcq.password_reset_tokens WHERE expires_at<=clock_timestamp()'))
            row=session.execute(text('SELECT id,email,password_hash FROM mcq.users WHERE lower(email)=:email AND active'),{'email':email}).mappings().one_or_none()
            if not row: return
            token=secrets.token_urlsafe(32); token_hash=digest(token)
            session.execute(text("INSERT INTO mcq.password_reset_tokens(token_hash,user_id,password_stamp,expires_at) VALUES(:hash,:uid,:stamp,clock_timestamp()+interval '15 minutes')"),
                {'hash':token_hash,'uid':row['id'],'stamp':digest(row['password_hash'])})
            recipient=row['email']
        send_reset(auth.settings,recipient,token)
    except Exception:
        # Never log SMTP responses, recipients, passwords, tokens or reset URLs.
        logger.warning('Password recovery delivery failed; operator should check email configuration.')
        if token_hash:
            try:
                with auth.database.session() as session, session.begin():
                    session.execute(text('DELETE FROM mcq.password_reset_tokens WHERE token_hash=:hash'),{'hash':token_hash})
            except Exception:
                logger.warning('Password recovery cleanup failed; the token will expire.')

def reset(auth, payload, peer):
    auth.ensure_ready(); auth.consume_rate('reset-ip',peer,20)
    key=digest(payload.token.get_secret_value())
    def invalid(): return AuthError(400,'RESET_INVALID','This reset link is invalid or expired. Request a new link.')
    with auth.database.session() as session, session.begin():
        uid=session.execute(text('SELECT user_id FROM mcq.password_reset_tokens WHERE token_hash=:hash AND expires_at>clock_timestamp()'),{'hash':key}).scalar_one_or_none()
        if uid is None: raise invalid()
        # All password/session mutations lock the user first, then tokens/sessions.
        user=session.execute(text('SELECT password_hash,active FROM mcq.users WHERE id=:uid FOR UPDATE'),{'uid':uid}).mappings().one_or_none()
        stamp=session.execute(text('DELETE FROM mcq.password_reset_tokens WHERE token_hash=:hash AND expires_at>clock_timestamp() RETURNING password_stamp'),{'hash':key}).scalar_one_or_none()
        if not user or not user['active'] or stamp!=digest(user['password_hash']): raise invalid()
        hashed=auth.security.hash_password(payload.new_password.get_secret_value())
        session.execute(text('UPDATE mcq.users SET password_hash=:hash WHERE id=:uid'),{'hash':hashed,'uid':uid})
        session.execute(text('DELETE FROM mcq.password_reset_tokens WHERE user_id=:uid'),{'uid':uid})
        session.execute(text('UPDATE mcq.auth_sessions SET revoked_at=clock_timestamp() WHERE user_id=:uid AND revoked_at IS NULL'),{'uid':uid})
        audit(session,'auth.password_reset',uid)
