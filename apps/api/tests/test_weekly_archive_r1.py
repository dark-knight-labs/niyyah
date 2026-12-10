"""B-165 iteration 2, review r1: an archived row never leaks into an active view (device list, small domino, lane reorder), reports
keep swept wins (weekly report reads, the week's matrix), no hybrid day/lane + week states, completed_at on lane moves, and caps."""
from datetime import datetime, timedelta, timezone

import pytest
from sqlalchemy import select, update

from app.models.planner import Task
from tests.conftest import TestSession
from tests.items_support import V
from tests.test_capture_sync import TASKS, body, cid, device
from tests.test_device_tokens import ITEMS


async def _post(client, **data):
    res = await client.post(f"{V}/items", json=data)
    assert res.status_code == 201, res.text
    return res.json()


async def _patch(client, item_id, **data):
    res = await client.patch(f"{V}/items/{item_id}", json=data)
    assert res.status_code == 200, res.text
    return res.json()


async def _row(task_id: int) -> Task:
    async with TestSession() as db:
        return (await db.execute(select(Task).where(Task.id == task_id))).scalar_one()


async def _lane_items(client, stream="studio", **params):
    data = (await client.get(f"{V}/pipelines", params=params)).json()
    return next(s for s in data["streams"] if s["stream"] == stream)["items"]


async def _week(client) -> str:
    return (await client.get(f"{V}/weekly-log")).json()["week"]


# --- P1-1: the weekly report keeps swept wins -------------------------------------------------------------------

@pytest.mark.asyncio
async def test_report_reads_keep_archived_wins_and_drop_archived_open(db_client):
    client, today = db_client
    win = await _post(client, day=today.isoformat(), text="Swept win")
    await _patch(client, win["id"], status="done")
    gone = await _post(client, day=today.isoformat(), text="Swept open")
    await client.post(f"{V}/items/batch", json={"action": "archive", "ids": [win["id"], gone["id"]]})
    day = f"{V}/day/{today.isoformat()}/tasks"
    titles = lambda res: {t["text"] for t in res.json()}  # noqa: E731
    assert not {"Swept win", "Swept open"} & titles(await client.get(day))  # the active view: no archived row
    kept = titles(await client.get(day, params={"include_archived_done": "true"}))
    assert "Swept win" in kept and "Swept open" not in kept

    lane_done = await _post(client, text="Shipped lane item", lane="next", stream="studio")
    await _patch(client, lane_done["id"], status="done")
    lane_open = await _post(client, text="Parked lane item", lane="next", stream="studio")
    await client.post(f"{V}/items/batch", json={"action": "archive", "ids": [lane_done["id"], lane_open["id"]]})
    assert not {lane_done["id"], lane_open["id"]} & {i["line"] for i in await _lane_items(client)}
    report = {i["line"] for i in await _lane_items(client, include_archived_done="true")}
    assert lane_done["id"] in report and lane_open["id"] not in report


@pytest.mark.asyncio
async def test_reopening_a_swept_win_brings_it_back(db_client):
    client, today = db_client
    win = await _post(client, day=today.isoformat(), text="Reopen me")
    await _patch(client, win["id"], status="done")
    await _patch(client, win["id"], archived=True)
    assert (await client.put(f"{V}/tasks", json={"line": win["id"], "hash": "", "done": False})).status_code == 200
    row = await _row(win["id"])
    assert (row.done, row.archived_at, row.completed_at) == (False, None, None)


# --- P1-2: archived rows leave device lists, the small domino and lane reorder ------------------------------------

@pytest.mark.asyncio
async def test_device_list_never_shows_an_archived_open_task(db_client):
    client, _ = db_client
    as_device = await device(client)
    open_key, done_key = cid(), cid()
    made = (await client.post(ITEMS, headers=as_device, json=body(text="device open", client_id=open_key))).json()
    won = (await client.post(ITEMS, headers=as_device, json=body(text="device won", status="done", client_id=done_key))).json()
    await client.post(f"{V}/items/batch", json={"action": "archive", "ids": [made["id"], won["id"]]})
    active = (await client.get(TASKS, headers=as_device, params={"include_done": "false"})).json()["tasks"]
    assert open_key not in {t["client_id"] for t in active}
    history = {t["client_id"] for t in (await client.get(TASKS, headers=as_device, params={"include_done": "true"})).json()["tasks"]}
    assert done_key in history and open_key not in history


