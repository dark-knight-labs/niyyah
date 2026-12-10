"""B-165 iteration 2: weekly bucket (no stream needed), true archive, batch sweep, reorder, estimate, rollover count and the
consolidated progress summary. Every route is scoped to the signed-in user."""
from datetime import date, timedelta

import pytest
from httpx import ASGITransport, AsyncClient
from sqlalchemy import select, update

from app.main import app
from app.models.planner import Task
from app.models.vault import VaultDay
from app.services.planner_items import escape_like, week_bounds
from app.services.progress_summary import DayScore, rhythm_series
from app.services.rules import week_for
from tests.conftest import TestSession
from tests.items_support import V, items, tasks


async def _post(client, **body):
    res = await client.post(f"{V}/items", json=body)
    assert res.status_code == 201, res.text
    return res.json()


async def _patch(client, item_id, **body):
    res = await client.patch(f"{V}/items/{item_id}", json=body)
    assert res.status_code == 200, res.text
    return res.json()


async def _row(task_id: int) -> Task:
    async with TestSession() as db:
        return (await db.execute(select(Task).where(Task.id == task_id))).scalar_one()


async def _week(client, today: date) -> str:
    """This week's label as the API sees it (the sample account's week start)."""
    body = (await client.get(f"{V}/weekly-log")).json()
    return body["week"]


async def _week_read(client, today: date, week: str) -> dict:
    res = await client.get(f"{V}/items", params={"from": today.isoformat(), "to": today.isoformat(), "week": week})
    assert res.status_code == 200, res.text
    return res.json()


async def _other_client():
    c = AsyncClient(transport=ASGITransport(app=app), base_url="http://test")
    await c.post("/api/v1/auth/register", json={"email": "other@niyyah.app", "password": "otherpass123"})
    token = (await c.post("/api/v1/auth/login", json={"email": "other@niyyah.app", "password": "otherpass123"})).json()["access_token"]
    c.headers["Authorization"] = f"Bearer {token}"
    return c


# --- Weekly bucket ---------------------------------------------------------------------------------------------

@pytest.mark.asyncio
async def test_weekly_item_without_a_stream_shows_in_the_week_and_not_on_a_day(db_client):
    client, today = db_client
    week = await _week(client, today)
    item = await _post(client, text="Call the plumber", target_week=week, est_minutes=45)
    assert (item["target_week"], item["stream"], item["scheduled_on"], item["day"], item["est_minutes"]) == (week, None, None, None, 45)
    assert item["rollover_count"] == 0 and item["archived_at"] is None
    body = await _week_read(client, today, week)
    assert [i["title"] for i in body["week_items"] if i["id"] == item["id"]] == ["Call the plumber"]
    assert not tasks(body, "Call the plumber")  # no day: not on today's list
    scheduled = await _post(client, day=today.isoformat(), text="On a day this week")
    assert scheduled["id"] in {i["id"] for i in (await _week_read(client, today, week))["week_items"]}
    assert (await client.get(f"{V}/items", params={"from": today.isoformat(), "to": today.isoformat()})).json()["week_items"] == []


@pytest.mark.asyncio
async def test_weekly_item_validation(db_client):
    client, today = db_client
    week = await _week(client, today)
    for bad in ({"target_week": "2026-50"}, {"target_week": "2026-W60"}, {"target_week": week, "day": today.isoformat()},
                {"target_week": week, "lane": "now", "stream": "studio"}, {"target_week": week, "est_minutes": 0},
                {"target_week": week, "est_minutes": 1441}, {"target_week": week, "start_min": 60, "end_min": 90}):
        res = await client.post(f"{V}/items", json={"text": "x", **bad})
        assert res.status_code == 422, (bad, res.text)
    assert (await client.get(f"{V}/items", params={"from": today.isoformat(), "to": today.isoformat(), "week": "W50"})).status_code == 422
    with pytest.raises(ValueError):
        week_bounds("2026-W00", 6)


@pytest.mark.asyncio
async def test_week_bounds_follow_the_week_start():
    first, last, label = week_bounds("2026-W50", 6)  # Sunday weeks
    assert (first, last, label) == week_for(date(2026, 12, 8), 6) and first.weekday() == 6 and (last - first).days == 6
    first_mon, _, _ = week_bounds("2026-W50", 0)
    assert first_mon.weekday() == 0


