"""CRUD on the Plan page's weekly log: the items routes, with `in_log` (Unfiled entries) and `done_on` (moving a finished entry)."""
from datetime import timedelta

import pytest
from sqlalchemy import select

from app.models.planner import Task
from tests.conftest import TestSession
from tests.test_capture_sync import WEEKLY, add_streams, cid, device, sunday_of
from tests.test_device_tokens import ITEMS, bearer


def entries(log: dict) -> dict[str, tuple[str, str | None, bool]]:
    return {e["text"]: (d["day"], e["stream"], e["done"]) for d in log["days"] for e in d["entries"]}


async def log(client, today, shift=0):
    from app.services.rules import week_for
    return (await client.get(WEEKLY, params={"week": week_for(today + timedelta(days=7 * shift))[2]})).json()


@pytest.mark.asyncio
async def test_create_edit_move_delete_on_current_week_days_and_unfiled(db_client):
    client, today = db_client
    await add_streams(("kahf", "Kahf", False, "committed"), ("old", "Old", False, "archived"))
    start = sunday_of(today)
    first, last = start, start + timedelta(days=6)
    made = {}
    for name, day, extra in (("streamed", last, {"stream": "kahf", "link": "https://example.com/x"}), ("loose", first, {"in_log": True})):
        res = await client.post(ITEMS, json={"text": name, "day": day.isoformat(), **extra})
        assert res.status_code == 201, res.text
        made[name] = res.json()
    seen = entries(await log(client, today))
    assert seen["streamed"] == (last.isoformat(), "kahf", False)
    assert seen["loose"] == (first.isoformat(), None, False)  # Unfiled, made from the log itself
    streams = {s["stream"] for s in (await log(client, today))["streams"]}
    assert {"kahf", None} <= streams

    # a plain day task with no stream stays out of the log (the v1.35.0 contract)
    assert (await client.post(ITEMS, json={"text": "day only", "day": today.isoformat()})).status_code == 201
    assert "day only" not in entries(await log(client, today))

    # edit text, stream, link, deadline; move an open entry to another day
    res = await client.patch(f"{ITEMS}/{made['streamed']['id']}", json={
        "text": "renamed", "link": "https://example.com/y", "deadline_at": "2026-12-01T17:30:00+06:00", "day": first.isoformat()})
    assert res.status_code == 200 and res.json()["link"] == "https://example.com/y" and res.json()["deadline_at"].startswith("2026-12-01")
    assert entries(await log(client, today))["renamed"][0] == first.isoformat()
    # an Unfiled entry can be filed under a stream, and a streamed one taken out again: it stays in the log as Unfiled
    assert (await client.patch(f"{ITEMS}/{made['loose']['id']}", json={"stream": "kahf"})).status_code == 200
    assert entries(await log(client, today))["loose"][1] == "kahf"
    assert (await client.patch(f"{ITEMS}/{made['loose']['id']}", json={"stream": None})).status_code == 200
    assert entries(await log(client, today))["loose"][1] is None
    assert (await client.patch(f"{ITEMS}/{made['streamed']['id']}", json={"stream": None})).status_code == 200
    assert entries(await log(client, today))["renamed"][1] is None  # was a streamed task: still listed

    # 422 shapes: unknown and archived streams, a stream is never invented
    for bad in ("old", "nope"):
        res = await client.patch(f"{ITEMS}/{made['loose']['id']}", json={"stream": bad})
        assert res.status_code == 422 and res.json()["detail"] == "unknown stream"
        res = await client.post(ITEMS, json={"text": "z", "day": today.isoformat(), "stream": bad})
        assert res.status_code == 422 and res.json()["detail"] == "unknown stream"

    # delete
    for item in made.values():
        assert (await client.delete(f"{ITEMS}/{item['id']}")).status_code == 204
    assert not {"renamed", "loose"} & set(entries(await log(client, today)))
    assert (await client.delete(f"{ITEMS}/{made['loose']['id']}")).status_code == 404


