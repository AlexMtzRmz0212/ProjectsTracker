from datetime import datetime, timedelta, timezone


def iso(dt: datetime) -> str:
    return dt.astimezone(timezone.utc).isoformat().replace("+00:00", "Z")


def now() -> datetime:
    return datetime.now(timezone.utc)


def make_project(client, name="Website", color="#8b5cf6", icon="code", **fields):
    res = client.post("/api/projects", json={"name": name, "color": color, "icon": icon, **fields})
    assert res.status_code == 201, res.text
    return res.json()


def statuses_by_name(client):
    return {s["name"]: s for s in client.get("/api/statuses").json()}


def start_timer(client, project, ran_for=timedelta(minutes=10)):
    """Start the timer as if it had been started `ran_for` ago (a stop under 2 minutes drops the session)."""
    run = client.post("/api/timer/start", json={"project_id": project["id"]}).json()
    res = client.patch(f"/api/sessions/{run['id']}", json={"start": iso(now() - ran_for)})
    assert res.status_code == 200, res.text
    return res.json()


def make_status(client, name="Paused", **fields):
    res = client.post("/api/statuses", json={"name": name, **fields})
    assert res.status_code == 201, res.text
    return res.json()


def test_only_one_status_is_pinned(client):
    active = statuses_by_name(client)["Active"]
    paused = make_status(client)
    assert active["is_pinned"] is False and paused["is_pinned"] is False

    assert client.patch(f"/api/statuses/{active['id']}", json={"is_pinned": True}).json()["is_pinned"] is True
    # Pinning another takes it away from the first
    assert client.patch(f"/api/statuses/{paused['id']}", json={"is_pinned": True}).json()["is_pinned"] is True
    assert {n: s["is_pinned"] for n, s in statuses_by_name(client).items() if n != "Done"} == {"Active": False, "Paused": True}
    # Unpinning leaves none pinned
    assert client.patch(f"/api/statuses/{paused['id']}", json={"is_pinned": False}).json()["is_pinned"] is False
    assert not any(s["is_pinned"] for s in client.get("/api/statuses").json())


# ── Projects ────────────────────────────────────────────────────────────────

def test_project_crud(client):
    a = make_project(client, "Alpha")
    b = make_project(client, "Beta", color="#10b981")
    assert a["status_id"] == statuses_by_name(client)["Active"]["id"]  # new projects start open
    assert a["notes"] == ""
    assert b["sort_order"] > a["sort_order"]

    listed = client.get("/api/projects").json()
    assert [p["name"] for p in listed] == ["Alpha", "Beta"]
    assert listed[0]["total_seconds"] == 0

    res = client.patch(f"/api/projects/{a['id']}", json={"name": "Alpha 2"})
    assert res.status_code == 200
    assert res.json()["name"] == "Alpha 2"

    assert client.delete(f"/api/projects/{a['id']}").status_code == 204
    assert [p["name"] for p in client.get("/api/projects").json()] == ["Beta"]


def test_project_validation(client):
    assert client.post("/api/projects", json={"name": ""}).status_code == 422
    assert client.post("/api/projects", json={"name": "X", "color": "red"}).status_code == 422
    assert client.patch("/api/projects/missing", json={"name": "X"}).status_code == 404


# ── Feed ────────────────────────────────────────────────────────────────────

def test_skip_stamps_the_project(client):
    p = make_project(client)
    assert p["skipped_at"] is None

    before = now()
    skipped = client.post(f"/api/projects/{p['id']}/skip")
    assert skipped.status_code == 200
    stamp = datetime.fromisoformat(skipped.json()["skipped_at"].replace("Z", "+00:00"))
    assert skipped.json()["skipped_at"].endswith("Z") and before - timedelta(seconds=1) <= stamp <= now() + timedelta(seconds=1)
    assert client.get("/api/projects").json()[0]["skipped_at"] == skipped.json()["skipped_at"]

    # Other edits leave it alone, and the project's other fields come back intact
    assert client.patch(f"/api/projects/{p['id']}", json={"name": "Renamed"}).json()["skipped_at"] == skipped.json()["skipped_at"]
    assert skipped.json()["name"] == p["name"] and skipped.json()["status_id"] == p["status_id"]


def test_skip_unknown_project(client):
    assert client.post("/api/projects/missing/skip").status_code == 404


# ── Archive ─────────────────────────────────────────────────────────────────

def test_archive_and_restore(client):
    p = make_project(client)
    assert p["archived_at"] is None

    before = now()
    archived = client.post(f"/api/projects/{p['id']}/archive")
    assert archived.status_code == 200
    body = archived.json()
    stamp = datetime.fromisoformat(body["archived_at"].replace("Z", "+00:00"))
    assert body["archived_at"].endswith("Z") and before - timedelta(seconds=1) <= stamp <= now() + timedelta(seconds=1)
    # Its other fields come back intact, and it stays in the list: the client decides what to show
    assert body["name"] == p["name"] and body["status_id"] == p["status_id"] and body["notes"] == p["notes"]
    assert client.get("/api/projects").json()[0]["archived_at"] == body["archived_at"]

    # Archiving again keeps the first moment, and other edits leave it alone
    assert client.post(f"/api/projects/{p['id']}/archive").json()["archived_at"] == body["archived_at"]
    assert client.patch(f"/api/projects/{p['id']}", json={"name": "Renamed"}).json()["archived_at"] == body["archived_at"]

    restored = client.post(f"/api/projects/{p['id']}/restore")
    assert restored.status_code == 200 and restored.json()["archived_at"] is None
    assert restored.json()["status_id"] == p["status_id"]  # back in the column it left
    assert client.get("/api/projects").json()[0]["archived_at"] is None


def test_archiving_a_project_stops_its_timer(client):
    p = make_project(client)
    other = make_project(client, "Other")
    client.post("/api/timer/start", json={"project_id": p["id"]})

    # Archiving some other project leaves the timer alone
    client.post(f"/api/projects/{other['id']}/archive")
    assert client.get("/api/timer").json() is not None

    client.post(f"/api/projects/{p['id']}/archive")
    assert client.get("/api/timer").json() is None


def test_cancelling_a_project_archives_it_and_restoring_brings_it_back(client):
    p = make_project(client)
    client.post("/api/timer/start", json={"project_id": p["id"]})
    assert p["cancelled_at"] is None

    cancelled = client.post(f"/api/projects/{p['id']}/cancel")
    assert cancelled.status_code == 200
    body = cancelled.json()
    assert body["cancelled_at"] is not None and body["archived_at"] is not None
    assert client.get("/api/timer").json() is None  # its timer is stopped
    # Cancelling again keeps the first moment
    assert client.post(f"/api/projects/{p['id']}/cancel").json()["cancelled_at"] == body["cancelled_at"]

    restored = client.post(f"/api/projects/{p['id']}/restore").json()
    assert restored["cancelled_at"] is None and restored["archived_at"] is None

    # A project that was only archived is not cancelled
    assert client.post(f"/api/projects/{p['id']}/archive").json()["cancelled_at"] is None
    assert client.post("/api/projects/nope/cancel").status_code == 404


