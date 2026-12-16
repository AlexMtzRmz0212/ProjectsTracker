"""
The MCP endpoint, /api/mcp
==========================
Streamable HTTP with no sessions: every POST stands on its own, which is what a serverless function needs.
A request without a good access token is answered 401 with the address of the OAuth metadata, which is how
Claude finds the sign-in (oauth.py).

The MCP package is only imported once a signed request arrives, so the web app's cold start doesn't pay for it.
"""

from zoneinfo import ZoneInfo

from starlette.concurrency import run_in_threadpool
from starlette.requests import Request
from starlette.responses import Response

from . import auth, oauth
from .database import SessionLocal


def _signed_in(token: str):
    """(a web session token for the person, their time zone), or None."""
    with SessionLocal() as db:
        found = oauth.access(token, db)
        if found is None:
            return None
        user, tz = found
        return auth._make_token(user), tz


class McpEndpoint:
    """An ASGI app (a class, so Starlette hands it the raw request)."""

    async def __call__(self, scope, receive, send):
        request = Request(scope, receive)
        scheme, _, token = request.headers.get("authorization", "").partition(" ")
        found = await run_in_threadpool(_signed_in, token.strip()) if scheme.lower() == "bearer" else None
        if found is None:
            challenge = f'Bearer resource_metadata="{oauth.base_url(request)}{oauth.RESOURCE_METADATA_PATH}{oauth.MCP_PATH}"'
            if token:
                challenge += ', error="invalid_token"'
            await Response(status_code=401, headers={"WWW-Authenticate": challenge})(scope, receive, send)
            return
        if request.method != "POST":  # nothing is pushed to the client, so there is no stream to open
            await Response(status_code=405, headers={"Allow": "POST"})(scope, receive, send)
            return

        from mcp.server.streamable_http_manager import StreamableHTTPSessionManager
        from starlette.testclient import TestClient  # calls the app in process: no network, same rules

        from . import mcp_tools

        session, tz = found
        http = TestClient(scope["app"], base_url="https://api.internal")
        http.cookies.set(auth.COOKIE, session)
        reset = mcp_tools.current.set(mcp_tools.Tracker(http, ZoneInfo(tz)))
        try:
            manager = StreamableHTTPSessionManager(app=mcp_tools.mcp._mcp_server, stateless=True, json_response=True)
            async with manager.run():
                await manager.handle_request(scope, receive, send)
        finally:
            mcp_tools.current.reset(reset)
            http.close()
