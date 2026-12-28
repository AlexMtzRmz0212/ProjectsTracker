"""Connecting Claude: the OAuth sign-in (oauth.py), then the tools over /api/mcp (mcp_http.py, mcp_tools.py)."""

import asyncio
import base64
import hashlib
import json
from datetime import datetime, timedelta, timezone
from urllib.parse import parse_qs, urlsplit
from zoneinfo import ZoneInfo

import pytest
from fastapi.testclient import TestClient

from backend import auth, mcp_tools
from backend.database import SessionLocal
from backend.main import app
from backend.models import Todo
from conftest import ADMIN

CALLBACK = "https://claude.ai/api/mcp/auth_callback"
VERIFIER = "a-code-verifier-that-is-long-enough-to-be-accepted-1234567890"
CHALLENGE = base64.urlsafe_b64encode(hashlib.sha256(VERIFIER.encode()).digest()).rstrip(b"=").decode()


@pytest.fixture()
def claude(fresh_db):
    """Claude's side of things: a client with no cookie."""
    with TestClient(app) as c:
        yield c


def register(claude, redirect=CALLBACK):
    return claude.post("/api/oauth/register", json={"redirect_uris": [redirect], "client_name": "Claude"})


def allow(claude, client_id, who=ADMIN, redirect=CALLBACK, **extra):
    """Press "Sign in and allow": the answer is the redirect back to Claude."""
    form = {"client_id": client_id, "redirect_uri": redirect, "state": "xyz", "code_challenge": CHALLENGE,
            "action": "allow", "tz": "America/Mexico_City", **who, **extra}
    return claude.post("/api/oauth/authorize", data=form, follow_redirects=False)


def code_from(response):
    assert response.status_code == 303, response.text
    query = parse_qs(urlsplit(response.headers["location"]).query)
    assert query["state"] == ["xyz"]
    return query["code"][0]


def exchange(claude, client_id, code, verifier=VERIFIER, redirect=CALLBACK):
    return claude.post("/api/oauth/token", data={"grant_type": "authorization_code", "client_id": client_id,
                                                 "code": code, "code_verifier": verifier, "redirect_uri": redirect})


def refresh(claude, client_id, token):
    return claude.post("/api/oauth/token", data={"grant_type": "refresh_token", "client_id": client_id, "refresh_token": token})


def connect(claude, who=ADMIN):
    client_id = register(claude).json()["client_id"]
    tokens = exchange(claude, client_id, code_from(allow(claude, client_id, who))).json()
    return client_id, tokens


def rpc(claude, token, method, params=None):
    return claude.post(
        "/api/mcp",
        json={"jsonrpc": "2.0", "id": 1, "method": method, "params": params or {}},
        headers={"Authorization": f"Bearer {token}", "Accept": "application/json, text/event-stream"},
    )


def call(claude, token, tool, **arguments):
    result = rpc(claude, token, "tools/call", {"name": tool, "arguments": arguments}).json()["result"]
    text = result["content"][0]["text"] if result["content"] else ""
    assert not result.get("isError"), text
    try:
        return json.loads(text)
    except ValueError:
        return text


def test_an_unsigned_request_is_told_where_to_sign_in(claude):
    response = claude.post("/api/mcp", json={})
    assert response.status_code == 401
    metadata = response.headers["www-authenticate"].split('resource_metadata="')[1].split('"')[0]
    found = claude.get(urlsplit(metadata).path).json()
    assert found["resource"].endswith("/api/mcp")
    server = claude.get("/.well-known/oauth-authorization-server").json()
    assert server["code_challenge_methods_supported"] == ["S256"]
    assert server["registration_endpoint"].endswith("/api/oauth/register")


def test_only_claude_can_register(claude):
    assert register(claude, "https://evil.example.com/callback").status_code == 400
    assert register(claude, "http://localhost.evil.example.com/cb").status_code == 400
    assert register(claude, "http://localhost:4321/callback").status_code == 201
    assert register(claude).status_code == 201


def test_the_page_asks_before_connecting(claude):
    client_id = register(claude).json()["client_id"]
    params = {"client_id": client_id, "redirect_uri": CALLBACK, "response_type": "code", "state": 'a"><script>',
              "code_challenge": CHALLENGE, "code_challenge_method": "S256"}
    page = claude.get("/api/oauth/authorize", params=params)
    assert page.status_code == 200 and "Sign in and allow" in page.text
    assert 'a"><script>' not in page.text  # escaped
    assert page.headers["x-frame-options"] == "DENY"
    assert claude.get("/api/oauth/authorize", params={**params, "redirect_uri": "https://evil.example.com"}).status_code == 400

    wrong = allow(claude, client_id, {"email": ADMIN["email"], "password": "not it"})
    assert wrong.status_code == 401 and "Wrong email or password" in wrong.text
    denied = allow(claude, client_id, action="deny")
    assert "error=access_denied" in denied.headers["location"]