def test_archive_unknown_project(client):
    assert client.post("/api/projects/missing/archive").status_code == 404
    assert client.post("/api/projects/missing/restore").status_code == 404


def test_archived_projects_keep_their_status_and_can_be_deleted(client):
    paused = make_status(client, "Paused")
    p = make_project(client, status_id=paused["id"])
    client.post(f"/api/projects/{p['id']}/archive")

    # Out of sight, but still using its status
    res = client.delete(f"/api/statuses/{paused['id']}")
    assert res.status_code == 409 and "1 project still use" in res.json()["detail"]

    assert client.delete(f"/api/projects/{p['id']}").status_code == 204
    assert client.delete(f"/api/statuses/{paused['id']}").status_code == 204


def test_patch_cannot_archive(client):
    p = make_project(client)
    res = client.patch(f"/api/projects/{p['id']}", json={"archived_at": iso(now())})
    assert res.status_code == 200 and res.json()["archived_at"] is None


# ── Notes and to-dos ────────────────────────────────────────────────────────

def test_project_notes(client):
    p = make_project(client, notes="first thoughts")
    assert p["notes"] == "first thoughts"
    res = client.patch(f"/api/projects/{p['id']}", json={"notes": "line one\nline two"})
    assert res.json()["notes"] == "line one\nline two"
    assert client.patch(f"/api/projects/{p['id']}", json={"notes": ""}).json()["notes"] == ""  # can be cleared
    assert client.patch(f"/api/projects/{p['id']}", json={"notes": None}).status_code == 422
    assert client.patch(f"/api/projects/{p['id']}", json={"notes": "x" * 20_001}).status_code == 422
    assert client.patch(f"/api/projects/{p['id']}", json={"name": "Renamed"}).json()["notes"] == ""  # untouched by other edits


def test_project_cadence(client):
    p = make_project(client)
    assert p["cadence_days"] == 0  # no cadence unless one is set
    made = client.post("/api/projects", json={"name": "Weekly", "cadence_days": 7}).json()
    assert made["cadence_days"] == 7

    assert client.patch(f"/api/projects/{p['id']}", json={"cadence_days": 30}).json()["cadence_days"] == 30
    assert client.patch(f"/api/projects/{p['id']}", json={"name": "Renamed"}).json()["cadence_days"] == 30  # untouched by other edits
    assert client.patch(f"/api/projects/{p['id']}", json={"cadence_days": 0}).json()["cadence_days"] == 0  # can be cleared
    assert client.patch(f"/api/projects/{p['id']}", json={"cadence_days": None}).status_code == 422
    assert client.patch(f"/api/projects/{p['id']}", json={"cadence_days": -1}).status_code == 422
    assert client.patch(f"/api/projects/{p['id']}", json={"cadence_days": 366}).status_code == 422


def make_todo(client, project_id, text="Write the intro"):
    res = client.post("/api/todos", json={"project_id": project_id, "text": text})
    assert res.status_code == 201, res.text
    return res.json()


def test_todo_crud(client):
    p = make_project(client)
    a = make_todo(client, p["id"], "  First  ")
    b = make_todo(client, p["id"], "Second")
    assert a["text"] == "First" and a["done"] is False
    assert b["sort_order"] > a["sort_order"]
    assert [t["text"] for t in client.get("/api/todos").json()] == ["First", "Second"]

    res = client.patch(f"/api/todos/{a['id']}", json={"done": True})
    assert res.json()["done"] is True and res.json()["text"] == "First"
    assert client.patch(f"/api/todos/{a['id']}", json={"done": False, "text": "First, edited"}).json()["done"] is False

    assert client.delete(f"/api/todos/{b['id']}").status_code == 204
    assert [t["text"] for t in client.get("/api/todos").json()] == ["First, edited"]
    assert client.delete(f"/api/todos/{b['id']}").status_code == 404


def test_todo_can_be_added_at_the_front(client):
    p = make_project(client)
    a = make_todo(client, p["id"], "First")
    b = make_todo(client, p["id"], "Second")
    front = client.post("/api/todos", json={"project_id": p["id"], "text": "On top", "position": "top"})
    assert front.status_code == 201, front.text
    assert front.json()["sort_order"] < min(a["sort_order"], b["sort_order"])
    assert "position" not in front.json()
    assert [t["text"] for t in client.get("/api/todos").json()] == ["On top", "First", "Second"]

    # Another one on top goes ahead of that one, and the default is still the back
    again = client.post("/api/todos", json={"project_id": p["id"], "text": "Newer", "position": "top"}).json()
    assert again["sort_order"] < front.json()["sort_order"]
    last = make_todo(client, p["id"], "Last")
    assert last["sort_order"] > b["sort_order"]

    # A sub-to-do goes to the back of the list, even when it asks for the front
    sub = client.post("/api/todos", json={"project_id": p["id"], "text": "Step", "parent_id": a["id"], "position": "top"}).json()
    assert sub["sort_order"] > last["sort_order"]
    assert client.post("/api/todos", json={"project_id": p["id"], "text": "x", "position": "middle"}).status_code == 422


def test_todo_completed_at_follows_done(client):
    p = make_project(client)
    t = make_todo(client, p["id"])
    assert t["completed_at"] is None

    before = now()
    ticked = client.patch(f"/api/todos/{t['id']}", json={"done": True}).json()
    stamp = datetime.fromisoformat(ticked["completed_at"].replace("Z", "+00:00"))
    assert ticked["completed_at"].endswith("Z") and before - timedelta(seconds=1) <= stamp <= now() + timedelta(seconds=1)

    # Editing the text, or ticking an already done to-do, keeps the original moment
    assert client.patch(f"/api/todos/{t['id']}", json={"text": "Renamed"}).json()["completed_at"] == ticked["completed_at"]
    assert client.patch(f"/api/todos/{t['id']}", json={"done": True}).json()["completed_at"] == ticked["completed_at"]

    unticked = client.patch(f"/api/todos/{t['id']}", json={"done": False}).json()
    assert unticked["completed_at"] is None
    assert client.get("/api/todos").json()[0]["completed_at"] is None


def test_todo_validation(client):
    p = make_project(client)
    assert client.post("/api/todos", json={"project_id": p["id"], "text": "   "}).status_code == 422
    assert client.post("/api/todos", json={"project_id": p["id"], "text": "x" * 251}).status_code == 422
    assert client.post("/api/todos", json={"project_id": "nope", "text": "Hi"}).status_code == 404
    assert client.patch("/api/todos/missing", json={"done": True}).status_code == 404


