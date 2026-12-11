"""B-165 Overview desk: the rollover read (`overdue_before` on GET /vault/items) and moving an item into / out of a pipeline lane
(`lane` on PATCH /vault/items/{id}), both on the existing planner_tasks columns."""
from datetime import timedelta

import pytest
from sqlalchemy import update

from app.models.planner import Task
from tests.conftest import TestSession
from tests.items_support import V


async def _post(client, day, text, **fields):
    res = await client.post(f"{V}/items", json={"day": day.isoformat(), "text": text, **fields})
    assert res.status_code == 201, res.text
    return res.json()


async def _read(client, today, **params):
    res = await client.get(f"{V}/items", params={"from": today.isoformat(), "to": today.isoformat(), **params})
    assert res.status_code == 200, res.text
    return [i for i in res.json()["items"] if i["kind"] == "task"]


async def _backdate(task_id: int, day) -> None:
    async with TestSession() as db:
        await db.execute(update(Task).where(Task.id == task_id).values(scheduled_on=day))
        await db.commit()


@pytest.mark.asyncio
async def test_overdue_before_adds_unfinished_earlier_items_once(db_client):
    client, today = db_client
    old = await _post(client, today, "Old open thing")
    done = await _post(client, today, "Old finished thing")
    skipped = await _post(client, today, "Old skipped thing")
    await _post(client, today, "Today thing")
    for item, back in ((old, 20), (done, 3), (skipped, 2)):
        await _backdate(item["id"], today - timedelta(days=back))
    assert (await client.patch(f"{V}/items/{done['id']}", json={"status": "done"})).status_code == 200
    assert (await client.patch(f"{V}/items/{skipped['id']}", json={"status": "skipped"})).status_code == 200

    plain = await _read(client, today)
    assert "Old open thing" not in {t["title"] for t in plain}            # without the param nothing changes

    rolled = await _read(client, today, overdue_before=today.isoformat())
    by_title = {t["title"]: t for t in rolled}
    assert "Today thing" in by_title
    assert by_title["Old open thing"]["day"] == (today - timedelta(days=20)).isoformat()
    assert "Old finished thing" not in by_title and "Old skipped thing" not in by_title
    assert [t["title"] for t in rolled].count("Old open thing") == 1


@pytest.mark.asyncio
async def test_overdue_before_never_repeats_an_item_inside_the_range(db_client):
    client, today = db_client
    item = await _post(client, today, "Yesterday thing")
    await _backdate(item["id"], today - timedelta(days=1))
    res = await client.get(f"{V}/items", params={"from": (today - timedelta(days=1)).isoformat(), "to": today.isoformat(),
                                                  "overdue_before": today.isoformat()})
    titles = [i["title"] for i in res.json()["items"] if i["kind"] == "task"]
    assert titles.count("Yesterday thing") == 1


@pytest.mark.asyncio
async def test_lane_moves_a_dated_item_into_the_pipeline_and_back(db_client):
    client, today = db_client
    item = await _post(client, today, "Ship the probe", stream="studio", start_min=540, end_min=600)
    res = await client.patch(f"{V}/items/{item['id']}", json={"lane": "now"})
    assert res.status_code == 200, res.text
    moved = res.json()
    assert (moved["lane"], moved["scheduled_on"], moved["day"], moved["start_min"], moved["stream"]) == ("now", None, None, None, "studio")
    undated = (await client.get(f"{V}/items/undated")).json()["items"]
    assert any(u["id"] == item["id"] and u["lane"] == "now" for u in undated)
    assert "Ship the probe" not in {t["title"] for t in await _read(client, today)}

    res = await client.patch(f"{V}/items/{item['id']}", json={"lane": "backlog"})
    assert res.status_code == 200 and res.json()["lane"] == "backlog"

    back = await client.patch(f"{V}/items/{item['id']}", json={"lane": None, "day": today.isoformat()})   # the undo
    assert back.status_code == 200, back.text
    assert (back.json()["lane"], back.json()["scheduled_on"]) == (None, today.isoformat())
    assert "Ship the probe" in {t["title"] for t in await _read(client, today)}


