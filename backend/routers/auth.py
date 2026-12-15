import secrets
import time
from typing import Dict, List, Optional
from fastapi import APIRouter, Request, Response, HTTPException
from pydantic import BaseModel
from core.config import (
    SESSION_COOKIE_NAME,
    SESSION_TTL_SECONDS,
    is_auth_enabled,
    get_secret_key,
    get_auth_user,
    set_auth_user,
    verify_password,
    create_session_token,
    verify_token,
    verify_request_auth,
    set_auth_config,
    broadcast_event,
)
from schemas.models import AuthVerifyRequest, AuthToggleRequest

router = APIRouter(prefix="/api/auth", tags=["auth"])

# Per-IP brute-force guard for /api/auth/login (5 failures in 5m -> 60s lockout)
_LOGIN_FAILURES: Dict[str, List[float]] = {}
_LOGIN_LOCKED_UNTIL: Dict[str, float] = {}
_MAX_FAILS = 5
_FAIL_WINDOW_SEC = 300
_LOCKOUT_SEC = 60


class AuthLoginRequest(BaseModel):
    username: str
    password: str


class AuthAccountRequest(BaseModel):
    username: str
    password: str
    current_password: Optional[str] = None


def _client_ip(request: Request) -> str:
    return (request.client.host if request.client else "unknown") or "unknown"


@router.get("/status")
def auth_status(request: Request):
    enabled = is_auth_enabled()
    secret_key = get_secret_key()
    is_authenticated, active_user = verify_request_auth(request)
    user_rec = get_auth_user()
    has_user = bool(user_rec)
    return {
        "auth_enabled": enabled,
        "authenticated": is_authenticated,
        "has_user_account": has_user,
        "username": active_user if is_authenticated else (user_rec["username"] if (not enabled and user_rec) else None),
        "configured_username": user_rec["username"] if (is_authenticated or not enabled) and user_rec else None,
        "masked_key": f"{secret_key[:8]}...{secret_key[-8:]}" if secret_key else "NONE",
        "secret_key": secret_key if (not enabled or is_authenticated) else None,
        "mode": "ENFORCED" if enabled else "DEVELOPMENT (OPTIONAL)",
    }


@router.post("/login")
def auth_login(payload: AuthLoginRequest, request: Request, response: Response):
    ip = _client_ip(request)
    now = time.time()
    locked_until = _LOGIN_LOCKED_UNTIL.get(ip, 0)
    if locked_until > now:
        wait = int(locked_until - now) + 1
        raise HTTPException(status_code=429, detail=f"Too many failed attempts. Try again in {wait}s.")

    user_rec = get_auth_user()
    if not user_rec:
        raise HTTPException(status_code=400, detail="No admin account configured yet. Use Master Secret Key to unlock.")

    valid_user = secrets.compare_digest(payload.username.strip(), user_rec["username"])
    valid_pass = verify_password(payload.password, user_rec["password"])
    if not (valid_user and valid_pass):
        fails = [t for t in _LOGIN_FAILURES.get(ip, []) if now - t < _FAIL_WINDOW_SEC]
        fails.append(now)
        _LOGIN_FAILURES[ip] = fails
        if len(fails) >= _MAX_FAILS:
            _LOGIN_LOCKED_UNTIL[ip] = now + _LOCKOUT_SEC
            _LOGIN_FAILURES[ip] = []
            raise HTTPException(status_code=429, detail=f"Too many failed attempts. Locked for {_LOCKOUT_SEC}s.")
        raise HTTPException(status_code=401, detail="Invalid username or password.")

    _LOGIN_FAILURES.pop(ip, None)
    _LOGIN_LOCKED_UNTIL.pop(ip, None)

    sess_tok = create_session_token(user_rec["username"], SESSION_TTL_SECONDS)
    response.set_cookie(
        key=SESSION_COOKIE_NAME,
        value=sess_tok,
        httponly=True,
        samesite="lax",
        max_age=SESSION_TTL_SECONDS,
        path="/",
    )
    return {"ok": True, "authenticated": True, "username": user_rec["username"]}


@router.post("/logout")
def auth_logout(response: Response):
    response.delete_cookie(key=SESSION_COOKIE_NAME, path="/")
    return {"ok": True, "authenticated": False}


@router.post("/account")
def auth_set_account(payload: AuthAccountRequest, request: Request, response: Response):
    if is_auth_enabled():
        ok, _ = verify_request_auth(request)
        if not ok:
            raise HTTPException(status_code=401, detail="Authentication required to modify admin account.")
    existing = get_auth_user()
    if existing and is_auth_enabled() and payload.current_password:
        if not verify_password(payload.current_password, existing["password"]):
            raise HTTPException(status_code=401, detail="Current password is incorrect.")
    try:
        rec = set_auth_user(payload.username, payload.password)
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))

    # Issue a fresh session cookie so the admin stays logged in seamlessly
    sess_tok = create_session_token(rec["username"], SESSION_TTL_SECONDS)
    response.set_cookie(
        key=SESSION_COOKIE_NAME,
        value=sess_tok,
        httponly=True,
        samesite="lax",
        max_age=SESSION_TTL_SECONDS,
        path="/",
    )
    return {"ok": True, "username": rec["username"], "has_user_account": True}


@router.post("/verify")
def auth_verify(payload: AuthVerifyRequest):
    if not is_auth_enabled():
        return {"valid": True, "auth_enabled": False}
    if verify_token(payload.token):
        return {"valid": True, "auth_enabled": True}
    raise HTTPException(status_code=401, detail="Invalid NexusDesk Secret Key")


@router.post("/toggle")
async def auth_toggle(payload: AuthToggleRequest, request: Request, response: Response):
    if is_auth_enabled():
        ok, _ = verify_request_auth(request)
        if not ok:
            raise HTTPException(status_code=401, detail="Authentication required to change security policy.")

    new_key = secrets.token_hex(32) if payload.regenerate_key else get_secret_key()
    set_auth_config(bool(payload.enabled), new_key)

    # Refresh session cookie with the new signing key if an admin user exists
    user_rec = get_auth_user()
    if bool(payload.enabled) and user_rec:
        sess_tok = create_session_token(user_rec["username"], SESSION_TTL_SECONDS)
        response.set_cookie(
            key=SESSION_COOKIE_NAME,
            value=sess_tok,
            httponly=True,
            samesite="lax",
            max_age=SESSION_TTL_SECONDS,
            path="/",
        )

    await broadcast_event("auth_config_changed", {
        "auth_enabled": bool(payload.enabled),
        "secret_key": new_key,
    })
    return {
        "status": "ok",
        "auth_enabled": bool(payload.enabled),
        "secret_key": new_key,
    }