def test_sub_todos(client):
    p = make_project(client)
    other = make_project(client, "Other")
    parent = make_todo(client, p["id"], "Parent")
    assert parent["parent_id"] is None

    sub = client.post("/api/todos", json={"project_id": p["id"], "text": "Sub", "parent_id": parent["id"]})
    assert sub.status_code == 201 and sub.json()["parent_id"] == parent["id"]

    # One level only, on the same project, under a to-do that exists
    bad = {"project_id": p["id"], "text": "Deeper", "parent_id": sub.json()["id"]}
    assert client.post("/api/todos", json=bad).status_code == 422
    assert client.post("/api/todos", json={**bad, "project_id": other["id"], "parent_id": parent["id"]}).status_code == 422
    assert client.post("/api/todos", json={**bad, "parent_id": "nope"}).status_code == 404

    # Deleting the parent takes its sub-to-dos along
    assert client.delete(f"/api/todos/{parent['id']}").status_code == 204
    assert client.get("/api/todos").json() == []


def test_deleting_a_project_deletes_its_todos(client):
    p = make_project(client)
    keep = make_project(client, "Keep")
    make_todo(client, p["id"])
    kept = make_todo(client, keep["id"], "Stays")
    assert client.delete(f"/api/projects/{p['id']}").status_code == 204
    assert [t["id"] for t in client.get("/api/todos").json()] == [kept["id"]]


def test_running_session_note_can_be_edited(client):
    p = make_project(client)
    run = start_timer(client, p)
    res = client.patch(f"/api/sessions/{run['id']}", json={"note": "drafting the intro"})
    assert res.status_code == 200
    assert res.json()["note"] == "drafting the intro" and res.json()["end"] is None  # still running
    stopped = client.post("/api/timer/stop").json()
    assert stopped["note"] == "drafting the intro"


# ── Statuses ────────────────────────────────────────────────────────────────

def test_default_statuses(client):
    listed = client.get("/api/statuses").json()
    assert [(s["name"], s["is_done"]) for s in listed] == [("Active", False), ("Done", True)]


def test_project_status_changes(client):
    p = make_project(client)
    paused = make_status(client, "Paused")
    done = statuses_by_name(client)["Done"]

    res = client.patch(f"/api/projects/{p['id']}", json={"status_id": paused["id"]})
    assert res.json()["status_id"] == paused["id"]
    assert make_project(client, "Idea", status_id=paused["id"])["status_id"] == paused["id"]

    assert client.patch(f"/api/projects/{p['id']}", json={"status_id": done["id"]}).status_code == 200
    assert client.patch(f"/api/projects/{p['id']}", json={"status_id": None}).status_code == 422
    assert client.patch(f"/api/projects/{p['id']}", json={"status_id": "nope"}).status_code == 404
    assert client.post("/api/projects", json={"name": "X", "status_id": "nope"}).status_code == 404


def test_finishing_a_project_stops_its_timer(client):
    p = make_project(client)
    other = make_project(client, "Other")
    done = statuses_by_name(client)["Done"]
    client.post("/api/timer/start", json={"project_id": p["id"]})

    # Finishing some other project leaves the timer alone
    client.patch(f"/api/projects/{other['id']}", json={"status_id": done["id"]})
    assert client.get("/api/timer").json() is not None

    client.patch(f"/api/projects/{p['id']}", json={"status_id": done["id"]})
    assert client.get("/api/timer").json() is None


def test_marking_a_status_done_stops_timers_in_it(client):
    paused = make_status(client, "Paused")
    p = make_project(client, status_id=paused["id"])
    client.post("/api/timer/start", json={"project_id": p["id"]})
    assert client.patch(f"/api/statuses/{paused['id']}", json={"is_done": True}).json()["is_done"] is True
    assert client.get("/api/timer").json() is None


def test_status_in_use_cannot_be_deleted(client):
    paused = make_status(client, "Paused")
    p = make_project(client, status_id=paused["id"])
    res = client.delete(f"/api/statuses/{paused['id']}")
    assert res.status_code == 409 and "1 project still use" in res.json()["detail"]

    client.patch(f"/api/projects/{p['id']}", json={"status_id": statuses_by_name(client)["Active"]["id"]})
    assert client.delete(f"/api/statuses/{paused['id']}").status_code == 204
    assert client.delete(f"/api/statuses/{paused['id']}").status_code == 404


def test_one_open_status_must_remain(client):
    active = statuses_by_name(client)["Active"]
    assert client.delete(f"/api/statuses/{active['id']}").status_code == 409
    assert client.patch(f"/api/statuses/{active['id']}", json={"is_done": True}).status_code == 409

    # With a second open status, either can go
    idea = make_status(client, "Idea")
    assert client.patch(f"/api/statuses/{active['id']}", json={"is_done": True}).status_code == 200
    assert client.delete(f"/api/statuses/{idea['id']}").status_code == 409  # now the only open one
    # A finished status can always be deleted when unused
    assert client.delete(f"/api/statuses/{statuses_by_name(client)['Done']['id']}").status_code == 204


def test_new_projects_default_to_the_first_open_status(client):
    active = statuses_by_name(client)["Active"]
    idea = make_status(client, "Idea")
    client.patch(f"/api/statuses/{active['id']}", json={"sort_order": 99})  # Idea now sorts first among open ones
    assert make_project(client)["status_id"] == idea["id"]


def test_status_validation(client):
    assert client.post("/api/statuses", json={"name": "done"}).status_code == 409
    assert client.post("/api/statuses", json={"name": ""}).status_code == 422
    assert client.patch("/api/statuses/missing", json={"name": "X"}).status_code == 404


# ── Timer ───────────────────────────────────────────────────────────────────

def test_timer_switches_projects(client):
    a = make_project(client, "A")
    b = make_project(client, "B")
    assert client.get("/api/timer").json() is None

    run_a = start_timer(client, a)
    assert run_a["end"] is None
    assert run_a["start"].endswith("Z")

    # Starting the same project again keeps the same session running
    again = client.post("/api/timer/start", json={"project_id": a["id"]}).json()
    assert again["id"] == run_a["id"]

    # Starting B closes A
    run_b = client.post("/api/timer/start", json={"project_id": b["id"]}).json()
    assert run_b["project_id"] == b["id"]
    sessions = {s["id"]: s for s in client.get("/api/sessions").json()}
    assert sessions[run_a["id"]]["end"] is not None
    assert sessions[run_b["id"]]["end"] is None
    assert client.get("/api/timer").json()["id"] == run_b["id"]

    # B has only just started, so stopping it keeps nothing
    assert client.post("/api/timer/stop").json() is None
    assert client.get("/api/timer").json() is None
    assert [s["id"] for s in client.get("/api/sessions").json()] == [run_a["id"]]
    assert client.post("/api/timer/stop").json() is None


def test_timer_stop_keeps_a_real_session(client):
    p = make_project(client)
    run = start_timer(client, p, ran_for=timedelta(minutes=3))
    stopped = client.post("/api/timer/stop").json()
    assert stopped["id"] == run["id"] and stopped["end"] is not None
    assert client.get("/api/projects").json()[0]["total_seconds"] >= 180


