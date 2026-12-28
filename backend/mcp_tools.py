"""
The MCP tools: what a connected AI (Claude) can read and do
==========================================================
Each call is made through the app's own HTTP API, signed in as the person who connected, so every rule and
ownership check is the one the web app gets. mcp_http.py serves these at /api/mcp; oauth.py says who is asking.

There are no delete tools on purpose: the only thing that can be taken away is an entry on "Next up".
"""

from contextvars import ContextVar
from datetime import date, datetime, timedelta, timezone, tzinfo
from typing import Literal, Optional

import httpx
from mcp.server.fastmcp import FastMCP
from mcp.types import ToolAnnotations


def _when(text: str) -> datetime:
    return datetime.fromisoformat(text.replace("Z", "+00:00"))


def _split(ref: str, *kinds: str) -> tuple[str, str]:
    """"todo:abc" into ("todo", "abc"), when "todo" is one of the kinds wanted."""
    kind, _, key = ref.partition(":")
    if kind not in kinds or not key:
        raise ValueError(f"'{ref}' isn't a usable id here: give one of {', '.join(f'{k}:<id>' for k in kinds)}")
    return kind, key


def _todo(row: dict) -> dict:
    """A to-do as the tools name it: with the "todo:…" id the others take."""
    return {"id": f"todo:{row['id']}", "text": row["text"], "done": row["done"]}