@pytest.mark.asyncio
async def test_move_to_week_and_back_to_a_day(db_client):
    client, today = db_client
    week = await _week(client, today)
    item = await _post(client, day=today.isoformat(), text="Plan trip", start_min=600, end_min=660)
    moved = await _patch(client, item["id"], target_week=week)
    assert (moved["target_week"], moved["scheduled_on"], moved["start_min"]) == (week, None, None)
    assert not tasks(await items(client, today), "Plan trip")
    back = await _patch(client, item["id"], day=today.isoformat(), start_min=600, end_min=660)
    assert (back["target_week"], back["scheduled_on"], back["start_min"]) == (None, today.isoformat(), 600)
    cleared = await _patch(client, item["id"], target_week=week)
    cleared = await _patch(client, item["id"], target_week=None)
    assert cleared["target_week"] is None


# --- Estimate, completed_at, rollover, reorder -----------------------------------------------------------------

@pytest.mark.asyncio
async def test_estimate_completed_at_and_rollover_count(db_client):
    client, today = db_client
    item = await _post(client, day=today.isoformat(), text="Write tests", est_minutes=90)
    assert item["est_minutes"] == 90
    assert (await _patch(client, item["id"], est_minutes=None))["est_minutes"] is None
    assert (await client.patch(f"{V}/items/{item['id']}", json={"est_minutes": 2000})).status_code == 422
    done = await _patch(client, item["id"], status="done")
    assert done["completed_at"] is not None
    assert (await _patch(client, item["id"], status="open"))["completed_at"] is None
    # an open item from an earlier day carried to today counts one rollover; moving within the future does not
    async with TestSession() as db:
        await db.execute(update(Task).where(Task.id == item["id"]).values(scheduled_on=today - timedelta(days=3)))
        await db.commit()
    assert (await _patch(client, item["id"], day=today.isoformat()))["rollover_count"] == 1
    assert (await _patch(client, item["id"], day=(today + timedelta(days=2)).isoformat()))["rollover_count"] == 1


@pytest.mark.asyncio
async def test_reorder_persists_day_position_and_is_scoped(db_client):
    client, today = db_client
    a = await _post(client, day=today.isoformat(), text="A")
    b = await _post(client, day=today.isoformat(), text="B")
    c = await _post(client, day=today.isoformat(), text="C")
    res = await client.put(f"{V}/items/reorder", json={"ids": [c["id"], a["id"], b["id"]]})
    assert res.status_code == 200, res.text
    assert [(i["id"], i["day_position"]) for i in res.json()["items"]] == [(c["id"], 0), (a["id"], 1), (b["id"], 2)]
    assert (await _row(a["id"])).day_position == 1
    assert (await client.put(f"{V}/items/reorder", json={"ids": [a["id"], a["id"]]})).status_code == 422
    other = await _other_client()
    try:
        theirs = (await other.post(f"{V}/items", json={"day": today.isoformat(), "text": "Theirs"})).json()
        res = await client.put(f"{V}/items/reorder", json={"ids": [a["id"], theirs["id"]]})
        assert res.status_code == 404
        assert (await _row(a["id"])).day_position == 1  # nothing changed
        assert (await other.put(f"{V}/items/reorder", json={"ids": [a["id"]]})).status_code == 404
    finally:
        await other.aclose()


# --- Archive ---------------------------------------------------------------------------------------------------

@pytest.mark.asyncio
async def test_archive_hides_from_active_views_and_restore_brings_it_back(db_client):
    client, today = db_client
    item = await _post(client, day=today.isoformat(), text="Old idea")
    archived = await _patch(client, item["id"], archived=True)
    assert archived["archived_at"] is not None
    assert not tasks(await items(client, today), "Old idea")
    assert not [t for t in (await client.get(f"{V}/day/{today.isoformat()}/tasks")).json() if t["text"] == "Old idea"]
    week = await _week(client, today)
    assert item["id"] not in {i["id"] for i in (await _week_read(client, today, week))["week_items"]}
    page = (await client.get(f"{V}/archive")).json()
    assert page["total"] == 1 and page["items"][0]["title"] == "Old idea" and (page["limit"], page["offset"]) == (50, 0)
    restored = await _patch(client, item["id"], archived=False)
    assert restored["archived_at"] is None and tasks(await items(client, today), "Old idea")
    assert (await client.get(f"{V}/archive")).json()["total"] == 0


@pytest.mark.asyncio
async def test_archived_overdue_and_pipeline_items_leave_their_views(db_client):
    client, today = db_client
    old = await _post(client, day=today.isoformat(), text="Stale chore")
    async with TestSession() as db:
        await db.execute(update(Task).where(Task.id == old["id"]).values(scheduled_on=today - timedelta(days=2)))
        await db.commit()
    read = lambda: client.get(f"{V}/items", params={"from": today.isoformat(), "to": today.isoformat(), "overdue_before": today.isoformat()})  # noqa: E731
    assert tasks((await read()).json(), "Stale chore")
    await _patch(client, old["id"], archived=True)
    assert not tasks((await read()).json(), "Stale chore")
    pipelines = (await client.get(f"{V}/pipelines")).json()
    stream, lane_item = next((s["stream"], i) for s in pipelines["streams"] for i in s["items"] if i["lane"] in ("next", "backlog"))
    await _patch(client, lane_item["line"], archived=True)
    after = (await client.get(f"{V}/pipelines")).json()
    assert lane_item["line"] not in {i["line"] for s in after["streams"] for i in s["items"]}
    assert lane_item["line"] not in {i["id"] for i in (await client.get(f"{V}/items/undated")).json()["items"]}