def test_pausing_keeps_even_a_short_session(client):
    """A pause stops with keep=true: the person is coming back, so nothing is dropped."""
    p = make_project(client)
    client.post("/api/timer/start", json={"project_id": p["id"]})
    stopped = client.post("/api/timer/stop?keep=true").json()
    assert stopped["end"] is not None
    assert [s["id"] for s in client.get("/api/sessions").json()] == [stopped["id"]]
    assert client.get("/api/timer").json() is None


def test_sessions_under_two_minutes_are_not_registered(client):
    a = make_project(client, "A")
    b = make_project(client, "B")

    # Stopped right away
    client.post("/api/timer/start", json={"project_id": a["id"]})
    assert client.post("/api/timer/stop").json() is None
    assert client.get("/api/sessions").json() == []

    # Switched away from right away: A leaves nothing, B is running
    client.post("/api/timer/start", json={"project_id": a["id"]})
    run_b = client.post("/api/timer/start", json={"project_id": b["id"]}).json()
    assert [s["id"] for s in client.get("/api/sessions").json()] == [run_b["id"]]

    # Just under the limit is dropped; just over is kept
    start_timer(client, a, ran_for=timedelta(seconds=110))
    run_c = client.post("/api/timer/start", json={"project_id": b["id"]}).json()
    assert [s["id"] for s in client.get("/api/sessions").json()] == [run_c["id"]]
    start_timer(client, a, ran_for=timedelta(seconds=130))
    assert client.post("/api/timer/stop").json()["end"] is not None

    # Finishing a project stops its timer the same way
    done = statuses_by_name(client)["Done"]
    client.post("/api/timer/start", json={"project_id": a["id"]})
    client.patch(f"/api/projects/{a['id']}", json={"status_id": done["id"]})
    assert client.get("/api/timer").json() is None
    assert len(client.get("/api/sessions").json()) == 1  # only the 130 second one

    # Typing a short session in by hand is still allowed
    end = now() - timedelta(hours=1)
    res = client.post(
        "/api/sessions", json={"project_id": b["id"], "start": iso(end - timedelta(seconds=30)), "end": iso(end)}
    )
    assert res.status_code == 201


def test_timer_unknown_project(client):
    assert client.post("/api/timer/start", json={"project_id": "nope"}).status_code == 404


# ── Sessions ────────────────────────────────────────────────────────────────

def test_manual_session_and_totals(client):
    p = make_project(client)
    end = now() - timedelta(hours=1)
    start = end - timedelta(hours=2)
    res = client.post(
        "/api/sessions",
        json={"project_id": p["id"], "start": iso(start), "end": iso(end), "note": "refactor"},
    )
    assert res.status_code == 201, res.text
    assert res.json()["note"] == "refactor"

    total = client.get("/api/projects").json()[0]["total_seconds"]
    assert abs(total - 7200) <= 1


def test_session_validation(client):
    p = make_project(client)
    t = now() - timedelta(hours=3)
    bad_order = {"project_id": p["id"], "start": iso(t), "end": iso(t - timedelta(minutes=5))}
    assert client.post("/api/sessions", json=bad_order).status_code == 422

    same = {"project_id": p["id"], "start": iso(t), "end": iso(t)}
    assert client.post("/api/sessions", json=same).status_code == 422

    future = {"project_id": p["id"], "start": iso(now()), "end": iso(now() + timedelta(hours=1))}
    assert client.post("/api/sessions", json=future).status_code == 422

    missing = {"project_id": "nope", "start": iso(t), "end": iso(t + timedelta(minutes=5))}
    assert client.post("/api/sessions", json=missing).status_code == 404


def test_session_update_and_delete(client):
    p = make_project(client)
    end = now() - timedelta(hours=1)
    s = client.post(
        "/api/sessions",
        json={"project_id": p["id"], "start": iso(end - timedelta(hours=1)), "end": iso(end)},
    ).json()

    # Moving start past end is rejected
    res = client.patch(f"/api/sessions/{s['id']}", json={"start": iso(end + timedelta(minutes=1))})
    assert res.status_code == 422

    res = client.patch(f"/api/sessions/{s['id']}", json={"note": "edited"})
    assert res.status_code == 200 and res.json()["note"] == "edited"

    assert client.delete(f"/api/sessions/{s['id']}").status_code == 204
    assert client.get("/api/sessions").json() == []


def test_timezone_offsets_are_normalised(client):
    p = make_project(client)
    # 10:00-11:00 at UTC-06:00 is 16:00-17:00 UTC
    res = client.post(
        "/api/sessions",
        json={
            "project_id": p["id"],
            "start": "2026-01-15T10:00:00-06:00",
            "end": "2026-01-15T11:00:00-06:00",
        },
    )
    assert res.status_code == 201
    assert res.json()["start"] == "2026-01-15T16:00:00Z"
    assert res.json()["end"] == "2026-01-15T17:00:00Z"


def test_range_query(client):
    p = make_project(client)

    def add(start, end):
        client.post(
            "/api/sessions",
            json={"project_id": p["id"], "start": iso(start), "end": iso(end)},
        )

    base = datetime(2026, 3, 10, 12, tzinfo=timezone.utc)
    add(base - timedelta(days=5), base - timedelta(days=5, hours=-1))  # before the range
    add(base, base + timedelta(hours=1))                               # inside
    add(base - timedelta(days=1, hours=1), base - timedelta(days=1) + timedelta(hours=1))  # straddles start

    lo = base - timedelta(days=1)
    hi = base + timedelta(days=1)
    got = client.get("/api/sessions", params={"start": iso(lo), "end": iso(hi)}).json()
    assert len(got) == 2

    # A running session overlaps any range that ends after it started
    client.post("/api/timer/start", json={"project_id": p["id"]})
    got = client.get("/api/sessions", params={"start": iso(now() - timedelta(days=1))}).json()
    assert any(s["end"] is None for s in got)


def test_delete_project_cascades_sessions(client):
    p = make_project(client)
    keep = make_project(client, "Keep")
    end = now() - timedelta(hours=1)
    for proj in (p, keep):
        client.post(
            "/api/sessions",
            json={"project_id": proj["id"], "start": iso(end - timedelta(hours=1)), "end": iso(end)},
        )
    client.post("/api/timer/start", json={"project_id": p["id"]})

    assert client.delete(f"/api/projects/{p['id']}").status_code == 204
    remaining = client.get("/api/sessions").json()
    assert [s["project_id"] for s in remaining] == [keep["id"]]
    assert client.get("/api/timer").json() is None


# ── Pomodoros ───────────────────────────────────────────────────────────────

