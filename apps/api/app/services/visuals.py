"""Current working set and bounded historical aggregates for the three planner lenses."""
from datetime import date, datetime, time, timedelta, timezone
from zoneinfo import ZoneInfo

from sqlalchemy import and_, func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.planner import NotebookEntry, PlannerHabit, PlannerHabitCheck, Task
from app.models.vault import VaultBlockVote, VaultDay
from app.services.rules import item_status, week_for


async def visual_data(db: AsyncSession, user_id: int, today: date, week_start: int, zone: ZoneInfo) -> dict:
    start, end, week = week_for(today, week_start)
    recent = today - timedelta(days=13)
    # Current dominoes may be finished. Other finished rows contribute only to aggregates.
    task_row = or_(Task.lane.is_not(None), Task.focus_week.is_(None))
    live = select(Task.id, Task.stream, Task.text, Task.done, Task.status, Task.lane, Task.products, Task.weight,
                  Task.focus_week, Task.objective_text, Task.objective_done, Task.scheduled_on, Task.due_on, Task.start_on,
                  Task.start_min, Task.end_min, Task.target_week, Task.est_minutes, Task.added_on, Task.blocked_by,
                  Task.rollover_count).where(Task.user_id == user_id, Task.archived_at.is_(None), or_(
                      and_(task_row, Task.done.is_(False), Task.status != "skipped"), Task.focus_week == week)).order_by(Task.id)
    notes = (await db.execute(select(NotebookEntry.stream, NotebookEntry.ext_id, NotebookEntry.title, NotebookEntry.is_open)
                              .where(NotebookEntry.user_id == user_id, NotebookEntry.kind == "blocker"))).all()
    closed = {(n.stream, n.ext_id) for n in notes if not n.is_open}
    blockers = [{"stream": n.stream, "title": n.title} for n in notes if n.is_open]
    items, objectives = [], []
    for row in await db.execute(live):
        if row.lane is None and row.focus_week:
            if row.objective_text:
                objectives.append({"id": row.id, "stream": row.stream, "title": row.objective_text, "done": bool(row.objective_done)})
        else:
            item = dict(row._mapping)
            for key in ("objective_text", "objective_done", "text"):
                item.pop(key)
            # As on Plan, clearing a notebook blocker clears its halo. A missing reference
            # stays visible until the user resolves it.
            item["blocked_by"] = [ref for ref in row.blocked_by if (row.stream, ref) not in closed]
            items.append({**item, "title": row.text, "day": row.scheduled_on or row.due_on or row.start_on,
                          "status": item_status(row.done, row.status), "all_day": row.start_min is None})

    finished = select(Task.stream, Task.done_on.label("day"), func.count().label("tasks"),
                      func.sum(func.coalesce(Task.est_minutes, 30)).label("minutes")).where(
        Task.user_id == user_id, Task.done.is_(True), Task.done_on.between(recent, today), task_row).group_by(Task.stream, Task.done_on)
    wins = {(r.stream, r.day): dict(r._mapping) for r in await db.execute(finished)}
    # A log's edited done_on wins. Use the local completion day for timestamp-only rows.
    lower = datetime.combine(recent, time.min, zone).astimezone(timezone.utc)
    upper = datetime.combine(today + timedelta(days=1), time.min, zone).astimezone(timezone.utc)
    timestamps = select(Task.stream, Task.completed_at, Task.est_minutes).where(
        Task.user_id == user_id, Task.done.is_(True), task_row, Task.done_on.is_(None),
        Task.completed_at >= lower, Task.completed_at < upper)
    for r in await db.execute(timestamps):
        stamp = r.completed_at if r.completed_at.tzinfo else r.completed_at.replace(tzinfo=timezone.utc)
        day = stamp.astimezone(zone).date()
        win = wins.setdefault((r.stream, day), {"stream": r.stream, "day": day, "tasks": 0, "minutes": 0})
        win["tasks"] += 1
        win["minutes"] += r.est_minutes or 30
    checks = select(PlannerHabit.stream, PlannerHabit.block, PlannerHabitCheck.day).join(
        PlannerHabitCheck, PlannerHabitCheck.habit_id == PlannerHabit.id).where(
        PlannerHabit.user_id == user_id, PlannerHabitCheck.user_id == user_id, PlannerHabitCheck.day.between(start, today))
    votes = select(VaultDay.date.label("day"), VaultBlockVote.block, VaultBlockVote.stars).join(
        VaultBlockVote, VaultBlockVote.vault_day_id == VaultDay.id).where(
        VaultDay.user_id == user_id, VaultDay.date.between(start, today))
    return {"today": today, "start": start, "end": end, "week": week, "items": items, "objectives": objectives,
            "wins": list(wins.values()), "blockers": blockers,
            "checks": (await db.execute(checks)).mappings().all(), "votes": (await db.execute(votes)).mappings().all()}
