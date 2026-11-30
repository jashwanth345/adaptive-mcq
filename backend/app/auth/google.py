"""Google ID-token login with a browser-bound, single-use nonce."""
import hashlib
import hmac
import secrets
from uuid import UUID, uuid4
from typing import Literal

from google.auth.exceptions import GoogleAuthError, TransportError
from google.auth.transport.requests import Request as GoogleRequest
from google.oauth2 import id_token
from jwt.exceptions import PyJWTError
from pydantic import BaseModel, ConfigDict, Field, SecretStr, TypeAdapter, EmailStr
from sqlalchemy import text
from sqlalchemy.exc import IntegrityError

from .security import AuthError, utc_now
from .service import audit, public_user
from . import teacher_signup

COOKIE = "mcq_google_browser"
COOKIE_PATH = "/api/v1/auth/google"

class ChallengeRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    role: Literal["student", "teacher"] = "student"

class GoogleLoginRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", hide_input_in_errors=True)
    credential: SecretStr = Field(min_length=20, max_length=8192)
    challenge_id: UUID
    password: SecretStr | None = Field(default=None, min_length=1, max_length=128)

def digest(value):
    return hashlib.sha256(value.encode()).hexdigest()

def unavailable():
    return AuthError(503, "GOOGLE_UNAVAILABLE", "Google sign-in is unavailable. Try again or use your password.")

def invalid():
    return AuthError(401, "GOOGLE_INVALID", "Google sign-in expired or could not be verified. Start again.")

def check_origin(auth, request):
    if request.headers.get("origin") != auth.settings.frontend_origin:
        raise AuthError(403, "GOOGLE_ORIGIN", "Open sign-in from the application.")
    if not auth.settings.google_client_id:
        raise AuthError(503, "GOOGLE_DISABLED", "Google sign-in has not been configured.")

def challenge(auth, role, peer, browser_secret):
    auth.ensure_ready()
    auth.consume_rate("google-challenge", peer, auth.settings.auth_login_ip_limit)
    # Reuse the per-browser binding so opening a second tab does not break the first.
    if not browser_secret or len(browser_secret) != 64 or not all(c in "0123456789abcdef" for c in browser_secret):
        browser_secret = secrets.token_hex(32)
    nonce, cid = secrets.token_urlsafe(32), uuid4()
    with auth.database.session() as session, session.begin():
        session.execute(text("DELETE FROM mcq.google_auth_challenges WHERE expires_at <= clock_timestamp()"))
        session.execute(text("""INSERT INTO mcq.google_auth_challenges(id,nonce_hash,browser_hash,role,expires_at)
            VALUES(:id,:nonce,:browser,:role,clock_timestamp()+interval '5 minutes')"""),
            dict(id=cid,nonce=digest(nonce),browser=digest(browser_secret),role=role))
    return {"challenge_id": str(cid), "nonce": nonce, "client_id": auth.settings.google_client_id}, browser_secret

def verify_token(credential, audience):
    transport = GoogleRequest()
    def bounded_request(url, method="GET", body=None, headers=None, **kwargs):
        return transport(url, method=method, body=body, headers=headers, timeout=5)
    try:
        claims = id_token.verify_oauth2_token(credential, bounded_request, audience=audience)
    except TransportError:
        raise unavailable() from None
    except (ValueError, TypeError, KeyError, GoogleAuthError, PyJWTError):
        raise invalid() from None
    if claims.get("email_verified") is not True or not isinstance(claims.get("sub"), str) or not 1 <= len(claims["sub"]) <= 255:
        raise invalid()
    try:
        claims["email"] = str(TypeAdapter(EmailStr).validate_python(claims.get("email"))).lower()
    except ValueError:
        raise invalid() from None
    if len(claims["email"]) > 254 or not isinstance(claims.get("nonce"), str):
        raise invalid()
    return claims