def test_codes_need_the_verifier_and_work_once(claude):
    client_id = register(claude).json()["client_id"]
    assert exchange(claude, client_id, code_from(allow(claude, client_id)), verifier="x" * 50).status_code == 400
    code = code_from(allow(claude, client_id))
    assert exchange(claude, client_id, code).status_code == 200
    assert exchange(claude, client_id, code).json()["error"] == "invalid_grant"


def test_refresh_tokens_are_replaced_each_time(claude):
    client_id, tokens = connect(claude)
    again = refresh(claude, client_id, tokens["refresh_token"]).json()
    assert again["refresh_token"] != tokens["refresh_token"]
    assert rpc(claude, again["access_token"], "tools/list").status_code == 200
    assert refresh(claude, client_id, tokens["refresh_token"]).json()["error"] == "invalid_grant"


def test_tokens_and_cookies_do_not_stand_in_for_each_other(claude):
    _, tokens = connect(claude)
    claude.cookies.set(auth.COOKIE, tokens["access_token"])
    assert claude.get("/api/projects").status_code == 401
    claude.cookies.clear()
    assert claude.post("/api/auth/login", json=ADMIN).status_code == 200
    assert rpc(claude, claude.cookies[auth.COOKIE], "tools/list").status_code == 401


def test_changing_the_password_disconnects(claude):
    client_id, tokens = connect(claude)
    claude.post("/api/auth/login", json=ADMIN)
    changed = claude.post("/api/auth/password", json={"current_password": ADMIN["password"], "new_password": "a brand new one"})
    assert changed.status_code == 204
    assert rpc(claude, tokens["access_token"], "tools/list").status_code == 401
    assert refresh(claude, client_id, tokens["refresh_token"]).json()["error"] == "invalid_grant"


def test_the_tools_read_and_act(claude):
    _, tokens = connect(claude)
    token = tokens["access_token"]
    started = rpc(claude, token, "initialize", {"protocolVersion": "2025-06-18", "capabilities": {}, "clientInfo": {"name": "t", "version": "1"}})
    assert started.json()["result"]["serverInfo"]["name"] == "projectstracker"

    claude.post("/api/auth/login", json=ADMIN)
    project = "project:" + claude.post("/api/projects", json={"name": "Site"}).json()["id"]
    habit = "habit:" + claude.post("/api/habits", json={"name": "Read"}).json()["id"]
    claude.cookies.clear()

    todo = call(claude, token, "add_todo", text="Write copy (~15m)", project_id=project)["id"]
    call(claude, token, "add_todo", text="Pick a headline", project_id=project, parent_id=todo)
    task = call(claude, token, "add_todo", text="Call the bank")["id"]
    call(claude, token, "log_habit", habit_id=habit, status="yes")
    call(claude, token, "start_timer", id=todo)
    call(claude, token, "set_next_up", items=[{"id": task, "why": "Quick"}, {"id": project, "why": "Waited longest"}])

    seen = call(claude, token, "get_overview")
    [shown] = seen["projects"]
    assert shown["id"] == project and shown["daysSinceWorked"] == 0
    assert shown["todos"][0]["subtodos"][0]["text"] == "Pick a headline"
    assert [t["id"] for t in seen["tasks"]] == [task]
    assert seen["habits"][0]["today"]["status"] == "yes"
    assert seen["timer"]["id"] == todo
    assert [(p["id"], p["why"]) for p in seen["plan"]] == [(task, "Quick"), (project, "Waited longest")]

    assert "under 2 minutes" in call(claude, token, "stop_timer")
    assert call(claude, token, "stop_timer") == "No timer was running"
    call(claude, token, "remove_from_next_up", plan_id=seen["plan"][0]["plan_id"])
    call(claude, token, "update_todo", todo_id=task, done=True)
    after = call(claude, token, "get_overview")
    assert after["tasks"] == [] and [p["id"] for p in after["plan"]] == [project]
    assert call(claude, token, "get_time_log")["sessions"] == []

    day = datetime.now(timezone.utc).date() - timedelta(days=1)
    logged = call(claude, token, "log_session", id=project, start=f"{day}T16:40:00Z", end=f"{day}T17:40:00Z", note="Applied")
    assert logged.startswith("Logged 60 minutes")
    [row] = call(claude, token, "get_time_log", days=3)["sessions"]
    assert row["name"] == "Site" and row["minutes"] == 60 and row["note"] == "Applied"
    refused = rpc(claude, token, "tools/call", {"name": "log_session", "arguments": {"id": project, "start": f"{day}T17:00:00Z", "end": f"{day}T16:00:00Z"}})
    assert refused.json()["result"]["isError"]