@pytest.mark.asyncio
async def test_an_archived_item_never_becomes_or_stays_the_small_domino(db_client):
    client, _ = db_client
    parked = await _post(client, text="Ship DNS", lane="next", stream="studio")
    await _patch(client, parked["id"], archived=True)
    res = await client.put(f"{V}/objectives", json={"stream": "studio", "text": "Ship DNS"})
    assert res.status_code == 200, res.text
    assert (await _row(parked["id"])).focus_week is None  # the archived twin is not linked
    focused = [i for i in await _lane_items(client) if i["focus"]]
    assert [i["text"] for i in focused] == ["Ship DNS"] and focused[0]["line"] != parked["id"]

    await _patch(client, focused[0]["line"], archived=True)  # archiving the small domino: the marker leaves it
    assert (await _row(focused[0]["line"])).focus_week is None
    objective = next(i for i in (await client.get(f"{V}/objectives")).json()["items"] if i["stream"] == "studio")
    assert objective["text"] == "Ship DNS"  # the objective line stays, on a row of its own
    assert not [i for i in await _lane_items(client) if i["focus"]]
    res = await client.put(f"{V}/objectives", json={"stream": "studio", "done": True})
    assert res.status_code == 200 and (await _row(focused[0]["line"])).done is False  # the archived row is not ticked


@pytest.mark.asyncio
async def test_lane_reorder_skips_archived_rows(db_client):
    client, _ = db_client
    b = await _post(client, text="B item", lane="next", stream="studio")
    c = await _post(client, text="C item", lane="next", stream="studio")
    await _patch(client, b["id"], archived=True)
    order = lambda items: [i["text"] for i in items if i["lane"] == "next"]  # noqa: E731
    assert order(await _lane_items(client)) == ["Plan the DNS cutover", "C item"]
    res = await client.put(f"{V}/pipeline/reorder", json={"stream": "studio", "line": c["id"], "hash": "", "direction": "up"})
    assert res.status_code == 200
    assert order(await _lane_items(client)) == ["C item", "Plan the DNS cutover"]  # one press moves it past the visible row


# --- P1-5: no hybrid day/lane + week ------------------------------------------------------------------------------

@pytest.mark.asyncio
async def test_hybrid_week_states_are_refused(db_client):
    client, today = db_client
    week = await _week(client)
    task = await _post(client, day=today.isoformat(), text="Hybrid probe")
    for bad in ({"day": today.isoformat(), "target_week": week}, {"lane": "now", "stream": "studio", "target_week": week}):
        res = await client.patch(f"{V}/items/{task['id']}", json=bad)
        assert res.status_code == 422, (bad, res.text)
    row = await _row(task["id"])
    assert (row.scheduled_on, row.target_week, row.lane) == (today, None, None)
    await _patch(client, task["id"], archived=True)
    res = await client.post(f"{V}/items/batch", json={"action": "restore", "ids": [task["id"]], "day": today.isoformat(), "target_week": week})
    assert res.status_code == 422, res.text
    assert (await _row(task["id"])).archived_at is not None  # nothing changed


# --- P1-7: the week keeps its finished marks ---------------------------------------------------------------------

@pytest.mark.asyncio
async def test_week_items_keep_finished_items_archived_or_not(db_client):
    client, today = db_client
    week = await _week(client)
    won = await _post(client, day=today.isoformat(), text="Matrix win", stream="studio")
    await _patch(client, won["id"], status="done")
    dropped = await _post(client, day=today.isoformat(), text="Matrix dropped", stream="studio")
    lane_won = await _post(client, text="Lane win", lane="next", stream="studio")
    await _patch(client, lane_won["id"], status="done")
    await client.post(f"{V}/items/batch", json={"action": "archive", "ids": [won["id"], dropped["id"], lane_won["id"]]})
    res = await client.get(f"{V}/items", params={"from": today.isoformat(), "to": today.isoformat(), "week": week})
    ids = {i["id"]: i for i in res.json()["week_items"]}
    assert won["id"] in ids and ids[won["id"]]["done_on"] == today.isoformat()
    assert lane_won["id"] in ids  # a finished pipeline item has no day; done_on puts it in the week
    assert dropped["id"] not in ids


# --- P2: completed_at on lane moves, caps, counts ------------------------------------------------------------------