def make_pomodoro(client, ended_ago=timedelta(hours=1), length=timedelta(minutes=25), **fields):
    end = now() - ended_ago
    res = client.post("/api/pomodoros", json={"start": iso(end - length), "end": iso(end), **fields})
    assert res.status_code == 201, res.text
    return res.json()


def test_pomodoro_is_saved_and_listed(client):
    assert client.get("/api/pomodoros").json() == []
    made = make_pomodoro(client)
    assert client.get("/api/pomodoros").json() == [made]


def test_a_cut_short_pomodoro_is_kept_and_marked(client):
    assert make_pomodoro(client)["completed"] is True  # a focus that ran out is the default
    short = make_pomodoro(client, length=timedelta(minutes=7), completed=False)
    assert short["completed"] is False
    assert [p["completed"] for p in client.get("/api/pomodoros").json()] == [True, False]


def test_pomodoros_are_listed_by_overlap(client):
    old = make_pomodoro(client, ended_ago=timedelta(days=3))
    recent = make_pomodoro(client, ended_ago=timedelta(hours=1))
    since = iso(now() - timedelta(days=1))
    assert [p["id"] for p in client.get("/api/pomodoros", params={"start": since}).json()] == [recent["id"]]
    until = iso(now() - timedelta(days=2))
    assert [p["id"] for p in client.get("/api/pomodoros", params={"end": until}).json()] == [old["id"]]


def test_tags_can_be_merged_into_one(client, make_user):
    for ago, label in enumerate(["Reading", "reading", "Email", " READING ", "Admin"], start=1):
        make_pomodoro(client, ended_ago=timedelta(hours=ago), label=label)
    project = client.post("/api/projects", json={"name": "Reading"}).json()
    for_project = make_pomodoro(client, ended_ago=timedelta(hours=9), project_id=project["id"])  # labelled "Reading", but for a project
    other = make_user("merger@example.com")
    theirs = make_pomodoro(other, ended_ago=timedelta(hours=1), label="reading")

    res = client.post("/api/pomodoros/merge-labels", json={"labels": ["reading", "Email"], "into": "Deep work"})
    assert res.status_code == 200 and res.json() == {"updated": 4}
    labels = {p["id"]: p["label"] for p in client.get("/api/pomodoros").json()}
    assert sorted(labels.values()) == ["Admin", "Deep work", "Deep work", "Deep work", "Deep work", "Reading"]
    assert labels[for_project["id"]] == "Reading"  # a pomodoro for a project keeps its name
    assert other.get("/api/pomodoros").json()[0]["label"] == "reading" and theirs["label"] == "reading"  # someone else's are untouched

    assert client.post("/api/pomodoros/merge-labels", json={"labels": [], "into": "x"}).status_code == 422
    assert client.post("/api/pomodoros/merge-labels", json={"labels": ["a"], "into": "  "}).status_code == 422


def test_pomodoro_validation(client):
    t = now() - timedelta(hours=1)
    backwards = {"start": iso(t), "end": iso(t - timedelta(minutes=5))}
    assert client.post("/api/pomodoros", json=backwards).status_code == 422
    future = {"start": iso(now()), "end": iso(now() + timedelta(hours=1))}
    assert client.post("/api/pomodoros", json=future).status_code == 422
    assert client.post("/api/pomodoros", json={"start": iso(t)}).status_code == 422


# ── Interest counter (public) ───────────────────────────────────────────────

def vote(client, visitor_id):
    return client.post("/api/interest", json={"visitor_id": visitor_id})


def test_interest_counts_each_visitor_once(client):
    assert client.get("/api/interest").json() == {"count": 0}

    assert vote(client, "a" * 24).json() == {"count": 1}
    assert vote(client, "a" * 24).json() == {"count": 1}  # same visitor, no change
    assert vote(client, "b" * 24).json() == {"count": 2}
    assert client.get("/api/interest").json() == {"count": 2}


def test_interest_rejects_malformed_ids(client):
    assert vote(client, "short").status_code == 422
    assert vote(client, "has spaces and punctuation!!").status_code == 422
    assert client.get("/api/interest").json() == {"count": 0}


def test_interest_is_rate_limited(client, monkeypatch):
    from backend import main

    monkeypatch.setattr(main, "INTEREST_MAX_PER_WINDOW", 2)
    assert vote(client, "a" * 24).status_code == 200
    assert vote(client, "b" * 24).status_code == 200
    assert vote(client, "c" * 24).status_code == 429
    assert vote(client, "a" * 24).json() == {"count": 2}  # existing voters are unaffected


# ── Interest notes (public write, owner read) ───────────────────────────────

def write_note(client, visitor_id="a" * 24, **fields):
    return client.post("/api/interest/message", json={"visitor_id": visitor_id, **fields})


def test_note_is_saved_and_counts_as_interest(client):
    res = write_note(client, email="  sam@example.com ", message="  Would track my thesis hours.  ")
    assert res.status_code == 200
    assert res.json() == {"count": 1}  # writing in registers the vote too

    inbox = client.get("/api/interest/messages").json()
    assert inbox["count"] == 1
    assert len(inbox["messages"]) == 1
    note = inbox["messages"][0]
    assert note["email"] == "sam@example.com"  # whitespace trimmed
    assert note["message"] == "Would track my thesis hours."
    assert note["created_at"].endswith("Z")


def test_note_alone_or_email_alone_is_enough(client):
    assert write_note(client, "a" * 24, message="Just a note").status_code == 200
    assert write_note(client, "b" * 24, email="lee@example.com").status_code == 200
    assert len(client.get("/api/interest/messages").json()["messages"]) == 2


def test_note_needs_something_and_a_sane_email(client):
    assert write_note(client).status_code == 422
    assert write_note(client, email="   ", message="  ").status_code == 422
    assert write_note(client, email="not-an-email").status_code == 422
    assert write_note(client, message="x" * 1001).status_code == 422
    assert client.get("/api/interest/messages").json() == {"count": 0, "messages": []}


def test_sending_again_replaces_the_note(client):
    write_note(client, message="first")
    write_note(client, message="second")
    inbox = client.get("/api/interest/messages").json()
    assert inbox["count"] == 1
    assert [m["message"] for m in inbox["messages"]] == ["second"]


def test_notes_are_rate_limited_but_replacements_are_not(client, monkeypatch):
    from backend import main

    monkeypatch.setattr(main, "INTEREST_MESSAGES_MAX_PER_WINDOW", 1)
    assert write_note(client, "a" * 24, message="one").status_code == 200
    assert write_note(client, "b" * 24, message="two").status_code == 429
    assert write_note(client, "a" * 24, message="one, edited").status_code == 200


def test_owner_can_delete_a_note_but_the_vote_stays(client):
    write_note(client, message="please remove me")
    assert client.delete(f"/api/interest/messages/{'a' * 24}").status_code == 204
    assert client.get("/api/interest/messages").json() == {"count": 1, "messages": []}
    assert client.delete(f"/api/interest/messages/{'a' * 24}").status_code == 404


