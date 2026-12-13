"""B-180: two-way atomic conversion between notebook blockers and pipeline tasks."""
from datetime import datetime

import pytest
import pytest_asyncio
from sqlalchemy import select

from app.api.v1 import vault
from app.models.planner import NotebookEntry, Quarter, QuarterStream, Task
from app.models.user import User
from tests.conftest import TestSession

V = "/api/v1/vault"
DEC = datetime(2026, 12, 13, 9, 0)


def _stream(uid, quarter, slug, name, position):
    return QuarterStream(
        user_id=uid, quarter=quarter, slug=slug, name=name, color="violet", icon="server", slot="",
        weekly=True, has_pipeline=True, in_note=True, goal="Ship DNS",
        goal_checklist=[{"id": "g1000000", "text": "Ship DNS", "done": False}],
        status="committed", checkpoints=[], position=position,
    )


@pytest_asyncio.fixture
async def acct(auth_client, monkeypatch):
    monkeypatch.setattr(vault, "_local_now", lambda: DEC)
    async with TestSession() as db:
        uid = (await db.execute(select(User.id))).scalar_one()
        db.add(Quarter(user_id=uid, label="2026-Q4", objective="Obj", objective_ar=""))
        db.add(_stream(uid, "2026-Q4", "studio", "Studio", 0))
        await db.commit()
        return auth_client, uid


async def _studio_pipe(client):
    return next(s for s in (await client.get(f"{V}/pipelines")).json()["streams"] if s["stream"] == "studio")


async def _studio_notes(client):
    return next(s for s in (await client.get(f"{V}/notebooks")).json()["streams"] if s["stream"] == "studio")["entries"]


@pytest.mark.asyncio
async def test_blocker_to_task_creates_task_cleans_blocked_by_and_deletes_blocker(acct):
    client, _ = acct
    assert (await client.post(f"{V}/notebook/studio/entries", json={
        "kind": "blocker", "title": "Waiting on legal", "body": "Need NDA countersigned",
    })).status_code == 200
    blocker = (await _studio_notes(client))[0]
    assert blocker["kind"] == "blocker" and blocker["open"] is True and blocker["id"]

    # Create a task blocked by this blocker
    assert (await client.post(f"{V}/pipeline/studio/items", json={"texts": ["Sign contract"], "lane": "now"})).status_code == 200
    dependent = (await _studio_pipe(client))["items"][0]
    assert (await client.put(f"{V}/pipeline/blocked-by", json={
        "stream": "studio", "line": dependent["line"], "hash": dependent["hash"], "ids": [blocker["id"]],
    })).status_code == 200
    assert (await _studio_pipe(client))["items"][0]["blocked_by"] == [blocker["id"]]

    # Convert blocker -> task (default lane = next)
    r = await client.post(f"{V}/notebook/to-task", json={"stream": "studio", "line": blocker["line"], "hash": blocker["hash"]})
    assert r.status_code == 200, r.text
    item_id = r.json()["item_id"]

    # Blocker removed
    assert await _studio_notes(client) == []

    # Task created in next with title, description, this month label; dependent's blocked_by cleaned
    items = (await _studio_pipe(client))["items"]
    made = next(i for i in items if i["line"] == item_id)
    assert made["text"] == "Waiting on legal"
    assert made["description"] == "Need NDA countersigned"
    assert made["lane"] == "next"
    assert made["label_month"] == "2026-12"
    dep_after = next(i for i in items if i["line"] == dependent["line"])
    assert dep_after["blocked_by"] == []


