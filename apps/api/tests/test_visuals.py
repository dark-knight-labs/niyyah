from datetime import datetime, time, timedelta, timezone

import pytest
from sqlalchemy import select

from app.models.planner import Task
from app.models.user import User
from tests.conftest import TestSession
from tests.items_support import V
from tests.sample_snapshot import BLOCKER_ID


@pytest.mark.asyncio
async def test_visuals_keeps_all_recent_wins_even_after_archive(db_client):
    client, today = db_client
    before = (await client.get(f"{V}/visuals")).json()
    async with TestSession() as db:
        owner = await db.scalar(select(User.id))
        for i in range(15):
            db.add(Task(user_id=owner, text=f"win {i}", stream="proof", done=True, done_on=today,
                        est_minutes=20, archived_at=datetime.now(timezone.utc)))
        # Dhaka midnight belongs to the new local day even though UTC still names yesterday.
        stamp = datetime.combine(today - timedelta(days=1), time(21), timezone.utc)
        db.add(Task(user_id=owner, text="timestamp only", stream="proof", done=True, completed_at=stamp))
        db.add(Task(user_id=owner, text="too old", stream="proof", done=True, done_on=today - timedelta(days=14)))
        await db.commit()
    result = await client.get(f"{V}/visuals")
    assert result.status_code == 200
    data = result.json()
    assert [w for w in data["wins"] if w["stream"] == "proof"] == [
        {"stream": "proof", "day": today.isoformat(), "tasks": 16, "minutes": 330}]
    assert data["items"] == before["items"]
    assert any(b["title"] == "Waiting on legal" for b in data["blockers"])


@pytest.mark.asyncio
async def test_objective_only_can_be_pulled_or_archived_with_its_current_week(db_client):
    client, today = db_client
    week = (await client.get(f"{V}/visuals")).json()["week"]
    async with TestSession() as db:
        owner = await db.scalar(select(User.id))
        row = Task(user_id=owner, text="Write brief", objective_text="Write brief", objective_done=False,
                   stream="proof", focus_week=week)
        db.add(row)
        await db.commit()
        item_id = row.id
    path = f"{V}/items/{item_id}"
    assert (await client.patch(path, json={"day": today.isoformat()})).status_code == 404
    assert (await client.patch(path, json={"objective_week": "2020-W01", "day": today.isoformat()})).status_code == 404
    pulled = await client.patch(path, json={"objective_week": week, "day": today.isoformat()})
    assert pulled.status_code == 200 and pulled.json()["scheduled_on"] == today.isoformat()
    assert (await client.patch(path, json={"objective_week": week, "day": today.isoformat()})).status_code == 404
    state = (await client.get(f"{V}/visuals")).json()
    holder = next(o for o in state["objectives"] if o["stream"] == "proof")
    assert holder["id"] != item_id
    archived = await client.patch(f"{V}/items/{holder['id']}", json={"objective_week": week, "archived": True})
    assert archived.status_code == 200 and archived.json()["archived_at"]
    state = (await client.get(f"{V}/visuals")).json()
    assert all(o["stream"] != "proof" for o in state["objectives"])
    assert all(i["id"] != holder["id"] for i in state["items"])


@pytest.mark.asyncio
async def test_clearing_a_notebook_blocker_releases_its_linked_task(db_client):
    client, _ = db_client
    data = (await client.get(f"{V}/visuals")).json()
    task = next(t for t in data["items"] if BLOCKER_ID in t["blocked_by"])
    notebooks = (await client.get(f"{V}/notebooks")).json()
    studio = next(s for s in notebooks["streams"] if s["stream"] == "studio")
    entry = next(n for n in studio["entries"] if n["id"] == BLOCKER_ID)
    result = await client.put(f"{V}/notebook/blocker", json={"stream": "studio", "line": entry["line"], "open": False})
    assert result.status_code == 200
    data = (await client.get(f"{V}/visuals")).json()
    assert all(b["title"] != "Waiting on legal" for b in data["blockers"])
    assert next(t for t in data["items"] if t["id"] == task["id"])["blocked_by"] == []
