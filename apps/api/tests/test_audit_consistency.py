"""Cross-page regression checks from the December 2026 consistency audit."""
from datetime import date, datetime, timedelta, timezone

import pytest
from sqlalchemy import select, update

from app.api.v1 import vault
from app.models.planner import PlannerScheduleSetting, Task
from app.services import planner_habits, rules
from tests.conftest import TestSession

V = "/api/v1/vault"


async def _now_item(client, stream: str, text: str) -> dict:
    res = await client.post(f"{V}/pipeline/{stream}/items", json={"texts": [text], "lane": "now"})
    assert res.status_code in (200, 201), res.text
    pipes = (await client.get(f"{V}/pipelines")).json()
    items = next(s for s in pipes["streams"] if s["stream"] == stream)["items"]
    return next(i for i in items if i["text"] == text)


# A01 (Overview shows Plan's undated Now tasks) is covered in the browser: apps/web/e2e/items.spec.ts, "Overview This week ... Plan Now".
# Overview reads this same /pipelines payload, so an API-only check here would assert nothing the page can get wrong.


@pytest.mark.asyncio
async def test_A02_overview_quarter_goal_matches_plan_goals(db_client):
    """Plan v2+ edits a block's quarter goals as goal lines (PUT /plan/goals). Overview 'This week' prints QuarterStream.goal (free text)."""
    client, today = db_client
    q = (await client.get(f"{V}/quarter")).json()
    res = await client.put(f"{V}/plan/goals", json={"stream": "studio", "quarter": q["quarter"], "goals": [{"text": "Audit goal line", "done": False}]})
    assert res.status_code == 200, res.text
    q2 = (await client.get(f"{V}/quarter")).json()
    studio = next(s for s in q2["streams"] if s["stream"] == "studio")
    assert "Audit goal line" in studio["goal"], f"Overview shows goal={studio['goal']!r}; Plan shows goal lines {[l['text'] for l in studio['goal_checklist']]}"


@pytest.mark.asyncio
async def test_A03_log_and_objectives_share_one_week(db_client):
    client, today = db_client
    log = (await client.get(f"{V}/weekly-log")).json()
    period = (await client.get(f"{V}/objectives")).json()["period"]
    assert period == f"{log['start']}/{log['end']}"
    assert date.fromisoformat(log["start"]).weekday() == 6  # Sunday: the shipped default


@pytest.mark.asyncio
@pytest.mark.parametrize("first", [0, 6, 5])
async def test_A03_habits_follow_a_saved_week_start(db_client, first):
    """Once a week start is saved the habit weeks start on it too; until then habits keep counting Monday to Sunday."""
    client, today = db_client
    await _week_start(first)
    (await client.post(f"{V}/habits", json={"name": "Walk", "block": "soul"})).raise_for_status()
    log = (await client.get(f"{V}/weekly-log")).json()
    habits = (await client.get(f"{V}/habits")).json()["habits"]
    assert habits and all(next(w for w in h["weeks"] if w["current"])["start"] == log["start"] for h in habits)


@pytest.mark.asyncio
async def test_habits_keep_counting_monday_to_sunday_by_default(db_client):
    client, today = db_client
    (await client.post(f"{V}/habits", json={"name": "Walk", "block": "soul"})).raise_for_status()
    habits = (await client.get(f"{V}/habits")).json()["habits"]
    assert habits and all(date.fromisoformat(next(w for w in h["weeks"] if w["current"])["start"]).weekday() == 0 for h in habits)


@pytest.mark.asyncio
@pytest.mark.parametrize("first, expected", [
    (0, ("2026-12-28", "2027-01-03", "2026-W53")),
    (6, ("2027-01-03", "2027-01-09", "2027-W01")),
    (5, ("2027-01-02", "2027-01-08", "2027-W01")),
])
async def test_A04_display_period_matches_api_at_dhaka_midnight(db_client, monkeypatch, first, expected):
    client, _ = db_client
    # Jan 2 18:00 UTC is Jan 3 00:00 in the seeded schedule.
    monkeypatch.setattr(vault, "_local_now", lambda: datetime(2027, 1, 2, 18, tzinfo=timezone.utc))
    async with TestSession() as db:
        setting = (await db.scalars(select(PlannerScheduleSetting))).one()
        setting.meta = {**setting.meta, "week_start": first}
        await db.commit()
    log = (await client.get(f"{V}/weekly-log")).json()
    display = (await client.get(f"{V}/objectives")).json()
    assert (log["start"], log["end"], log["week"]) == expected
    assert (display["period"], display["week"]) == ("/".join(expected[:2]), expected[2])


@pytest.mark.asyncio
async def test_A04_missing_setting_defaults_to_sunday(db_client):
    """Monday is planned for Phase 2 (owner Q7); until then nobody's weeks move unless they save a week start."""
    client, _ = db_client
    assert "week_start" not in (await client.get(f"{V}/schedule")).json()["meta"]
    log = (await client.get(f"{V}/weekly-log")).json()
    assert date.fromisoformat(log["start"]).weekday() == 6
    async with TestSession() as db:
        assert "week_start" not in (await db.scalars(select(PlannerScheduleSetting.meta))).one()


