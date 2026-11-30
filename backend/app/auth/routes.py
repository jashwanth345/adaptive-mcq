from typing import Annotated

from fastapi import BackgroundTasks, APIRouter, Depends, Request, Response
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer

from .schemas import (
    ChangePasswordRequest,
    Credentials,
    RegisterRequest,
    TokenResponse,
    UserResponse,
)
from .security import AuthError, unauthorized
from .service import AuthService, Principal
from . import google, recovery, teacher_signup

router = APIRouter(prefix="/api/v1", tags=["Authentication"])
bearer = HTTPBearer(auto_error=False, scheme_name="LocalBearer")


def get_auth(request: Request) -> AuthService:
    return request.app.state.auth


def peer(request: Request) -> str:
    # Proxy headers are not trusted. Rate limits use the direct connection only.
    return request.client.host if request.client else "local-unknown"


def current_user(
    request: Request,
    credentials: Annotated[HTTPAuthorizationCredentials | None, Depends(bearer)],
    auth: Annotated[AuthService, Depends(get_auth)],
) -> Principal:
    if credentials is None:
        raise unauthorized()
    return auth.authenticate(credentials.credentials)


def require_role(role: str):
    def check(principal: Annotated[Principal, Depends(current_user)]):
        if role not in principal.user["roles"]:
            raise AuthError(403, "ROLE_REQUIRED", "This role is required for the requested action.")
        return principal

    return check


@router.post("/auth/register", response_model=UserResponse, status_code=201)
def register(
    payload: RegisterRequest, request: Request, auth: Annotated[AuthService, Depends(get_auth)]
):
    """Create a student account only. A role field is not accepted."""
    return auth.register(payload, peer(request))


@router.post("/auth/register-teacher", response_model=UserResponse, status_code=201)
def register_teacher(
    payload: RegisterRequest, request: Request, auth: Annotated[AuthService, Depends(get_auth)]
):
    """Create a teacher account."""
    return teacher_signup.register(auth, payload, peer(request))


@router.post("/auth/login", response_model=TokenResponse)
def login(payload: Credentials, request: Request, auth: Annotated[AuthService, Depends(get_auth)]):
    """JSON credentials; returns a short-lived, revocable bearer token."""
    return auth.login(payload.email, payload.password.get_secret_value(), peer(request))


@router.get("/auth/me", response_model=UserResponse)
def me(principal: Annotated[Principal, Depends(current_user)]):
    return principal.user


@router.post("/auth/renew", response_model=TokenResponse)
def renew_session(
    principal: Annotated[Principal, Depends(current_user)],
    auth: Annotated[AuthService, Depends(get_auth)],
    response: Response,
):
    response.headers["Cache-Control"] = "no-store"
    return auth.renew(principal)


@router.post("/auth/logout", status_code=204)
def logout(
    principal: Annotated[Principal, Depends(current_user)],
    auth: Annotated[AuthService, Depends(get_auth)],
):
    auth.logout(principal)
    return Response(status_code=204)


@router.post("/auth/logout-all", status_code=204)
def logout_all(
    principal: Annotated[Principal, Depends(current_user)],
    auth: Annotated[AuthService, Depends(get_auth)],
):
    auth.logout(principal, all_sessions=True)
    return Response(status_code=204)


@router.post("/auth/change-password", status_code=204)
def change_password(
    payload: ChangePasswordRequest,
    principal: Annotated[Principal, Depends(current_user)],
    auth: Annotated[AuthService, Depends(get_auth)],
):
    auth.change_password(
        principal,
        payload.current_password.get_secret_value(),
        payload.new_password.get_secret_value(),
    )
    return Response(status_code=204)


@router.get("/roles/teacher", tags=["Role checks"])
def teacher_access(principal: Annotated[Principal, Depends(require_role("teacher"))]):
    """Role gate only; this is not a teacher dashboard."""
    return {"role": "teacher", "authorized": True}


@router.get("/roles/student", tags=["Role checks"])
def student_access(principal: Annotated[Principal, Depends(require_role("student"))]):
    return {"role": "student", "authorized": True}


@router.get("/auth/google/config")
def google_config(auth: Annotated[AuthService, Depends(get_auth)]):
    return {"enabled": bool(auth.settings.google_client_id)}

@router.post("/auth/google/challenge")
def google_challenge(payload: google.ChallengeRequest, request: Request, response: Response,
                     auth: Annotated[AuthService, Depends(get_auth)]):
    google.check_origin(auth, request)
    result, browser_secret = google.challenge(auth, payload.role, peer(request), request.cookies.get(google.COOKIE))
    response.set_cookie(google.COOKIE, browser_secret, max_age=600, httponly=True,
                        secure=auth.settings.frontend_origin.startswith("https:"), samesite="strict", path=google.COOKIE_PATH)
    response.headers["Cache-Control"] = "no-store"
    return result

@router.post("/auth/google/login", response_model=TokenResponse)
def google_login(payload: google.GoogleLoginRequest, request: Request,
                 auth: Annotated[AuthService, Depends(get_auth)]):
    google.check_origin(auth, request)
    return google.login(auth, payload, peer(request), request.cookies.get(google.COOKIE))


@router.post("/auth/forgot-password", status_code=202)
def forgot_password(payload: recovery.ForgotRequest, request: Request, response: Response,
                    background: BackgroundTasks, auth: Annotated[AuthService, Depends(get_auth)]):
    recovery.check_origin(auth, request)
    recovery.prepare_request(auth, payload.email, peer(request))
    background.add_task(recovery.deliver, auth, payload.email)
    response.headers["Cache-Control"]="no-store"
    return {"status":"accepted"}

@router.post("/auth/reset-password", status_code=204)
def reset_password(payload: recovery.ResetRequest, request: Request,
                   auth: Annotated[AuthService, Depends(get_auth)]):
    recovery.check_origin(auth, request)
    recovery.reset(auth, payload, peer(request))
    return Response(status_code=204, headers={"Cache-Control":"no-store"})