class Tracker:
    """The tracker's API as one signed-in person. `http` already carries their session; `tz` is their time zone,
    which decides what "today" is (the server itself runs on UTC)."""

    def __init__(self, http: httpx.Client, tz: tzinfo = timezone.utc):
        self.http = http
        self.tz = tz

    def now(self) -> datetime:
        return datetime.now(self.tz)

    def local(self, text: str) -> str:
        return _when(text).astimezone(self.tz).strftime("%Y-%m-%d %H:%M")

    def since(self, days: int) -> datetime:
        """The start of a window of `days` days that ends today: local midnight."""
        return (self.now() - timedelta(days=days - 1)).replace(hour=0, minute=0, second=0, microsecond=0)

    def request(self, method: str, path: str, **kwargs):
        response = self.http.request(method, f"/api{path}", **kwargs)
        if response.is_error:
            try:
                detail = response.json().get("detail", response.text)
            except ValueError:
                detail = response.text
            raise ValueError(f"The tracker answered {response.status_code}: {detail}")
        return None if response.status_code == 204 else response.json()

    def get(self, path: str, **params):
        return self.request("GET", path, params=params)

    # ── Reading ──────────────────────────────────────────────────────────────

    def overview(self) -> dict:
        now = self.now()
        today = now.date()
        statuses = {s["id"]: s for s in self.get("/statuses")}
        projects = self.get("/projects")
        todos = self.get("/todos")
        sessions = self.get("/sessions")

        # Worked on: a session on it, or one of its to-dos ticked off (the same rule as the app's Feed)
        last: dict[str, datetime] = {}
        moments = [(s["project_id"], _when(s["end"]) if s["end"] else now) for s in sessions]
        moments += [(t["project_id"], _when(t["completed_at"])) for t in todos if t["completed_at"]]
        for project_id, at in moments:
            if project_id and (project_id not in last or at > last[project_id]):
                last[project_id] = at

        open_todos = [t for t in todos if not t["done"] and not t["cancelled_at"]]

        def tree(project_id: Optional[str], parent_id: Optional[str] = None) -> list[dict]:
            found = []
            for todo in open_todos:
                if todo["project_id"] != project_id or todo["parent_id"] != parent_id:
                    continue
                row = {"id": f"todo:{todo['id']}", "text": todo["text"]}
                if todo["working_since"]:
                    row["working"] = True
                subs = tree(project_id, todo["id"]) if parent_id is None else []
                if subs:
                    row["subtodos"] = subs
                found.append(row)
            return found

        open_projects = [
            p for p in projects if not p["archived_at"] and not statuses.get(p["status_id"], {}).get("is_done")
        ]

        habits = []
        for habit in self.get("/habits")["habits"]:
            if habit["archived"] or habit["removed_at"]:
                continue
            logged = next((e for e in habit["entries"] if e["entry_date"] == today.isoformat()), None)
            habits.append({
                "id": f"habit:{habit['id']}",
                "name": habit["name"],
                "type": habit["value_type"],
                "editable": habit["source"] == "app",
                "today": None if logged is None else {"status": logged["status"], "value": logged["value"]},
            })

        names = {f"project:{p['id']}": p["name"] for p in projects}
        names |= {f"todo:{t['id']}": t["text"] for t in todos}
        names |= {h["id"]: h["name"] for h in habits}

        plan = []
        for item in self.get("/plan"):
            ref = None if item["kind"] == "chore" else f"{item['kind']}:{item[item['kind'] + '_id']}"
            plan.append({
                "plan_id": item["id"],
                "id": ref,
                "name": item["label"] if ref is None else names.get(ref, ""),
                "why": item["why"],
            })

        running = self.get("/timer")
        if running:
            ref = f"todo:{running['todo_id']}" if running["todo_id"] else f"project:{running['project_id']}"
            running = {"id": ref, "name": names.get(ref, running["label"]), "since": self.local(running["start"])}

        return {
            "now": now.strftime("%A %Y-%m-%d %H:%M"),
            "timer": running,
            "plan": plan,
            "projects": [
                {
                    "id": f"project:{p['id']}",
                    "name": p["name"],
                    "status": statuses.get(p["status_id"], {}).get("name", ""),
                    # None: never worked on
                    "daysSinceWorked": (today - last[p["id"]].astimezone(self.tz).date()).days if p["id"] in last else None,
                    "everyDays": p["cadence_days"] or None,
                    "hoursLogged": round(p["total_seconds"] / 3600, 1),
                    "notes": p["notes"][:500],
                    "todos": tree(p["id"]),
                }
                for p in open_projects
            ],
            "tasks": tree(None),
            "habits": habits,
        }

    def time_log(self, days: int) -> dict:
        since = self.since(days)
        projects = {p["id"]: p["name"] for p in self.get("/projects")}
        todos = {t["id"]: t["text"] for t in self.get("/todos")}
        rows, totals = [], {}
        for s in self.get("/sessions", start=since.astimezone(timezone.utc).isoformat()):
            name = projects.get(s["project_id"]) or todos.get(s["todo_id"]) or s["label"]
            end = _when(s["end"]) if s["end"] else datetime.now(timezone.utc)
            minutes = int((end - max(_when(s["start"]), since)).total_seconds() // 60)
            totals[name] = totals.get(name, 0) + minutes
            rows.append({
                "name": name,
                "todo": todos.get(s["todo_id"]) if s["project_id"] else None,
                "start": self.local(s["start"]),
                "minutes": minutes,
                "running": s["end"] is None,
                "note": s["note"],
            })
        return {"since": since.strftime("%Y-%m-%d"), "minutesByName": totals, "sessions": rows}

    def completed(self, days: int, include_unknown: bool = False) -> dict:
        since = self.since(days)
        projects = {p["id"]: p["name"] for p in self.get("/projects")}  # finished and archived ones too
        todos = self.get("/todos")
        texts = {t["id"]: t["text"] for t in todos}
        # A cancelled to-do is closed (done), but was never completed
        done = [t for t in todos if t["done"] and not t["cancelled_at"]]
        dated = [t for t in done if t["completed_at"] and _when(t["completed_at"]) >= since]
        dated.sort(key=lambda t: _when(t["completed_at"]), reverse=True)
        # Ticked off before the date was saved: when isn't known, so no window applies to them
        undated = [t for t in done if not t["completed_at"]] if include_unknown else []

        def row(todo: dict) -> dict:
            project, parent = todo["project_id"], todo["parent_id"]
            return {
                "id": f"todo:{todo['id']}",
                "text": todo["text"],
                "completed_at": self.local(todo["completed_at"]) if todo["completed_at"] else "unknown",
                "type": ("sub-" if parent else "") + ("to-do" if project else "task"),
                "project_id": f"project:{project}" if project else None,
                "project": projects.get(project),
                "parent_id": f"todo:{parent}" if parent else None,
                "parent": texts.get(parent),
            }

        return {"since": since.strftime("%Y-%m-%d"), "items": [row(t) for t in dated + undated]}

    # ── Changing ─────────────────────────────────────────────────────────────

    def set_next_up(self, items: list[dict]) -> list[dict]:
        """Put these at the front of the plan, in this order; what is already on it and not named stays after."""
        ids = []
        for item in items:
            kind, key = _split(str(item.get("id", "")), "project", "todo", "habit", "chore")
            body = {"kind": kind, "why": str(item.get("why", ""))[:200]}
            body["label" if kind == "chore" else f"{kind}_id"] = key
            ids.append(self.request("POST", "/plan", json=body)["id"])
        return self.request("PUT", "/plan/order", json={"ids": ids})


# Whose tracker the current request is about: mcp_http.py sets it
current: ContextVar[Tracker] = ContextVar("tracker")
mcp = FastMCP("projectstracker")

READS = ToolAnnotations(readOnlyHint=True)
CHANGES = ToolAnnotations(readOnlyHint=False, destructiveHint=False)


@mcp.tool(annotations=READS)
def get_overview() -> dict:
    """What the user could work on right now: open projects (with days since last worked and their open to-dos),
    tasks, habits (with today's entry), the "Next up" plan and the running timer. Call this first: the other tools
    take the ids it returns."""
    return current.get().overview()


@mcp.tool(annotations=READS)
def get_time_log(days: int = 7) -> dict:
    """Time logged over the last `days` days (today included): totals per name and each session."""
    return current.get().time_log(max(1, min(days, 366)))


@mcp.tool(annotations=READS)
def get_completed(days: int = 7, include_unknown: bool = False) -> dict:
    """What was ticked off over the last `days` days (today included), newest first: to-dos, tasks and their subs,
    with the local date and time, finished and archived projects' too. Cancelled ones are not completed, so they are
    left out. `include_unknown` adds every item ticked off before dates were saved (whatever `days` is), with
    completed_at "unknown"."""
    return current.get().completed(max(1, min(days, 366)), include_unknown)


@mcp.tool(annotations=CHANGES)
def set_next_up(items: list[dict]) -> str:
    """Put things at the front of the "Next up" plan in the order given. Each item is {"id": "project:…" |
    "todo:…" | "habit:…" | "chore:<words>", "why": "<short reason shown to the user>"}. Nothing is removed:
    whatever is already on the plan and not listed stays after these."""
    current.get().set_next_up(items)
    return "Next up updated"


@mcp.tool(annotations=CHANGES)
def remove_from_next_up(plan_id: str) -> str:
    """Take one item off the "Next up" plan (by its plan_id). The project or to-do itself is not touched."""
    current.get().request("DELETE", f"/plan/{plan_id}")
    return "Removed from Next up"


@mcp.tool(annotations=CHANGES)
def add_todo(text: str, project_id: Optional[str] = None, parent_id: Optional[str] = None) -> dict:
    """Add a to-do. With `project_id` ("project:…") it goes on that project, without it is a task of its own.
    `parent_id` ("todo:…") makes it a sub-to-do; give the parent's project_id too, if it has one."""
    body: dict = {"text": text}
    if project_id:
        body["project_id"] = _split(project_id, "project")[1]
    if parent_id:
        body["parent_id"] = _split(parent_id, "todo")[1]
    return _todo(current.get().request("POST", "/todos", json=body))


@mcp.tool(annotations=CHANGES)
def update_todo(todo_id: str, text: Optional[str] = None, done: Optional[bool] = None) -> dict:
    """Rename a to-do or task, tick it off (done=true) or reopen it (done=false)."""
    body = {key: value for key, value in {"text": text, "done": done}.items() if value is not None}
    return _todo(current.get().request("PATCH", f"/todos/{_split(todo_id, 'todo')[1]}", json=body))


@mcp.tool(annotations=CHANGES)
def start_timer(id: str) -> str:
    """Start the timer on a project ("project:…") or a to-do or task ("todo:…"). Any other running timer stops."""
    kind, key = _split(id, "project", "todo")
    current.get().request("POST", "/timer/start", json={f"{kind}_id": key})
    return "Timer started"


@mcp.tool(annotations=CHANGES)
def stop_timer() -> str:
    """Stop the running timer. A session under 2 minutes is not kept."""
    tracker = current.get()
    if tracker.get("/timer") is None:
        return "No timer was running"
    stopped = tracker.request("POST", "/timer/stop")
    return "Stopped and saved" if stopped else "Stopped; it was under 2 minutes, so it was not kept"


@mcp.tool(annotations=CHANGES)
def log_session(id: str, start: str, end: str, note: str = "") -> str:
    """Log a past work session on a project ("project:…") or a to-do or task ("todo:…"), saved as if the timer had
    run. `start` and `end` are ISO 8601 times (e.g. "2026-12-17T16:40"); with no UTC offset they are the user's
    local time. The end can't be in the future. Check get_time_log first to avoid logging the same time twice."""
    tracker = current.get()
    kind, key = _split(id, "project", "todo")

    def utc(text: str) -> str:
        at = _when(text)
        return (at if at.tzinfo else at.replace(tzinfo=tracker.tz)).astimezone(timezone.utc).isoformat()

    session = tracker.request(
        "POST", "/sessions", json={f"{kind}_id": key, "start": utc(start), "end": utc(end), "note": note}
    )
    minutes = round((_when(session["end"]) - _when(session["start"])).total_seconds() / 60)
    return f"Logged {minutes} minutes, {tracker.local(session['start'])} to {tracker.local(session['end'])}"


@mcp.tool(annotations=CHANGES)
def log_habit(
    habit_id: str,
    status: Literal["yes", "no", "skip", "value", "unknown"],
    value: Optional[float] = None,
    day: Optional[str] = None,
) -> str:
    """Log a day of an editable habit (today unless `day` is YYYY-MM-DD). A yes/no habit takes yes, no or skip; a
    numerical one takes status="value" with `value`. "unknown" clears the day."""
    tracker = current.get()
    on = date.fromisoformat(day) if day else tracker.now().date()
    key = _split(habit_id, "habit")[1]
    tracker.request("PUT", f"/habits/{key}/entries/{on.isoformat()}", json={"status": status, "value": value})
    return f"Logged for {on.isoformat()}"