@pytest.mark.asyncio
async def test_archive_search_escapes_like_and_filters_stream(db_client):
    client, today = db_client
    for text, stream in (("100% done", None), ("1000 things", None), ("snake_case rename", "studio"), ("snakeXcase", None), ("back\\slash", None)):
        item = await _post(client, day=today.isoformat(), text=text, **({"stream": stream} if stream else {}))
        await _patch(client, item["id"], archived=True)
    q = lambda **p: client.get(f"{V}/archive", params=p)  # noqa: E731
    assert [i["title"] for i in (await q(q="100%")).json()["items"]] == ["100% done"]
    assert [i["title"] for i in (await q(q="snake_case")).json()["items"]] == ["snake_case rename"]
    assert [i["title"] for i in (await q(q="\\")).json()["items"]] == ["back\\slash"]
    assert [i["title"] for i in (await q(q="SNAKE")).json()["items"]] == ["snakeXcase", "snake_case rename"]  # newest archive first
    assert [i["title"] for i in (await q(stream="studio")).json()["items"]] == ["snake_case rename"]
    page = (await q(limit=2, offset=1)).json()
    assert page["total"] == 5 and len(page["items"]) == 2
    assert (await q(limit=0)).status_code == 422 and (await q(limit=201)).status_code == 422
    assert escape_like("a%b_c\\") == "a\\%b\\_c\\\\"


@pytest.mark.asyncio
async def test_archive_is_scoped_to_the_user(db_client):
    client, today = db_client
    mine = await _post(client, day=today.isoformat(), text="Mine")
    await _patch(client, mine["id"], archived=True)
    other = await _other_client()
    try:
        assert (await other.get(f"{V}/archive")).json() == {"items": [], "total": 0, "limit": 50, "offset": 0}
        assert (await other.patch(f"{V}/items/{mine['id']}", json={"archived": False})).status_code == 404
    finally:
        await other.aclose()
    assert (await _row(mine["id"])).archived_at is not None


# --- Batch -----------------------------------------------------------------------------------------------------

@pytest.mark.asyncio
async def test_batch_sweep_archive_done_then_triage_open(db_client):
    client, today = db_client
    week = await _week(client, today)
    done = [await _post(client, day=today.isoformat(), text=f"Won {n}", status="done") for n in range(3)]
    open_ = [await _post(client, day=today.isoformat(), text=f"Open {n}") for n in range(3)]
    res = await client.post(f"{V}/items/batch", json={"action": "archive", "ids": [d["id"] for d in done]})
    assert res.status_code == 200, res.text
    assert res.json()["action"] == "archive" and all(i["archived_at"] for i in res.json()["items"])
    tomorrow = (today + timedelta(days=1)).isoformat()
    assert (await client.post(f"{V}/items/batch", json={"action": "move_today", "ids": [open_[0]["id"]], "day": tomorrow})).json()["items"][0]["scheduled_on"] == tomorrow
    moved = (await client.post(f"{V}/items/batch", json={"action": "move_week", "ids": [open_[1]["id"]]})).json()["items"][0]
    assert (moved["target_week"], moved["scheduled_on"]) == (week, None)
    assert (await client.post(f"{V}/items/batch", json={"action": "archive", "ids": [open_[2]["id"]]})).status_code == 200
    left = [t for t in tasks(await items(client, today)) if t["title"].startswith(("Won", "Open"))]
    assert left == []  # clean slate
    assert (await client.get(f"{V}/archive")).json()["total"] == 4
    restored = (await client.post(f"{V}/items/batch", json={"action": "restore", "ids": [done[0]["id"]], "day": today.isoformat()})).json()
    assert restored["items"][0]["archived_at"] is None and restored["items"][0]["status"] == "done"