@pytest.mark.asyncio
async def test_lane_needs_a_known_stream_an_open_item_and_no_day(db_client):
    client, today = db_client
    loose = await _post(client, today, "No stream here")
    assert (await client.patch(f"{V}/items/{loose['id']}", json={"lane": "now"})).status_code == 422
    assert (await client.patch(f"{V}/items/{loose['id']}", json={"lane": "now", "stream": "nope"})).status_code == 422
    ok = await client.patch(f"{V}/items/{loose['id']}", json={"lane": "next", "stream": "studio"})
    assert ok.status_code == 200 and (ok.json()["lane"], ok.json()["stream"]) == ("next", "studio")

    both = await _post(client, today, "Both", stream="studio")
    finished = await _post(client, today, "Finished", stream="studio")
    await client.patch(f"{V}/items/{finished['id']}", json={"status": "done"})
    assert (await client.patch(f"{V}/items/{finished['id']}", json={"lane": "now"})).status_code == 422
    assert (await client.patch(f"{V}/items/{both['id']}", json={"lane": "done"})).status_code == 422
    plain = await _post(client, today, "Plain")
    assert (await client.patch(f"{V}/items/{plain['id']}", json={"lane": None})).status_code == 200      # not in a lane: nothing to do


@pytest.mark.asyncio
async def test_taking_an_item_out_of_its_lane_needs_a_day(db_client):
    client, today = db_client
    made = await client.post(f"{V}/items", json={"lane": "now", "stream": "studio", "text": "Undated one"})
    assert made.status_code == 201, made.text
    item_id = made.json()["id"]
    assert (await client.patch(f"{V}/items/{item_id}", json={"lane": None})).status_code == 422
    res = await client.patch(f"{V}/items/{item_id}", json={"lane": None, "day": today.isoformat()})
    assert res.status_code == 200 and res.json()["lane"] is None and res.json()["scheduled_on"] == today.isoformat()


@pytest.mark.asyncio
async def test_goals_config_is_untouched(db_client):
    client, _ = db_client
    res = await client.get(f"{V}/goals")
    assert res.status_code == 200


@pytest.mark.asyncio
async def test_patch_day_may_go_back_years_for_an_undo_but_not_past_a_year_ahead(db_client):
    client, today = db_client
    item = await _post(client, today, "Old rollover")
    old = today - timedelta(days=20)
    res = await client.patch(f"{V}/items/{item['id']}", json={"day": old.isoformat()})
    assert res.status_code == 200, res.text
    assert res.json()["scheduled_on"] == old.isoformat()
    assert (await client.patch(f"{V}/items/{item['id']}", json={"day": (today + timedelta(days=400)).isoformat()})).status_code == 422
    assert (await client.patch(f"{V}/items/{item['id']}", json={"day": "1999-12-31"})).status_code == 422
    # a new task still starts inside the edit window
    assert (await client.post(f"{V}/items", json={"day": old.isoformat(), "text": "too old"})).status_code == 422


@pytest.mark.asyncio
async def test_lane_with_a_day_restores_a_dated_timed_pipeline_item(db_client):
    client, today = db_client
    item = await _post(client, today, "Dated pipeline", stream="studio", start_min=540, end_min=600)
    assert (await client.patch(f"{V}/items/{item['id']}", json={"lane": "now"})).status_code == 200            # now a pipeline item
    back = await client.patch(f"{V}/items/{item['id']}", json={"lane": "now", "day": today.isoformat(), "start_min": 540, "end_min": 600})
    assert back.status_code == 200, back.text
    assert (back.json()["lane"], back.json()["scheduled_on"], back.json()["start_min"], back.json()["end_min"]) == ("now", today.isoformat(), 540, 600)
    # Someday, then the Undo: lane and day and time all come back in one write
    assert (await client.patch(f"{V}/items/{item['id']}", json={"lane": "backlog"})).json()["scheduled_on"] is None
    undo = await client.patch(f"{V}/items/{item['id']}", json={"lane": "now", "day": today.isoformat(), "start_min": 540, "end_min": 600})
    assert (undo.json()["lane"], undo.json()["scheduled_on"], undo.json()["start_min"]) == ("now", today.isoformat(), 540)