# ── Tasks (to-dos with no project) ──────────────────────────────────────────

def make_task(client, text="Renew passport"):
    res = client.post("/api/todos", json={"text": text})
    assert res.status_code == 201, res.text
    assert res.json()["project_id"] is None
    return res.json()


def test_a_task_can_be_timed_and_logged(client):
    task = make_task(client)
    run = client.post("/api/timer/start", json={"todo_id": task["id"]}).json()
    assert run["project_id"] is None and run["todo_id"] == task["id"]

    t1 = now() - timedelta(hours=2)
    res = client.post("/api/sessions", json={"todo_id": task["id"], "start": iso(t1), "end": iso(t1 + timedelta(minutes=45))})
    assert res.status_code == 201, res.text
    listed = {t["id"]: t for t in client.get("/api/todos").json()}
    assert listed[task["id"]]["total_seconds"] == 45 * 60

    # A task's time isn't any project's
    project = make_project(client)
    assert client.get("/api/projects").json()[0]["total_seconds"] == 0
    # ...and a project's session can't name a task
    res = client.post(
        "/api/sessions",
        json={"project_id": project["id"], "todo_id": task["id"], "start": iso(t1), "end": iso(t1 + timedelta(minutes=5))},
    )
    assert res.status_code == 422


def test_a_session_needs_a_project_or_a_task(client):
    t1 = now() - timedelta(hours=1)
    res = client.post("/api/sessions", json={"start": iso(t1), "end": iso(t1 + timedelta(minutes=5))})
    assert res.status_code == 422
    assert client.post("/api/timer/start", json={}).status_code == 422


def test_a_session_moves_between_a_project_and_a_task(client):
    project = make_project(client)
    task = make_task(client)
    t1 = now() - timedelta(hours=1)
    session = client.post(
        "/api/sessions", json={"project_id": project["id"], "start": iso(t1), "end": iso(t1 + timedelta(minutes=30))}
    ).json()
    moved = client.patch(f"/api/sessions/{session['id']}", json={"project_id": None, "todo_id": task["id"]}).json()
    assert moved["project_id"] is None and moved["todo_id"] == task["id"]
    back = client.patch(f"/api/sessions/{session['id']}", json={"project_id": project["id"], "todo_id": None}).json()
    assert back["project_id"] == project["id"] and back["todo_id"] is None


def test_a_chore_is_a_session_with_only_a_label(client):
    project = make_project(client)
    t1 = now() - timedelta(hours=1)
    span = {"start": iso(t1), "end": iso(t1 + timedelta(minutes=30))}
    chore = client.post("/api/sessions", json={"label": "  Laundry ", **span})
    assert chore.status_code == 201, chore.text
    chore = chore.json()
    assert chore["label"] == "Laundry" and chore["project_id"] is None and chore["todo_id"] is None
    assert client.get("/api/projects").json()[0]["total_seconds"] == 0  # nobody's time

    # A chore moves onto a project (the label goes), and back
    moved = client.patch(f"/api/sessions/{chore['id']}", json={"project_id": project["id"], "todo_id": None, "label": ""}).json()
    assert moved["project_id"] == project["id"] and moved["label"] == ""
    back = client.patch(f"/api/sessions/{chore['id']}", json={"project_id": None, "todo_id": None, "label": "Dishes"}).json()
    assert back["project_id"] is None and back["label"] == "Dishes"

    # A project's session keeps no label, and an edit that names nothing is refused
    kept = client.post("/api/sessions", json={"project_id": project["id"], "label": "Laundry", **span}).json()
    assert kept["label"] == ""
    assert client.patch(f"/api/sessions/{back['id']}", json={"label": "  "}).status_code == 422


def test_ticking_a_task_off_stops_its_timer_and_deleting_it_takes_its_time(client):
    task = make_task(client)
    run = client.post("/api/timer/start", json={"todo_id": task["id"]}).json()
    client.patch(f"/api/sessions/{run['id']}", json={"start": iso(now() - timedelta(minutes=10))})
    client.patch(f"/api/todos/{task['id']}", json={"done": True})
    assert client.get("/api/timer").json() is None
    assert len(client.get("/api/sessions").json()) == 1

    assert client.delete(f"/api/todos/{task['id']}").status_code == 204
    assert client.get("/api/sessions").json() == []


def test_deleting_a_project_todo_keeps_its_time_on_the_project(client):
    project = make_project(client)
    todo = client.post("/api/todos", json={"project_id": project["id"], "text": "Hero"}).json()
    t1 = now() - timedelta(hours=1)
    session = client.post(
        "/api/sessions", json={"todo_id": todo["id"], "start": iso(t1), "end": iso(t1 + timedelta(minutes=30))}
    ).json()
    assert session["project_id"] == project["id"]  # filled in from the to-do
    client.delete(f"/api/todos/{todo['id']}")
    kept = client.get("/api/sessions").json()
    assert len(kept) == 1 and kept[0]["project_id"] == project["id"] and kept[0]["todo_id"] is None


def test_working_on_follows_the_flag_and_clears_when_done(client):
    project = make_project(client)
    a = client.post("/api/todos", json={"project_id": project["id"], "text": "A"}).json()
    b = client.post("/api/todos", json={"project_id": project["id"], "text": "B"}).json()
    assert a["working_since"] is None
    marked = client.patch(f"/api/todos/{a['id']}", json={"working": True}).json()
    assert marked["working_since"] is not None
    # Any number at once, and marking again keeps the first moment
    assert client.patch(f"/api/todos/{b['id']}", json={"working": True}).json()["working_since"] is not None
    assert client.patch(f"/api/todos/{a['id']}", json={"working": True}).json()["working_since"] == marked["working_since"]
    assert client.patch(f"/api/todos/{a['id']}", json={"working": False}).json()["working_since"] is None
    assert client.patch(f"/api/todos/{b['id']}", json={"done": True}).json()["working_since"] is None


def test_closing_a_parent_closes_its_open_subs(client):
    project = make_project(client)
    parent = client.post("/api/todos", json={"project_id": project["id"], "text": "Parent"}).json()
    busy = client.post("/api/todos", json={"project_id": project["id"], "text": "Busy", "parent_id": parent["id"]}).json()
    idle = client.post("/api/todos", json={"project_id": project["id"], "text": "Idle", "parent_id": parent["id"]}).json()
    client.patch(f"/api/todos/{busy['id']}", json={"working": True})

    client.patch(f"/api/todos/{parent['id']}", json={"done": True})
    todos = {t["id"]: t for t in client.get("/api/todos").json()}
    # Every open sub is ticked off, and the one being worked on no longer is
    assert todos[busy["id"]]["done"] is True and todos[busy["id"]]["working_since"] is None
    assert todos[busy["id"]]["completed_at"] is not None and todos[busy["id"]]["cancelled_at"] is None
    assert todos[idle["id"]]["done"] is True and todos[idle["id"]]["completed_at"] is not None

    # Unticking the parent leaves its subs as they are
    client.patch(f"/api/todos/{parent['id']}", json={"done": False})
    assert next(t for t in client.get("/api/todos").json() if t["id"] == idle["id"])["done"] is True

    # Cancelling the parent cancels its open subs
    other = client.post("/api/todos", json={"project_id": project["id"], "text": "Other"}).json()
    sub = client.post("/api/todos", json={"project_id": project["id"], "text": "Sub", "parent_id": other["id"]}).json()
    client.patch(f"/api/todos/{sub['id']}", json={"working": True})
    client.patch(f"/api/todos/{other['id']}", json={"cancelled": True})
    sub = next(t for t in client.get("/api/todos").json() if t["id"] == sub["id"])
    assert sub["done"] is True and sub["cancelled_at"] is not None and sub["completed_at"] is None and sub["working_since"] is None