def set_completed(todo_id, at):
    """Put a to-do's completion at a chosen moment (None: ticked off before the date was saved)."""
    with SessionLocal() as db:
        todo = db.get(Todo, todo_id.removeprefix("todo:"))
        todo.completed_at = at and at.astimezone(timezone.utc).replace(tzinfo=None)
        db.commit()


def test_completed_items_say_what_and_where(claude):
    _, tokens = connect(claude)
    token = tokens["access_token"]
    claude.post("/api/auth/login", json=ADMIN)
    project = "project:" + claude.post("/api/projects", json={"name": "Site"}).json()["id"]

    todo = call(claude, token, "add_todo", text="Write copy", project_id=project)["id"]
    subtodo = call(claude, token, "add_todo", text="Headline", project_id=project, parent_id=todo)["id"]
    task = call(claude, token, "add_todo", text="Call the bank")["id"]
    subtask = call(claude, token, "add_todo", text="Find the number", parent_id=task)["id"]
    dropped = call(claude, token, "add_todo", text="Never mind")["id"]
    call(claude, token, "add_todo", text="Still open")
    claude.patch(f"/api/todos/{dropped.removeprefix('todo:')}", json={"cancelled": True})
    for ticked in (subtodo, todo, subtask, task):
        call(claude, token, "update_todo", todo_id=ticked, done=True)

    items = {i["id"]: i for i in call(claude, token, "get_completed")["items"]}
    assert set(items) == {todo, subtodo, task, subtask}
    where = ("type", "project_id", "project", "parent_id", "parent")
    assert [items[todo][k] for k in where] == ["to-do", project, "Site", None, None]
    assert [items[subtodo][k] for k in where] == ["sub-to-do", project, "Site", todo, "Write copy"]
    assert [items[task][k] for k in where] == ["task", None, None, None, None]
    assert [items[subtask][k] for k in where] == ["sub-task", None, None, task, "Call the bank"]

    call(claude, token, "update_todo", todo_id=task, done=False)
    assert task not in [i["id"] for i in call(claude, token, "get_completed")["items"]]

    # A project that is finished or put away keeps what was done on it
    key = project.removeprefix("project:")
    finished = next(s["id"] for s in claude.get("/api/statuses").json() if s["is_done"])
    assert claude.patch(f"/api/projects/{key}", json={"status_id": finished}).status_code == 200
    assert todo in [i["id"] for i in call(claude, token, "get_completed")["items"]]
    assert claude.post(f"/api/projects/{key}/archive").status_code == 200
    assert todo in [i["id"] for i in call(claude, token, "get_completed")["items"]]


def test_completed_items_by_local_day(claude):
    _, tokens = connect(claude)  # America/Mexico_City
    token = tokens["access_token"]
    midnight = datetime.now(ZoneInfo("America/Mexico_City")).replace(hour=0, minute=0, second=0, microsecond=0)
    start = midnight - timedelta(days=6)

    ids = {}
    for name, at in [("first", start), ("before", start - timedelta(minutes=1)), ("latest", midnight), ("old", None)]:
        ids[name] = call(claude, token, "add_todo", text=name)["id"]
        call(claude, token, "update_todo", todo_id=ids[name], done=True)
        set_completed(ids[name], at)

    week = call(claude, token, "get_completed")
    assert week["since"] == start.strftime("%Y-%m-%d")
    assert [(i["text"], i["completed_at"]) for i in week["items"]] == [
        ("latest", f"{midnight:%Y-%m-%d} 00:00"), ("first", f"{start:%Y-%m-%d} 00:00"),
    ]
    assert [i["text"] for i in call(claude, token, "get_completed", days=8)["items"]] == ["latest", "first", "before"]
    flagged = call(claude, token, "get_completed", days=1, include_unknown=True)["items"]
    assert [(i["text"], i["completed_at"]) for i in flagged] == [
        ("latest", f"{midnight:%Y-%m-%d} 00:00"), ("old", "unknown"),
    ]


def test_each_person_reaches_only_their_own(claude, make_user):
    owner = make_user("owner@example.com")
    project = owner.post("/api/projects", json={"name": "Private"}).json()["id"]
    make_user_password = "a perfectly fine password"
    _, tokens = connect(claude, {"email": "owner@example.com", "password": make_user_password})
    _, admin = connect(claude)
    assert [p["name"] for p in call(claude, tokens["access_token"], "get_overview")["projects"]] == ["Private"]
    assert call(claude, admin["access_token"], "get_overview")["projects"] == []
    refused = rpc(claude, admin["access_token"], "tools/call", {"name": "start_timer", "arguments": {"id": f"project:{project}"}})
    assert refused.json()["result"]["isError"]


def test_offers_no_delete_tools():
    names = {tool.name for tool in asyncio.run(mcp_tools.mcp.list_tools())}
    assert "get_overview" in names and not any("delete" in name for name in names)