# What each week start says about a day, worked out by hand: the week holding the day and its label (the ISO week of its Tuesday).
# (day, week_start) -> (first day, label). Monday=0, Saturday=5, Sunday=6.
BOUNDARY = {
    (date(2026, 12, 6), 0): ("2026-11-30", "2026-W49"), (date(2026, 12, 6), 6): ("2026-12-06", "2026-W50"), (date(2026, 12, 6), 5): ("2026-12-05", "2026-W50"),
    (date(2026, 12, 28), 0): ("2026-12-28", "2026-W53"), (date(2026, 12, 28), 6): ("2026-12-27", "2026-W53"), (date(2026, 12, 28), 5): ("2026-12-26", "2026-W53"),
    (date(2026, 12, 31), 0): ("2026-12-28", "2026-W53"), (date(2026, 12, 31), 6): ("2026-12-27", "2026-W53"), (date(2026, 12, 31), 5): ("2026-12-26", "2026-W53"),
    (date(2027, 1, 2), 0): ("2026-12-28", "2026-W53"), (date(2027, 1, 2), 6): ("2026-12-27", "2026-W53"), (date(2027, 1, 2), 5): ("2027-01-02", "2027-W01"),
    (date(2027, 1, 3), 0): ("2026-12-28", "2026-W53"), (date(2027, 1, 3), 6): ("2027-01-03", "2027-W01"), (date(2027, 1, 3), 5): ("2027-01-02", "2027-W01"),
    (date(2027, 1, 4), 0): ("2027-01-04", "2027-W01"), (date(2027, 1, 4), 6): ("2027-01-03", "2027-W01"), (date(2027, 1, 4), 5): ("2027-01-02", "2027-W01"),
}


async def _week_start(first: int | None) -> None:
    """Save a week start; None leaves the schedule as it is (nothing saved: the Sunday default)."""
    if first is None:
        return
    async with TestSession() as db:
        setting = (await db.scalars(select(PlannerScheduleSetting))).one()
        setting.meta = {**setting.meta, "week_start": first}
        await db.commit()


@pytest.mark.asyncio
@pytest.mark.parametrize("first", [None, 0, 6, 5])  # None: nothing saved, the Sunday default; the others are saved choices
async def test_week_writes_land_in_the_week_the_pages_show(db_client, monkeypatch, first):
    """Every write that names a week (objective, focus, finishing the focus, a stream's pipeline) uses the same start day, zone and label
    as the reads, across the year boundary and for each setting. Noon in Dhaka, so the user zone and the server's UTC give the same day."""
    client, _ = db_client
    await _week_start(first)
    for (day, setting), (start, label) in BOUNDARY.items():
        if setting != (6 if first is None else first):
            continue
        monkeypatch.setattr(vault, "_local_now", lambda day=day: datetime(day.year, day.month, day.day, 6, 0, tzinfo=timezone.utc))
        (await client.get(f"{V}/quarter")).raise_for_status()  # carry the blocks into the quarter holding this day
        shown = (await client.get(f"{V}/objectives")).json()
        assert (shown["week"], shown["period"].split("/")[0]) == (label, start), day
        assert (await client.get(f"{V}/weekly-log")).json()["week"] == label, day
        assert (await client.get(f"{V}/pipelines")).json()["week"] == label, day

        text = f"Objective {day}"
        (await client.put(f"{V}/objectives", json={"stream": "studio", "text": text, "done": False})).raise_for_status()
        item = next(i for i in (await client.get(f"{V}/objectives")).json()["items"] if i["stream"] == "studio")
        assert item["text"] == text and not item["done"], day  # written to the week the page reads

        pipe = await _now_item(client, "studio", f"Focus {day}")
        (await client.put(f"{V}/pipeline/focus", json={"stream": "studio", "line": pipe["line"], "hash": pipe["hash"]})).raise_for_status()
        async with TestSession() as db:
            assert (await db.scalars(select(Task.focus_week).where(Task.text == f"Focus {day}"))).one() == label, day

        (await client.put(f"{V}/pipeline/move", json={"stream": "studio", "line": pipe["line"], "hash": pipe["hash"], "lane": "done"})).raise_for_status()
        item = next(i for i in (await client.get(f"{V}/objectives")).json()["items"] if i["stream"] == "studio")
        assert item["done"], day  # finishing the focus ticked the objective of this very week


