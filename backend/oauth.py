"""
Connecting Claude (OAuth 2.1 for the MCP server)
================================================
What lets Claude, on the web, the desktop or a phone, use the MCP endpoint (mcp_http.py) as you, without ever
seeing your password: it registers itself, sends you to the page below, you sign in and press Allow, and it gets
tokens of its own.

- Only Claude can be connected: a code is sent to claude.ai / claude.com, or to an app on your own computer
  (Claude Code), and nowhere else.
- Client ids and access tokens are signed with SESSION_SECRET under keys of their own, so neither can pass for a
  web session cookie. An access token lasts an hour.
- Codes and refresh tokens are random, work once, and only their hashes are stored.
- Changing your password disconnects everything, the same as it signs out your other browsers.
"""

import hashlib
import hmac
import html
import json
import os
import secrets
import time
from datetime import timedelta
from typing import Optional
from urllib.parse import parse_qsl, urlencode, urlsplit, urlunsplit
from zoneinfo import ZoneInfo

from fastapi import APIRouter, Depends, Form, HTTPException, Request, status
from fastapi.responses import HTMLResponse, JSONResponse, RedirectResponse
from pydantic import BaseModel, Field
from sqlalchemy import delete, select
from sqlalchemy.orm import Session as DbSession

from . import auth
from .bootstrap import normalize_email
from .database import get_db
from .models import OAuthGrant, User, utcnow
from .passwords import burn_verification, verify_password

MCP_PATH = "/api/mcp"
RESOURCE_METADATA_PATH = "/.well-known/oauth-protected-resource"

CLAUDE_CALLBACKS = {"https://claude.ai/api/mcp/auth_callback", "https://claude.com/api/mcp/auth_callback"}
LOOPBACK_HOSTS = {"localhost", "127.0.0.1", "::1"}

ACCESS_SECONDS = 60 * 60
CODE_LIFETIME = timedelta(minutes=5)
REFRESH_LIFETIME = timedelta(days=90)  # counted from the last use: each one is replaced by a new one

router = APIRouter(tags=["oauth"])


def base_url(request: Request) -> str:
    """The site's public address. PUBLIC_URL overrides what the request says."""
    configured = os.getenv("PUBLIC_URL", "").rstrip("/")
    if configured:
        return configured
    scheme = "https" if os.getenv("VERCEL") else request.url.scheme
    return f"{scheme}://{request.headers.get('host', request.url.netloc)}"


# ── Signed values ────────────────────────────────────────────────────────────

def _signature(kind: str, payload: str) -> str:
    key = hashlib.sha256(f"projectstracker-oauth-{kind}:{auth._secret()}".encode()).digest()
    return auth._b64(hmac.new(key, payload.encode(), hashlib.sha256).digest())


def _seal(kind: str, claims: dict) -> str:
    payload = auth._b64(json.dumps(claims, separators=(",", ":")).encode())
    return f"{payload}.{_signature(kind, payload)}"


def _unseal(kind: str, value: str) -> Optional[dict]:
    """The claims in a value this server signed as `kind`, not expired; None otherwise."""
    if not value or not auth._secret():
        return None
    payload, _, signature = value.partition(".")
    if not hmac.compare_digest(signature.encode(), _signature(kind, payload).encode()):
        return None
    try:
        claims = json.loads(auth._unb64(payload))
        return claims if claims.get("exp", float("inf")) > time.time() else None
    except (ValueError, TypeError, AttributeError):
        return None


def _hash(value: str) -> str:
    return hashlib.sha256(value.encode()).hexdigest()


def _configured() -> None:
    if not auth._secret():
        raise HTTPException(status.HTTP_503_SERVICE_UNAVAILABLE, "Sign-in is not configured (SESSION_SECRET)")


def access(token: str, db: DbSession) -> Optional[tuple[User, str]]:
    """Who an access token speaks for and their time zone; None if it isn't good (any more)."""
    claims = _unseal("access", token)
    if claims is None:
        return None
    user = db.get(User, claims.get("sub"))
    if user is None or user.token_version != claims.get("ver"):
        return None
    return user, claims.get("tz", "UTC")


# ── Discovery and registration ───────────────────────────────────────────────

@router.get(RESOURCE_METADATA_PATH)
@router.get(RESOURCE_METADATA_PATH + MCP_PATH)
def resource_metadata(request: Request):
    base = base_url(request)
    return {"resource": base + MCP_PATH, "authorization_servers": [base], "bearer_methods_supported": ["header"]}


@router.get("/.well-known/oauth-authorization-server")
def server_metadata(request: Request):
    base = base_url(request)
    return {
        "issuer": base,
        "authorization_endpoint": f"{base}/api/oauth/authorize",
        "token_endpoint": f"{base}/api/oauth/token",
        "registration_endpoint": f"{base}/api/oauth/register",
        "response_types_supported": ["code"],
        "grant_types_supported": ["authorization_code", "refresh_token"],
        "code_challenge_methods_supported": ["S256"],
        "token_endpoint_auth_methods_supported": ["none"],
    }