@pytest.mark.asyncio
async def test_blocker_to_task_supports_now_and_backlog_and_rejects_non_blocker(acct):
    client, _ = acct
    for title in ("Urgent gate", "Later gate"):
        assert (await client.post(f"{V}/notebook/studio/entries", json={"kind": "blocker", "title": title, "body": ""})).status_code == 200
    assert (await client.post(f"{V}/notebook/studio/entries", json={"kind": "idea", "title": "Just an idea", "body": ""})).status_code == 200
    entries = await _studio_notes(client)
    urgent = next(e for e in entries if e["title"] == "Urgent gate")
    later = next(e for e in entries if e["title"] == "Later gate")
    idea = next(e for e in entries if e["title"] == "Just an idea")

    r_now = await client.post(f"{V}/notebook/to-task", json={"stream": "studio", "line": urgent["line"], "lane": "now"})
    assert r_now.status_code == 200
    r_back = await client.post(f"{V}/notebook/to-task", json={"stream": "studio", "line": later["line"], "lane": "backlog"})
    assert r_back.status_code == 200

    items = (await _studio_pipe(client))["items"]
    assert next(i for i in items if i["line"] == r_now.json()["item_id"])["lane"] == "now"
    assert next(i for i in items if i["line"] == r_back.json()["item_id"])["lane"] == "backlog"

    # Idea cannot be converted with blocker endpoint
    assert (await client.post(f"{V}/notebook/to-task", json={"stream": "studio", "line": idea["line"]})).status_code == 422
    assert (await client.post(f"{V}/notebook/to-task", json={"stream": "studio", "line": 99999})).status_code == 422
    assert len(await _studio_notes(client)) == 1


@pytest.mark.asyncio
async def test_task_to_blocker_creates_open_blocker_deletes_task_and_clears_domino(acct):
    client, uid = acct
    assert (await client.post(f"{V}/pipeline/studio/items", json={
        "texts": ["Wait for DNS registrar"], "lane": "now", "descriptions": ["Ticket #42 opened"],
    })).status_code == 200
    task = (await _studio_pipe(client))["items"][0]
    assert (await client.put(f"{V}/pipeline/focus", json={"stream": "studio", "line": task["line"], "hash": task["hash"]})).status_code == 200

    r = await client.post(f"{V}/pipeline/to-blocker", json={"stream": "studio", "line": task["line"], "hash": task["hash"]})
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["entry_id"] and body["blocker_id"]

    # Task removed, weekly objective cleared
    assert (await _studio_pipe(client))["items"] == []
    obj = next(o for o in (await client.get(f"{V}/objectives")).json()["items"] if o["stream"] == "studio")
    assert obj["text"] == ""

    # Blocker created open with title + body
    notes = await _studio_notes(client)
    assert len(notes) == 1
    assert notes[0]["line"] == body["entry_id"]
    assert notes[0]["id"] == body["blocker_id"]
    assert notes[0]["kind"] == "blocker"
    assert notes[0]["open"] is True
    assert notes[0]["title"] == "Wait for DNS registrar"
    assert notes[0]["body"] == "Ticket #42 opened"

    # Missing task returns 422
    assert (await client.post(f"{V}/pipeline/to-blocker", json={"stream": "studio", "line": 99999})).status_code == 422

    # Round-trip back to task preserves title & body
    r2 = await client.post(f"{V}/notebook/to-task", json={"stream": "studio", "line": notes[0]["line"], "lane": "next"})
    assert r2.status_code == 200
    assert await _studio_notes(client) == []
    back = (await _studio_pipe(client))["items"][0]
    assert (back["text"], back["description"], back["lane"]) == ("Wait for DNS registrar", "Ticket #42 opened", "next")

    # Long (>200 char) task title is preserved in body without 422
    long_title = "X" * 250
    async with TestSession() as db:
        t = Task(user_id=uid, stream="studio", text=long_title, description="Extra detail", lane="next", lane_position=9,
                 done=False, status="open", products=[], blocked_by=[])
        db.add(t)
        await db.commit()
        long_id = t.id
    r3 = await client.post(f"{V}/pipeline/to-blocker", json={"stream": "studio", "line": long_id})
    assert r3.status_code == 200, r3.text
    async with TestSession() as db:
        entry = (await db.execute(select(NotebookEntry).where(NotebookEntry.id == r3.json()["entry_id"]))).scalar_one()
        assert len(entry.title) == 200
        assert long_title in entry.body and "Extra detail" in entry.body