def test_a_todo_can_be_cancelled_and_taken_back(client):
    project = make_project(client)
    todo = client.post("/api/todos", json={"project_id": project["id"], "text": "Hero"}).json()
    client.patch(f"/api/todos/{todo['id']}", json={"working": True})

    cancelled = client.patch(f"/api/todos/{todo['id']}", json={"cancelled": True}).json()
    # Closed like a done one, but never completed: it isn't work that happened
    assert cancelled["done"] is True and cancelled["cancelled_at"] is not None
    assert cancelled["completed_at"] is None and cancelled["working_since"] is None
    # Cancelling again keeps the first moment
    assert client.patch(f"/api/todos/{todo['id']}", json={"cancelled": True}).json()["cancelled_at"] == cancelled["cancelled_at"]

    back = client.patch(f"/api/todos/{todo['id']}", json={"cancelled": False}).json()
    assert back["done"] is False and back["cancelled_at"] is None and back["completed_at"] is None

    # Unticking a cancelled to-do reopens it too
    client.patch(f"/api/todos/{todo['id']}", json={"cancelled": True})
    reopened = client.patch(f"/api/todos/{todo['id']}", json={"done": False}).json()
    assert reopened["done"] is False and reopened["cancelled_at"] is None


def test_cancelling_a_task_stops_its_timer(client):
    task = make_task(client)
    run = client.post("/api/timer/start", json={"todo_id": task["id"]}).json()
    client.patch(f"/api/sessions/{run['id']}", json={"start": iso(now() - timedelta(minutes=10))})
    cancelled = client.patch(f"/api/todos/{task['id']}", json={"cancelled": True}).json()
    assert cancelled["cancelled_at"] is not None and cancelled["completed_at"] is None
    assert client.get("/api/timer").json() is None
    assert len(client.get("/api/sessions").json()) == 1  # the time spent stays logged


def test_a_todo_can_be_moved_under_another_and_back_out(client):
    project = make_project(client)
    a = client.post("/api/todos", json={"project_id": project["id"], "text": "A"}).json()
    b = client.post("/api/todos", json={"project_id": project["id"], "text": "B"}).json()
    moved = client.patch(f"/api/todos/{b['id']}", json={"parent_id": a["id"]})
    assert moved.status_code == 200 and moved.json()["parent_id"] == a["id"]
    assert moved.json()["sort_order"] > a["sort_order"]
    # Sub-to-dos go one level deep: a parent can't become a sub, nor a sub a parent
    c = client.post("/api/todos", json={"project_id": project["id"], "text": "C"}).json()
    assert client.patch(f"/api/todos/{a['id']}", json={"parent_id": c["id"]}).status_code == 422
    assert client.patch(f"/api/todos/{c['id']}", json={"parent_id": b['id']}).status_code == 422
    assert client.patch(f"/api/todos/{a['id']}", json={"parent_id": a["id"]}).status_code == 422
    # Under a to-do of another project, or of no project, isn't allowed either
    other = make_project(client, name="Other")
    elsewhere = client.post("/api/todos", json={"project_id": other["id"], "text": "X"}).json()
    assert client.patch(f"/api/todos/{c['id']}", json={"parent_id": elsewhere["id"]}).status_code == 422
    # Null puts it back at the top level; other edits leave its place alone
    assert client.patch(f"/api/todos/{b['id']}", json={"text": "B2"}).json()["parent_id"] == a["id"]
    assert client.patch(f"/api/todos/{b['id']}", json={"parent_id": None}).json()["parent_id"] is None


def test_a_task_moved_under_another_task_brings_its_time_along(client):
    parent = make_task(client)
    child = make_task(client)
    t1 = now() - timedelta(hours=2)
    client.post("/api/sessions", json={"todo_id": child["id"], "start": iso(t1), "end": iso(t1 + timedelta(minutes=30))})
    client.post("/api/open-items", json={"todo_id": child["id"]})
    assert client.patch(f"/api/todos/{child['id']}", json={"parent_id": parent["id"]}).status_code == 200
    assert {s["todo_id"] for s in client.get("/api/sessions").json()} == {parent["id"]}
    assert {o["todo_id"] for o in client.get("/api/open-items").json()} == {parent["id"]}
    totals = {x["id"]: x["total_seconds"] for x in client.get("/api/todos").json()}
    assert totals[parent["id"]] == 30 * 60


# ── Open items ──────────────────────────────────────────────────────────────

def test_open_items_run_alongside_the_timer_and_close_into_sessions(client):
    project = make_project(client)
    task = make_task(client)
    started = now() - timedelta(days=1, hours=2)
    long_one = client.post("/api/open-items", json={"project_id": project["id"], "start": iso(started), "note": "Render"}).json()
    other = client.post("/api/open-items", json={"todo_id": task["id"]}).json()
    run = client.post("/api/timer/start", json={"project_id": project["id"]}).json()
    assert run["end"] is None
    assert len(client.get("/api/open-items").json()) == 2

    session = client.post(f"/api/open-items/{long_one['id']}/close", json={}).json()
    assert session["project_id"] == project["id"] and session["note"] == "Render" and session["end"] is not None
    assert [i["id"] for i in client.get("/api/open-items").json()] == [other["id"]]
    # The timer is untouched
    assert client.get("/api/timer").json()["id"] == run["id"]

    # Closing at a set moment, and throwing one away
    third = client.post("/api/open-items", json={"todo_id": task["id"], "start": iso(now() - timedelta(hours=3))}).json()
    closed = client.post(f"/api/open-items/{third['id']}/close", json={"end": iso(now() - timedelta(hours=1))}).json()
    assert closed["todo_id"] == task["id"]
    assert client.delete(f"/api/open-items/{other['id']}").status_code == 204
    assert client.get("/api/open-items").json() == []