def _is_loopback(uri: str) -> bool:
    parts = urlsplit(uri)
    return parts.scheme == "http" and parts.hostname in LOOPBACK_HOSTS and "@" not in parts.netloc and not parts.fragment


def _allowed_redirect(uri: str) -> bool:
    return uri in CLAUDE_CALLBACKS or _is_loopback(uri)


def _registered(uri: str, client: dict) -> bool:
    """Exactly a registered address; an app on this computer may come back on another port."""
    if uri in client["uris"]:
        return True
    if not _is_loopback(uri):
        return False
    wanted = urlsplit(uri)
    return any(
        _is_loopback(known) and (urlsplit(known).hostname, urlsplit(known).path) == (wanted.hostname, wanted.path)
        for known in client["uris"]
    )


def _oauth_error(error: str, description: str, code: int = 400) -> JSONResponse:
    return JSONResponse({"error": error, "error_description": description}, code, {"Cache-Control": "no-store"})


class Registration(BaseModel):
    redirect_uris: list[str] = Field(min_length=1, max_length=5)
    client_name: str = ""


@router.post("/api/oauth/register")
def register(body: Registration):
    """Dynamic client registration. Nothing is stored: the client id is its own signed record."""
    _configured()
    if not all(len(uri) <= 300 and _allowed_redirect(uri) for uri in body.redirect_uris):
        return _oauth_error("invalid_redirect_uri", "Only Claude can connect to this tracker")
    client_id = _seal("client", {"uris": body.redirect_uris})
    return JSONResponse(
        {
            "client_id": client_id,
            "client_name": body.client_name[:80],
            "redirect_uris": body.redirect_uris,
            "grant_types": ["authorization_code", "refresh_token"],
            "response_types": ["code"],
            "token_endpoint_auth_method": "none",
        },
        status.HTTP_201_CREATED,
    )


# ── The sign-in and Allow page ───────────────────────────────────────────────

PAGE = """<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Connect to ProjectsTracker</title>
<style>
  :root {{ color-scheme: light dark; }}
  body {{ font: 16px/1.5 system-ui, sans-serif; max-width: 22rem; margin: 10vh auto; padding: 0 1rem; }}
  h1 {{ font-size: 1.25rem; }}
  input {{ box-sizing: border-box; width: 100%; font: inherit; padding: .5rem; margin: .25rem 0 .75rem; }}
  button {{ font: inherit; padding: .5rem 1rem; margin-right: .5rem; }}
  .error {{ color: #c0392b; }}
</style>
</head>
<body>
{body}
<script nonce="{nonce}">
  var zone = document.getElementById("tz");
  if (zone) zone.value = Intl.DateTimeFormat().resolvedOptions().timeZone || "";
</script>
</body>
</html>"""


def _page(body: str, code: int = 200) -> HTMLResponse:
    nonce = secrets.token_urlsafe(12)
    policy = f"default-src 'none'; style-src 'unsafe-inline'; script-src 'nonce-{nonce}'; base-uri 'none'; frame-ancestors 'none'"
    return HTMLResponse(
        PAGE.format(body=body, nonce=nonce),
        code,
        {"Content-Security-Policy": policy, "X-Frame-Options": "DENY", "Cache-Control": "no-store", "Referrer-Policy": "no-referrer"},
    )


def _back(redirect_uri: str, **params: str) -> RedirectResponse:
    parts = urlsplit(redirect_uri)
    query = parse_qsl(parts.query) + [(key, value) for key, value in params.items() if value]
    return RedirectResponse(urlunsplit(parts._replace(query=urlencode(query))), status.HTTP_303_SEE_OTHER)


def _bad_request_page() -> HTMLResponse:
    return _page("<h1>Can't connect</h1><p>That request didn't come from Claude, or it is out of date. Start again from Claude.</p>", 400)


def _form(client_id: str, redirect_uri: str, state: str, challenge: str, error: str = "") -> HTMLResponse:
    who = "An app on this computer" if _is_loopback(redirect_uri) else f"Claude ({urlsplit(redirect_uri).hostname})"
    hidden = "".join(
        f'<input type="hidden" name="{name}" value="{html.escape(value)}">'
        for name, value in (
            ("client_id", client_id), ("redirect_uri", redirect_uri), ("state", state), ("code_challenge", challenge),
        )
    )
    alert = f'<p class="error" role="alert">{html.escape(error)}</p>' if error else ""
    return _page(
        f"""<h1>Connect to ProjectsTracker</h1>
<p><b>{who}</b> wants to read your projects, to-dos, habits and time log, and to change to-dos, timers, habit days
and your plan.</p>
{alert}
<form method="post" action="/api/oauth/authorize">
{hidden}<input type="hidden" name="tz" id="tz">
<label>Email<input type="email" name="email" autocomplete="username" required></label>
<label>Password<input type="password" name="password" autocomplete="current-password" required></label>
<button type="submit" name="action" value="allow">Sign in and allow</button>
<button type="submit" name="action" value="deny" formnovalidate>Cancel</button>
</form>""",
        401 if error else 200,
    )