@pytest.mark.asyncio
async def test_batch_done_skip_and_atomicity(db_client):
    client, today = db_client
    a = await _post(client, day=today.isoformat(), text="Batch A")
    b = await _post(client, day=today.isoformat(), text="Batch B")
    body = (await client.post(f"{V}/items/batch", json={"action": "done", "ids": [a["id"], b["id"]]})).json()
    assert [i["status"] for i in body["items"]] == ["done", "done"] and all(i["completed_at"] for i in body["items"])
    c = await _post(client, day=today.isoformat(), text="Batch C")
    assert (await client.post(f"{V}/items/batch", json={"action": "skip", "ids": [c["id"]]})).json()["items"][0]["status"] == "skipped"
    # one id that is not the user's: nothing changes
    d = await _post(client, day=today.isoformat(), text="Batch D")
    other = await _other_client()
    try:
        theirs = (await other.post(f"{V}/items", json={"day": today.isoformat(), "text": "Theirs"})).json()
        res = await client.post(f"{V}/items/batch", json={"action": "archive", "ids": [d["id"], theirs["id"]]})
        assert res.status_code == 404
        assert (await _row(d["id"])).archived_at is None and (await _row(theirs["id"])).archived_at is None
    finally:
        await other.aclose()
    # a refusal half way rolls back the rows already changed
    pipelines = (await client.get(f"{V}/pipelines")).json()
    done_lane = next((i["line"] for s in pipelines["streams"] for i in s["items"] if i["lane"] == "done"), None)
    if done_lane is not None:
        res = await client.post(f"{V}/items/batch", json={"action": "move_week", "ids": [d["id"], done_lane]})
        assert res.status_code == 422
        assert (await _row(d["id"])).target_week is None
    assert (await client.post(f"{V}/items/batch", json={"action": "explode", "ids": [d["id"]]})).status_code == 422
    assert (await client.post(f"{V}/items/batch", json={"action": "done", "ids": []})).status_code == 422
    assert (await client.post(f"{V}/items/batch", json={"action": "done", "ids": list(range(1, 202))})).status_code == 422


# --- Progress summary ------------------------------------------------------------------------------------------

def test_rhythm_keeps_rest_days_and_skips_unlogged_today():
    t = date(2026, 12, 10)
    d = lambda n: t - timedelta(days=n)  # noqa: E731
    scores = {d(3): DayScore("full", 21, 21), d(2): DayScore("off", 0, 2), d(1): DayScore("full", 0, 21)}
    out = {day: (v, rest) for day, v, rest in rhythm_series([d(4), d(3), d(2), d(1), t], scores, t)}
    assert out[d(4)] == (None, False)  # before the first logged day
    assert out[d(3)] == (1.0, False)
    assert out[d(2)] == (1.0, True)  # the off day is rest: the rhythm holds
    assert out[d(1)] == (0.5, False)
    assert out[t] == (0.5, False)  # today, not logged yet, does not count
    gap = {d(20): DayScore("full", 21, 21)}
    assert rhythm_series([d(10)], gap, t)[0][1] == round(1 / 11, 3)  # the logged day plus 10 unlogged past days (misses)
    assert rhythm_series([d(5)], gap, t)[0][1] == 0.0  # only unlogged past days left in the window
    minimal = {d(1): DayScore("minimal", 12, 12)}
    assert rhythm_series([d(1)], minimal, t)[0][1] is None  # only rest in the window


@pytest.mark.asyncio
async def test_progress_summary_one_read_with_archived_wins_and_alignment(db_client):
    client, today = db_client
    win = await _post(client, day=today.isoformat(), text="Shipped", stream="studio", status="done")
    chore = await _post(client, day=today.isoformat(), text="Dishes", status="done")
    await _patch(client, chore["id"], archived=True)
    res = await client.get(f"{V}/progress-summary", params={"days": 30})
    assert res.status_code == 200, res.text
    body = res.json()
    assert body["range"] == 30 and len(body["rhythm"]) == 30 and body["end"] == today.isoformat()
    day = next(w for w in body["wins"] if w["date"] == today.isoformat())
    titles = {i["title"]: i["archived"] for i in day["items"]}
    assert titles["Shipped"] is False and titles["Dishes"] is True  # archiving never erases history
    align = next(a for a in body["alignment"] if a["date"] == today.isoformat())
    assert align["completed"] >= 2 and 0 < align["share"] < 1
    async with TestSession() as db:
        logged = (await db.execute(select(VaultDay.date))).scalars().all()
    assert {d["date"] for d in body["days"]} == {x.isoformat() for x in logged if x >= today - timedelta(days=29)}
    assert (await client.get(f"{V}/progress-summary", params={"days": 0})).status_code == 422
    assert (await client.get(f"{V}/progress-summary", params={"days": 400})).status_code == 422
    assert win["id"]


@pytest.mark.asyncio
async def test_progress_summary_is_scoped(db_client):
    client, today = db_client
    await _post(client, day=today.isoformat(), text="Private win", status="done")
    other = await _other_client()
    try:
        body = (await other.get(f"{V}/progress-summary")).json()
        assert body["wins"] == [] and body["days"] == [] and body["range"] == 365
    finally:
        await other.aclose()