def test_a_chore_can_be_left_open_and_closes_into_a_chore_session(client):
    project = make_project(client)
    started = iso(now() - timedelta(hours=2))
    item = client.post("/api/open-items", json={"label": "  Laundry ", "start": started}).json()
    assert item["label"] == "Laundry" and item["project_id"] is None and item["todo_id"] is None
    assert [i["label"] for i in client.get("/api/open-items").json()] == ["Laundry"]

    # It can move onto a project, and back to a chore
    moved = client.patch(f"/api/open-items/{item['id']}", json={"project_id": project["id"], "label": ""}).json()
    assert moved["project_id"] == project["id"] and moved["label"] == ""
    back = client.patch(f"/api/open-items/{item['id']}", json={"project_id": None, "label": "Dishes"}).json()
    assert back["project_id"] is None and back["label"] == "Dishes"

    session = client.post(f"/api/open-items/{item['id']}/close", json={}).json()
    assert session["label"] == "Dishes" and session["project_id"] is None and session["end"] is not None
    assert client.get("/api/open-items").json() == []

    # A label does not stand in for a project: a project keeps no label
    on_project = client.post("/api/open-items", json={"project_id": project["id"], "label": "Ignored"}).json()
    assert on_project["label"] == ""


def test_open_item_validation(client):
    project = make_project(client)
    assert client.post("/api/open-items", json={}).status_code == 422
    future = iso(now() + timedelta(hours=1))
    assert client.post("/api/open-items", json={"project_id": project["id"], "start": future}).status_code == 422
    item = client.post("/api/open-items", json={"project_id": project["id"], "start": iso(now() - timedelta(hours=1))}).json()
    # Can't close before it started
    res = client.post(f"/api/open-items/{item['id']}/close", json={"end": iso(now() - timedelta(hours=2))})
    assert res.status_code == 422
    edited = client.patch(f"/api/open-items/{item['id']}", json={"note": "Long render"}).json()
    assert edited["note"] == "Long render"
    # Deleting the project takes its open items with it
    client.delete(f"/api/projects/{project['id']}")
    assert client.get("/api/open-items").json() == []


def test_a_project_todo_can_be_timed(client):
    project = make_project(client)
    a = client.post("/api/todos", json={"project_id": project["id"], "text": "Hero"}).json()
    b = client.post("/api/todos", json={"project_id": project["id"], "text": "Footer"}).json()

    run = client.post("/api/timer/start", json={"project_id": project["id"], "todo_id": a["id"]}).json()
    assert run["project_id"] == project["id"] and run["todo_id"] == a["id"]
    # Starting the same to-do again keeps the session; another to-do of the project closes it and opens one
    assert client.post("/api/timer/start", json={"project_id": project["id"], "todo_id": a["id"]}).json()["id"] == run["id"]
    client.patch(f"/api/sessions/{run['id']}", json={"start": iso(now() - timedelta(minutes=10))})
    switched = client.post("/api/timer/start", json={"project_id": project["id"], "todo_id": b["id"]}).json()
    assert switched["id"] != run["id"] and switched["todo_id"] == b["id"]
    sessions = {s["id"]: s for s in client.get("/api/sessions").json()}
    assert sessions[run["id"]]["end"] is not None and sessions[run["id"]]["todo_id"] == a["id"]
    # Time on a project's to-do is the project's
    client.post("/api/timer/stop")
    assert client.get("/api/projects").json()[0]["total_seconds"] >= 10 * 60


# ── Project last-edited stamp ────────────────────────────────────────────────

def test_project_updated_at_follows_edits_and_todos_but_not_skips(client):
    project = make_project(client)
    assert project["updated_at"]
    first = project["updated_at"]

    client.post(f"/api/projects/{project['id']}/skip")
    assert client.get("/api/projects").json()[0]["updated_at"] == first  # skipping in the Feed is not an edit

    client.post("/api/todos", json={"project_id": project["id"], "text": "Write tests"})
    after_todo = client.get("/api/projects").json()[0]["updated_at"]
    assert after_todo > first

    client.patch(f"/api/projects/{project['id']}", json={"notes": "hello"})
    assert client.get("/api/projects").json()[0]["updated_at"] > after_todo


# ── A task turned into a project ─────────────────────────────────────────────

def test_a_task_becomes_a_project_with_its_subtasks_and_time(client):
    task = make_task(client, "Plan the trip")
    sub = client.post("/api/todos", json={"text": "Book flights", "parent_id": task["id"]}).json()
    t1 = now() - timedelta(hours=3)
    client.post("/api/sessions", json={"todo_id": task["id"], "start": iso(t1), "end": iso(t1 + timedelta(minutes=30))})

    res = client.post(f"/api/todos/{task['id']}/to-project")
    assert res.status_code == 201, res.text
    project = res.json()
    assert project["name"] == "Plan the trip"
    assert project["total_seconds"] == 30 * 60  # the task's time came along

    todos = client.get("/api/todos").json()
    assert [t["id"] for t in todos] == [sub["id"]]  # the task is gone; its sub-task is now a to-do of the project
    assert todos[0]["project_id"] == project["id"] and todos[0]["parent_id"] is None
    sessions = client.get("/api/sessions").json()
    assert [(s["project_id"], s["todo_id"]) for s in sessions] == [(project["id"], None)]


def test_only_a_top_level_task_can_become_a_project(client):
    project = make_project(client)
    todo = client.post("/api/todos", json={"project_id": project["id"], "text": "A to-do"}).json()
    assert client.post(f"/api/todos/{todo['id']}/to-project").status_code == 422
    task = make_task(client)
    sub = client.post("/api/todos", json={"text": "A step", "parent_id": task["id"]}).json()
    assert client.post(f"/api/todos/{sub['id']}/to-project").status_code == 422
    assert client.post("/api/todos/nope/to-project").status_code == 404


# ── What a pomodoro was for ──────────────────────────────────────────────────

def test_a_pomodoro_can_say_what_it_was_for(client):
    project = make_project(client, "Website")
    task = make_task(client, "Renew passport")
    plain = make_pomodoro(client)
    assert plain["project_id"] is None and plain["todo_id"] is None and plain["label"] == ""

    on_project = make_pomodoro(client, ended_ago=timedelta(hours=2), project_id=project["id"])
    assert on_project["project_id"] == project["id"] and on_project["label"] == "Website"  # named from the project

    on_task = make_pomodoro(client, ended_ago=timedelta(hours=3), todo_id=task["id"])
    assert on_task["todo_id"] == task["id"] and on_task["project_id"] is None and on_task["label"] == "Renew passport"

    chore = make_pomodoro(client, ended_ago=timedelta(hours=4), label="  Tidy the desk  ")
    assert chore["label"] == "Tidy the desk" and chore["project_id"] is None


def test_a_pomodoro_keeps_its_label_when_what_it_was_for_is_deleted(client):
    project = make_project(client, "Website")
    made = make_pomodoro(client, project_id=project["id"])
    client.delete(f"/api/projects/{project['id']}")
    left = client.get("/api/pomodoros").json()[0]
    assert left["id"] == made["id"] and left["label"] == "Website"