@router.get("/api/oauth/authorize")
def authorize_page(
    client_id: str = "",
    redirect_uri: str = "",
    response_type: str = "",
    state: str = "",
    code_challenge: str = "",
    code_challenge_method: str = "",
):
    _configured()
    client = _unseal("client", client_id)
    if client is None or not _registered(redirect_uri, client):
        return _bad_request_page()
    if response_type != "code" or not code_challenge or code_challenge_method != "S256":
        return _back(redirect_uri, error="invalid_request", state=state)
    return _form(client_id, redirect_uri, state, code_challenge)


@router.post("/api/oauth/authorize")
def authorize(
    client_id: str = Form(""),
    redirect_uri: str = Form(""),
    state: str = Form(""),
    code_challenge: str = Form(""),
    action: str = Form(""),
    email: str = Form("", max_length=254),
    password: str = Form("", max_length=200),
    tz: str = Form("", max_length=64),
    db: DbSession = Depends(get_db),
):
    _configured()
    client = _unseal("client", client_id)
    if client is None or not _registered(redirect_uri, client) or not code_challenge:
        return _bad_request_page()
    if action != "allow":
        return _back(redirect_uri, error="access_denied", state=state)
    user = db.scalar(select(User).where(User.email == normalize_email(email)))
    if user is None:
        burn_verification()
    if user is None or not verify_password(password, user.password_hash):
        time.sleep(auth.FAILED_LOGIN_DELAY)
        return _form(client_id, redirect_uri, state, code_challenge, "Wrong email or password")
    try:
        ZoneInfo(tz)
    except (KeyError, ValueError, OSError):
        tz = "UTC"
    code = _issue(db, "code", user, CODE_LIFETIME, client_id, tz, redirect_uri, code_challenge)
    db.commit()
    return _back(redirect_uri, code=code, state=state)


# ── Tokens ───────────────────────────────────────────────────────────────────

def _issue(
    db: DbSession, kind: str, user: User, lifetime: timedelta, client_id: str, tz: str,
    redirect_uri: str = "", challenge: str = "",
) -> str:
    """A new code or refresh token. The caller commits."""
    now = utcnow()
    db.execute(delete(OAuthGrant).where(OAuthGrant.expires_at <= now))
    value = secrets.token_urlsafe(32)
    db.add(
        OAuthGrant(
            token_hash=_hash(value), kind=kind, user_id=user.id, token_version=user.token_version,
            client_hash=_hash(client_id), redirect_uri=redirect_uri, challenge=challenge, tz=tz,
            expires_at=now + lifetime,
        )
    )
    return value


def _use(db: DbSession, kind: str, value: str, client_id: str) -> Optional[OAuthGrant]:
    """Take a code or refresh token out of the database: it can only be used by whoever gets to it first."""
    grant = db.scalar(
        select(OAuthGrant).where(
            OAuthGrant.token_hash == _hash(value), OAuthGrant.kind == kind,
            OAuthGrant.client_hash == _hash(client_id), OAuthGrant.expires_at > utcnow(),
        )
    )
    if grant is None:
        return None
    db.expunge(grant)
    taken = db.execute(delete(OAuthGrant).where(OAuthGrant.token_hash == grant.token_hash))
    db.commit()
    return grant if taken.rowcount == 1 else None


@router.post("/api/oauth/token")
def token(
    grant_type: str = Form(""),
    client_id: str = Form(""),
    code: str = Form(""),
    redirect_uri: str = Form(""),
    code_verifier: str = Form(""),
    refresh_token: str = Form(""),
    db: DbSession = Depends(get_db),
):
    _configured()
    if _unseal("client", client_id) is None:
        return _oauth_error("invalid_client", "Unknown client")
    if grant_type == "authorization_code":
        grant = _use(db, "code", code, client_id)
        challenge = auth._b64(hashlib.sha256(code_verifier.encode()).digest())
        if grant is None or grant.redirect_uri != redirect_uri or not hmac.compare_digest(grant.challenge.encode(), challenge.encode()):
            return _oauth_error("invalid_grant", "That code is not valid")
    elif grant_type == "refresh_token":
        grant = _use(db, "refresh", refresh_token, client_id)
        if grant is None:
            return _oauth_error("invalid_grant", "Connect again")
    else:
        return _oauth_error("unsupported_grant_type", "Use authorization_code or refresh_token")

    user = db.get(User, grant.user_id)
    if user is None or user.token_version != grant.token_version:
        return _oauth_error("invalid_grant", "Connect again")
    new_refresh = _issue(db, "refresh", user, REFRESH_LIFETIME, client_id, grant.tz)
    db.commit()
    claims = {"sub": user.id, "ver": user.token_version, "tz": grant.tz, "exp": int(time.time()) + ACCESS_SECONDS}
    return JSONResponse(
        {"access_token": _seal("access", claims), "token_type": "Bearer", "expires_in": ACCESS_SECONDS, "refresh_token": new_refresh},
        headers={"Cache-Control": "no-store"},
    )