@pytest.mark.asyncio
@pytest.mark.parametrize("instant, expected", [
    # 17:59:59 UTC is 23:59:59 on Saturday 2027-01-02 in Dhaka, 18:00:00 UTC is Sunday 00:00:00: each setting moves at its own midnight.
    (datetime(2027, 1, 2, 17, 59, 59, tzinfo=timezone.utc), {0: ("2026-12-28", "2026-W53"), 6: ("2026-12-27", "2026-W53"), 5: ("2027-01-02", "2027-W01")}),
    (datetime(2027, 1, 2, 18, 0, 0, tzinfo=timezone.utc), {0: ("2026-12-28", "2026-W53"), 6: ("2027-01-03", "2027-W01"), 5: ("2027-01-02", "2027-W01")}),
])
async def test_dhaka_midnight_moves_reads_and_writes_together(db_client, monkeypatch, instant, expected):
    client, _ = db_client
    monkeypatch.setattr(vault, "_local_now", lambda: instant)
    (await client.get(f"{V}/quarter")).raise_for_status()
    for first, (start, label) in {None: expected[6], **expected}.items():
        await _week_start(first)
        shown = (await client.get(f"{V}/objectives")).json()
        assert (shown["period"].split("/")[0], shown["week"]) == (start, label), first
        pipe = await _now_item(client, "studio", f"Midnight {first} {instant.second}")
        (await client.put(f"{V}/pipeline/focus", json={"stream": "studio", "line": pipe["line"], "hash": pipe["hash"]})).raise_for_status()
        async with TestSession() as db:
            stored = (await db.scalars(select(Task.focus_week).where(Task.text == f"Midnight {first} {instant.second}"))).one()
        assert stored == label, first


@pytest.mark.asyncio
async def test_vault_week_stays_a_rolling_seven_days_on_a_monday(db_client, monkeypatch):
    """The habits panel looks 1-6 days back: on a Monday /vault/week must still return the last seven days, not the calendar week."""
    client, _ = db_client
    monkeypatch.setattr(vault, "_local_now", lambda: datetime(2026, 12, 7, 6, 0, tzinfo=timezone.utc))  # Monday noon, Dhaka
    for offset in range(7):
        day = date(2026, 12, 7) - timedelta(days=offset)
        (await client.put(f"{V}/day/{day}/mode", json={"mode": "yellow"})).raise_for_status()
    days = [d["date"] for d in (await client.get(f"{V}/week")).json()["days"]]
    assert days == [(date(2026, 12, 1) + timedelta(days=n)).isoformat() for n in range(7)]


@pytest.mark.xfail(strict=True, raises=AssertionError, reason="Weekly log drops carried Now tasks")
@pytest.mark.asyncio
async def test_A05_open_now_task_stays_in_weekly_log(db_client):
    """A task still in Now this week (added last week) is this week's work on Plan, but the weekly log lists open tasks only by
    scheduled_on or added_on inside the week, so it vanishes from the log."""
    client, today = db_client
    item = await _now_item(client, "studio", "Audit: carried now task")
    async with TestSession() as db:
        await db.execute(update(Task).where(Task.text == "Audit: carried now task").values(added_on=today - timedelta(days=8)))
        await db.commit()
    log = (await client.get(f"{V}/weekly-log")).json()
    texts = [e["text"] for d in log["days"] for e in d["entries"]]
    pipes = (await client.get(f"{V}/pipelines")).json()
    now = [i["text"] for s in pipes["streams"] for i in s["items"] if i["lane"] == "now" and not i["done"]]
    assert "Audit: carried now task" in now
    assert "Audit: carried now task" in texts, "Plan Now task missing from this week's log"


@pytest.mark.xfail(strict=True, raises=AssertionError, reason="Multiple routes still write task rows")
@pytest.mark.asyncio
async def test_A06_one_write_path_per_task(db_client):
    """Count the routes that create or edit a task row: a single item model should have one create and one patch."""
    client, _ = db_client
    spec = (await client.get("/openapi.json")).json()
    paths = sorted(f"{m.upper()} {p}" for p, ops in spec["paths"].items() for m in ops if m in ("post", "put", "patch")
                   and any(k in p for k in ("/tasks", "/items", "/pipeline", "/quarter/stream/item", "/objectives", "/capture/tasks")))
    assert len(paths) <= 3, f"{len(paths)} write routes for one task row: {paths}"


@pytest.mark.asyncio
async def test_A07_done_has_one_encoding(db_client):
    """'Done' is stored as Task.done, Task.status, Task.lane=='done', Task.objective_done and done_on. Toggling one route must keep all in step."""
    client, today = db_client
    item = await _now_item(client, "studio", "Audit: done encodings")
    from sqlalchemy import select
    async with TestSession() as db:
        tid = (await db.execute(select(Task.id).where(Task.text == "Audit: done encodings"))).scalar_one()
    res = await client.patch(f"{V}/items/{tid}", json={"status": "done"})
    async with TestSession() as db:
        t = (await db.execute(select(Task).where(Task.id == tid))).scalar_one()
    assert (t.done, t.status, t.lane) == (True, "done", "done"), f"after PATCH status=done: done={t.done} status={t.status} lane={t.lane} (res={getattr(res,'status_code',None)})"