@pytest.mark.asyncio
async def test_a_timed_plain_task_comes_back_with_its_time(db_client):
    client, today = db_client
    item = await _post(client, today, "Timed plain", stream="studio", start_min=600, end_min=660)
    await client.patch(f"{V}/items/{item['id']}", json={"lane": "backlog"})
    back = await client.patch(f"{V}/items/{item['id']}", json={"lane": None, "day": today.isoformat(), "start_min": 600, "end_min": 660})
    assert back.status_code == 200, back.text
    assert (back.json()["lane"], back.json()["start_min"], back.json()["end_min"], back.json()["all_day"]) == (None, 600, 660, False)


async def _due_only(task_id: int, due) -> None:
    """A dated import (an Obsidian 📅 task): a due date and no scheduled date."""
    async with TestSession() as db:
        await db.execute(update(Task).where(Task.id == task_id).values(scheduled_on=None, due_on=due))
        await db.commit()


def _overdue(rolled, today):
    return {t["title"]: t for t in rolled if t["day"] < today.isoformat()}


@pytest.mark.asyncio
async def test_overdue_before_includes_past_due_items_with_no_scheduled_date(db_client):
    """PO-2: an open task due before today with no scheduled date was in no view (Focus and Stash said "all caught up")."""
    client, today = db_client
    past = await _post(client, today, "Pay invoice late")
    older = await _post(client, today, "Older scheduled thing")
    due_today = await _post(client, today, "Due today thing")
    due_later = await _post(client, today, "Due next week thing")
    done = await _post(client, today, "Paid already")
    planned = await _post(client, today, "Past due but planned today")
    await _due_only(past["id"], today - timedelta(days=3))
    await _backdate(older["id"], today - timedelta(days=5))
    await _due_only(due_today["id"], today)
    await _due_only(due_later["id"], today + timedelta(days=7))
    await _due_only(done["id"], today - timedelta(days=2))
    assert (await client.patch(f"{V}/items/{done['id']}", json={"status": "done"})).status_code == 200
    async with TestSession() as db:   # scheduled today, due earlier: it is on today's list, not overdue
        await db.execute(update(Task).where(Task.id == planned["id"]).values(due_on=today - timedelta(days=4)))
        await db.commit()

    rolled = await _read(client, today, overdue_before=today.isoformat())
    over = _overdue(rolled, today)
    assert set(over) == {"Pay invoice late", "Older scheduled thing"}
    item = over["Pay invoice late"]
    assert (item["day"], item["due_on"], item["scheduled_on"]) == ((today - timedelta(days=3)).isoformat(), (today - timedelta(days=3)).isoformat(), None)
    titles = [t["title"] for t in rolled]
    assert titles.index("Older scheduled thing") < titles.index("Pay invoice late")    # oldest first across both kinds
    assert titles.count("Pay invoice late") == 1
    assert titles.count("Past due but planned today") == 1 and "Due today thing" in titles
    assert "Due next week thing" not in titles and "Paid already" not in titles


@pytest.mark.asyncio
@pytest.mark.parametrize("move", ["today", "week", "skip", "archive", "lane"])
async def test_a_past_due_item_leaves_the_overdue_list_when_triaged(db_client, move):
    """Every Stash and Focus triage move takes a due-only item off the rollover list; → Today keeps its due date."""
    client, today = db_client
    item = await _post(client, today, "Overdue import", stream="studio")
    due = today - timedelta(days=6)
    await _due_only(item["id"], due)
    assert "Overdue import" in _overdue(await _read(client, today, overdue_before=today.isoformat()), today)

    if move == "week":
        label = f"{today.isocalendar().year}-W{today.isocalendar().week:02d}"
        body = {"target_week": label}
    else:
        body = {"today": {"day": today.isoformat()}, "skip": {"status": "skipped"}, "archive": {"archived": True}, "lane": {"lane": "now"}}[move]
    res = await client.patch(f"{V}/items/{item['id']}", json=body)
    assert res.status_code == 200, res.text

    rolled = await _read(client, today, overdue_before=today.isoformat())
    assert "Overdue import" not in _overdue(rolled, today)
    if move == "today":
        moved = next(t for t in rolled if t["title"] == "Overdue import")
        assert (moved["day"], moved["scheduled_on"], moved["due_on"]) == (today.isoformat(), today.isoformat(), due.isoformat())
        assert [t["title"] for t in rolled].count("Overdue import") == 1