def login(auth, payload, peer, browser_secret):
    auth.ensure_ready()
    auth.consume_rate("google-login-ip", peer, auth.settings.auth_login_ip_limit)
    if not browser_secret or len(browser_secret) != 64:
        raise invalid()
    # Reject absent/expired/browser-mismatched challenges before contacting Google.
    with auth.database.session() as session:
        row=session.execute(text("SELECT * FROM mcq.google_auth_challenges WHERE id=:id AND expires_at>clock_timestamp()"), {"id":payload.challenge_id}).mappings().one_or_none()
        if not row or not hmac.compare_digest(row["browser_hash"],digest(browser_secret)):
            raise invalid()
    claims=verify_token(payload.credential.get_secret_value(),auth.settings.google_client_id)
    if not hmac.compare_digest(row["nonce_hash"],digest(claims["nonce"])):
        raise invalid()
    auth.consume_rate("google-login-account", claims["sub"], auth.settings.auth_login_account_limit)
    try:
        with auth.database.session() as session, session.begin():
            # DELETE is transactional: only a successful login consumes the challenge.
            saved=session.execute(text("DELETE FROM mcq.google_auth_challenges WHERE id=:id AND expires_at>clock_timestamp() RETURNING *"), {"id":payload.challenge_id}).mappings().one_or_none()
            if not saved or not hmac.compare_digest(saved["browser_hash"],digest(browser_secret)) or not hmac.compare_digest(saved["nonce_hash"],digest(claims["nonce"])):
                raise invalid()
            session.execute(text("SELECT pg_advisory_xact_lock(hashtextextended(:email, 17))"), {"email":claims["email"]})
            userrow=session.execute(text("SELECT u.* FROM mcq.users u JOIN mcq.google_identities g ON g.user_id=u.id WHERE g.subject=:sub FOR UPDATE OF u"), {"sub":claims["sub"]}).mappings().one_or_none()
            if userrow is None:
                userrow=session.execute(text("SELECT * FROM mcq.users WHERE email=:email FOR UPDATE"), {"email":claims["email"]}).mappings().one_or_none()
                if userrow:
                    # Verified email alone must never take over an existing local account.
                    if not payload.password:
                        raise AuthError(409,"GOOGLE_PASSWORD_REQUIRED","Confirm your existing account password to connect Google.")
                    if not auth.security.verify_password(userrow["password_hash"],payload.password.get_secret_value()):
                        raise AuthError(401,"GOOGLE_PASSWORD_INVALID","The account password is incorrect.")
                    if not userrow["active"]:
                        raise invalid()
                else:
                    name=claims.get("name") or claims["email"].split("@")[0]
                    name="".join(c for c in str(name) if ord(c)>=32).strip()[:160] or "Learner"
                    hashed=auth.security.hash_password(secrets.token_urlsafe(64))
                    if saved["role"] == "teacher":
                        uid = teacher_signup.create_user(session, claims["email"], name, hashed)
                    else:
                        uid=session.execute(text("SELECT mcq.register_student(:email,:name,:hash)"),dict(email=claims["email"],name=name,hash=hashed)).scalar_one()
                    if not uid:
                        raise invalid()
                    userrow=session.execute(text("SELECT * FROM mcq.users WHERE id=:id FOR UPDATE"),{"id":uid}).mappings().one()
                session.execute(text("INSERT INTO mcq.google_identities(subject,user_id) VALUES(:sub,:id)"),{"sub":claims["sub"],"id":userrow["id"]})
                audit(session,"auth.google_connected",userrow["id"])
            if not userrow["active"]:
                raise invalid()
            user=public_user(session,userrow)
            if not user["roles"]:
                raise invalid()
            sid,now=uuid4(),utc_now()
            token,expires=auth.security.issue(userrow["id"],sid,now)
            session.execute(text("INSERT INTO mcq.auth_sessions(id,user_id,created_at,expires_at) VALUES(:sid,:uid,:created,:expires)"),dict(sid=sid,uid=userrow["id"],created=now,expires=expires))
            audit(session,"auth.google_login",userrow["id"])
            return {"access_token":token,"token_type":"bearer","expires_in":auth.settings.access_token_minutes*60,"user":user}
    except IntegrityError:
        raise AuthError(409,"GOOGLE_CONFLICT","This account is already connected. Sign in with the original Google account or password.") from None