@pytest.mark.asyncio
async def test_completed_at_follows_direct_lane_moves(db_client):
    client, _ = db_client
    item = await _post(client, text="Move me", lane="next", stream="studio")
    ref = {"stream": "studio", "line": item["id"], "hash": ""}
    assert (await client.put(f"{V}/pipeline/move", json={**ref, "lane": "done"})).status_code == 200
    assert (await _row(item["id"])).completed_at is not None
    assert (await client.put(f"{V}/pipeline/move", json={**ref, "lane": "next"})).status_code == 200
    assert (await _row(item["id"])).completed_at is None


@pytest.mark.asyncio
async def test_rollover_count_day_position_and_offset_are_capped(db_client):
    client, today = db_client
    task = await _post(client, day=today.isoformat(), text="Rolled a lot")
    async with TestSession() as db:
        await db.execute(update(Task).where(Task.id == task["id"]).values(scheduled_on=today - timedelta(days=1), rollover_count=32767))
        await db.commit()
    await _patch(client, task["id"], day=today.isoformat())
    assert (await _row(task["id"])).rollover_count == 32767
    assert (await client.patch(f"{V}/items/{task['id']}", json={"day_position": 2_147_483_648})).status_code == 422
    assert (await client.patch(f"{V}/items/{task['id']}", json={"day_position": 2_147_483_647})).status_code == 200
    assert (await client.get(f"{V}/archive", params={"offset": 100_001})).status_code == 422


@pytest.mark.asyncio
async def test_undated_pieces_and_archive_total_skip_hidden_rows(db_client):
    client, _ = db_client
    parent = await _post(client, text="Parent item", lane="next", stream="studio")
    kept = await _post(client, text="Kept piece", lane="next", stream="studio")
    swept = await _post(client, text="Swept piece", lane="next", stream="studio")
    for child in (kept, swept):
        await _patch(client, child["id"], parent_id=parent["id"])
    await _patch(client, swept["id"], archived=True)
    tray = {i["id"]: i for i in (await client.get(f"{V}/items/undated")).json()["items"]}
    assert tray[parent["id"]]["pieces"] == 1
    async with TestSession() as db:  # an objective-only row that is (wrongly) archived never counts as an archived item
        db.add(Task(user_id=(await _row(parent["id"])).user_id, stream="studio", text="Objective only", done=False, status="open",
                    focus_week="2020-W01", objective_text="Objective only", products=[], description="", blocked_by=[],
                    archived_at=datetime.now(timezone.utc)))
        await db.commit()
    archive = (await client.get(f"{V}/archive")).json()
    assert archive["total"] == len(archive["items"])


# --- review r2 P1-B: the weekly report reopens and renames a swept pipeline win --------------------------------------

@pytest.mark.asyncio
async def test_report_reopens_and_renames_an_archived_pipeline_win_but_not_an_archived_open_item(db_client):
    client, _ = db_client
    win = await _post(client, text="Swept lane win", lane="next", stream="studio")
    await _patch(client, win["id"], status="done")
    parked = await _post(client, text="Swept lane open", lane="next", stream="studio")
    await client.post(f"{V}/items/batch", json={"action": "archive", "ids": [win["id"], parked["id"]]})
    ref = lambda item: {"stream": "studio", "line": item["id"], "hash": ""}  # noqa: E731

    res = await client.put(f"{V}/pipeline/text", json={**ref(win), "text": "Swept lane win, renamed"})
    assert res.status_code == 200, res.text
    row = await _row(win["id"])
    assert (row.text, row.done) == ("Swept lane win, renamed", True) and row.archived_at is not None   # still a swept win

    res = await client.put(f"{V}/pipeline/move", json={**ref(win), "lane": "next"})
    assert res.status_code == 200, res.text
    row = await _row(win["id"])
    assert (row.lane, row.done, row.archived_at, row.completed_at) == ("next", False, None, None)   # reopened: back in the pipeline
    assert win["id"] in {i["line"] for i in await _lane_items(client)}

    for call, extra in (("text", {"text": "nope"}), ("move", {"lane": "now"})):
        res = await client.put(f"{V}/pipeline/{call}", json={**ref(parked), **extra})
        assert res.status_code == 422, (call, res.text)
    assert (await _row(parked["id"])).archived_at is not None