@pytest.mark.asyncio
async def test_a_finished_entry_moves_with_done_on_and_keeps_its_day_when_ticked(db_client):
    client, today = db_client
    await add_streams(("kahf", "Kahf", False, "committed"))
    start = sunday_of(today)
    other = start if today != start else start + timedelta(days=1)
    res = await client.post(ITEMS, json={"text": "finish me", "day": other.isoformat(), "stream": "kahf"})
    item = res.json()
    # tick it on its own day: `done_on` keeps it there instead of jumping to today
    assert (await client.patch(f"{ITEMS}/{item['id']}", json={"status": "done", "done_on": other.isoformat()})).status_code == 200
    assert entries(await log(client, today))["finish me"] == (other.isoformat(), "kahf", True)
    # move the finished entry
    assert (await client.patch(f"{ITEMS}/{item['id']}", json={"done_on": (start + timedelta(days=6)).isoformat()})).status_code == 200
    assert entries(await log(client, today))["finish me"][0] == (start + timedelta(days=6)).isoformat()
    # an open item has no finish day
    res = await client.post(ITEMS, json={"text": "still open", "day": today.isoformat(), "stream": "kahf"})
    assert (await client.patch(f"{ITEMS}/{res.json()['id']}", json={"done_on": today.isoformat()})).status_code == 422
    # out of the log's years
    assert (await client.patch(f"{ITEMS}/{item['id']}", json={"done_on": "1999-12-31"})).status_code == 422
    assert (await client.patch(f"{ITEMS}/{item['id']}", json={"done_on": (today + timedelta(days=400)).isoformat()})).status_code == 422


@pytest.mark.asyncio
async def test_past_and_future_weeks_and_the_task_day_window(db_client):
    client, today = db_client
    await add_streams(("kahf", "Kahf", False, "committed"))
    future = today + timedelta(days=14)
    past = today - timedelta(days=5)
    for text, day in (("ahead", future), ("behind", past)):
        res = await client.post(ITEMS, json={"text": text, "day": day.isoformat(), "stream": "kahf"})
        assert res.status_code == 201, res.text
    assert "ahead" in entries(await log(client, today, 2)) and "behind" in {**entries(await log(client, today, 0)), **entries(await log(client, today, -1))}
    # the 7-day-back window of every task still holds for a new or moved entry
    too_old = today - timedelta(days=30)
    assert (await client.post(ITEMS, json={"text": "ancient", "day": too_old.isoformat(), "stream": "kahf"})).status_code == 422


@pytest.mark.asyncio
async def test_in_log_is_ignored_for_a_device_and_tokens_stay_in_their_lane(db_client):
    client, today = db_client
    await add_streams(("kahf", "Kahf", False, "committed"))
    as_device = await device(client)
    res = await client.post(ITEMS, headers=as_device, json={"text": "from phone", "day": today.isoformat(), "in_log": True, "stream": "kahf", "client_id": cid()})
    assert res.status_code == 201
    async with TestSession() as db:
        row = (await db.execute(select(Task).where(Task.id == res.json()["id"]))).scalar_one()
    assert row.origin is None
    made = (await client.post(ITEMS, json={"text": "mine", "day": today.isoformat(), "stream": "kahf"})).json()
    # a device token cannot edit or delete through the items routes, nor move a finished entry
    assert (await client.patch(f"{ITEMS}/{made['id']}", headers=as_device, json={"done_on": today.isoformat()})).status_code == 403
    assert (await client.delete(f"{ITEMS}/{made['id']}", headers=as_device)).status_code == 403
    # an export token (nyt_) is not a login at all
    raw = (await client.post("/api/v1/tokens", json={"name": "mirror"})).json()["token"]
    assert raw.startswith("nyt_")
    as_export = bearer(raw)
    assert (await client.post(ITEMS, headers=as_export, json={"text": "x", "day": today.isoformat(), "in_log": True})).status_code in (401, 403)
    assert (await client.patch(f"{ITEMS}/{made['id']}", headers=as_export, json={"text": "x"})).status_code in (401, 403)
    assert (await client.delete(f"{ITEMS}/{made['id']}", headers=as_export)).status_code in (401, 403)
    assert (await client.get(WEEKLY, headers=as_export)).status_code in (401, 403)
    async with TestSession() as db:
        assert (await db.execute(select(Task.text).where(Task.id == made["id"]))).scalar_one() == "mine"


@pytest.mark.asyncio
async def test_another_users_entry_is_a_404(db_client):
    client, today = db_client
    await add_streams(("kahf", "Kahf", False, "committed"))
    made = (await client.post(ITEMS, json={"text": "mine", "day": today.isoformat(), "stream": "kahf"})).json()
    await client.post("/api/v1/auth/register", json={"email": "other@niyyah.app", "password": "testpass123"})
    login = await client.post("/api/v1/auth/login", json={"email": "other@niyyah.app", "password": "testpass123"})
    theirs = bearer(login.json()["access_token"])
    assert (await client.patch(f"{ITEMS}/{made['id']}", headers=theirs, json={"text": "stolen"})).status_code == 404
    assert (await client.delete(f"{ITEMS}/{made['id']}", headers=theirs)).status_code == 404
