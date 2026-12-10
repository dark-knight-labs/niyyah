"""Database read path: the data the vault notes hold, for one user, in the dict shapes the vault parsers return.

`line` carries the row id and `hash` is empty; the frontend moves to ids in phase 3.
"""
from datetime import date, datetime, timezone

from sqlalchemy import func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.planner import (
    Goal, LogEntry, NotebookEntry, PlannerCalendarFeed, PlannerHabit, Quarter, QuarterStream, PlannerScheduleBlock, PlannerScheduleSetting, Task,
)
from app.services.rules import configured_week_start
from app.services.rules import (
    MAX_GOALS, STALE_DAYS, URL, Stream, checklist_from_text, checklist_progress, line_hash, quarter_for, weekly_streams,
)


async def _all(db: AsyncSession, stmt) -> list:
    return list((await db.execute(stmt)).scalars().all())


def _iso(value: date | None) -> str | None:
    return value.isoformat() if value else None


def _stream(row: QuarterStream) -> Stream:
    return Stream(id=row.slug, name=row.name, color=row.color, icon=row.icon, slot=row.slot, weekly=row.weekly,
                  goal=row.has_pipeline, status=row.status)


async def streams_for(db: AsyncSession, user_id: int, today: date) -> list[Stream]:
    """The streams of today's quarter. A new account has none until it adds some: the owner's built-in streams are never lent out."""
    rows = await _all(db, select(QuarterStream).where(
        QuarterStream.user_id == user_id, QuarterStream.quarter == quarter_for(today)).order_by(QuarterStream.position))
    return [_stream(r) for r in rows]


def _kept(include_archived_done: bool):
    """Active views hide every archived row; a report (`include_archived_done`) keeps archived wins, never archived open rows."""
    return or_(Task.done.is_(True), Task.archived_at.is_(None)) if include_archived_done else Task.archived_at.is_(None)


async def day_tasks(db: AsyncSession, user_id: int, day: date, include_archived_done: bool = False) -> list[dict]:
    rows = await _all(db, select(Task).where(
        Task.user_id == user_id, _kept(include_archived_done), or_(Task.due_on == day, Task.scheduled_on == day, Task.start_on == day))
        .order_by(func.coalesce(Task.source_path, ""), Task.position))
    return [{"path": r.source_path or "", "line": r.id, "hash": "", "text": r.text, "done": r.done, "stream": r.stream, "products": list(r.products or []), "description": r.description or ""} for r in rows]


async def day_log(db: AsyncSession, user_id: int, day: date) -> list[dict]:
    rows = await _all(db, select(LogEntry).where(LogEntry.user_id == user_id, LogEntry.day == day).order_by(LogEntry.position))
    return [{"index": r.position, "hash": line_hash(r.text), "text": r.text} for r in rows]


async def goals(db: AsyncSession, user_id: int) -> list[dict]:
    rows = await _all(db, select(Goal).where(Goal.user_id == user_id).order_by(Goal.position))
    return [{"title": r.title, "value": r.value, "caption": r.caption, "checklist": list(r.checklist or []),
             "progress": checklist_progress(r.checklist or []) if r.checklist else r.progress} for r in rows][:MAX_GOALS]


async def quarter_data(db: AsyncSession, user_id: int, label: str) -> dict | None:
    """What parse_quarter returns for the note, or None when this quarter was never imported or created."""
    quarter = (await db.execute(select(Quarter).where(Quarter.user_id == user_id, Quarter.label == label))).scalar_one_or_none()
    if quarter is None:
        return None
    rows = await _all(db, select(QuarterStream).where(
        QuarterStream.user_id == user_id, QuarterStream.quarter == label, QuarterStream.in_note.is_(True)).order_by(QuarterStream.position))
    return {
        "quarter": label, "starts": _iso(quarter.starts), "ends": _iso(quarter.ends),
        "objective": quarter.objective, "objective_ar": quarter.objective_ar,
        "streams": [{"stream": r.slug, "info": _stream(r), "goal": r.goal, "status": r.status,
                     "goal_checklist": list(r.goal_checklist or checklist_from_text(r.goal)),
                     "checkpoints": [{**c, "checklist": c.get("checklist") or checklist_from_text(c.get("text", ""))}
                                     for c in r.checkpoints or []]} for r in rows],
    }


async def week_objectives(db: AsyncSession, user_id: int, week: str, streams: list[Stream]) -> list[dict]:
    """One {stream, text, done, checkpoint} per weekly stream, empty where nothing is stored (as parse_objectives does)."""
    stored = {r.stream: r for r in await _all(db, select(Task).where(
        Task.user_id == user_id, Task.focus_week == week, Task.objective_text.is_not(None), Task.archived_at.is_(None)))}
    out = []
    for s in weekly_streams(streams):
        r = stored.get(s.id)
        out.append({"stream": s.id, "text": r.objective_text, "done": bool(r.objective_done), "checkpoint": r.focus_checkpoint} if r
                   else {"stream": s.id, "text": "", "done": False, "checkpoint": None})
    return out


async def pipeline_items(db: AsyncSession, user_id: int, today: date, include_archived_done: bool = False) -> dict[str, list[dict]]:
    rows = await _all(db, select(Task).where(Task.user_id == user_id, Task.lane.is_not(None), _kept(include_archived_done))
                      .order_by(Task.lane_position, Task.id))
    out: dict[str, list[dict]] = {}
    for r in rows:
        age = (today - r.added_on).days if r.added_on else 0
        out.setdefault(r.stream, []).append({
            "products": list(r.products or []), "product": (r.products or [None])[0], "line": r.id, "hash": "", "text": r.text, "lane": r.lane, "checkpoint": r.checkpoint,
            "added": _iso(r.added_on), "done_on": _iso(r.done_on), "focus": r.focus_week, "done": r.done, "age_days": age,
            "description": r.description or "", "blocked_by": list(r.blocked_by or []),
            "stale": r.lane in ("next", "backlog") and r.checkpoint is None and age >= STALE_DAYS,
            "goal_ref": r.goal_ref, "label_month": r.label_month, "label_date": _iso(r.label_date),
        })
    return out


def _utc(value: datetime | None) -> datetime | None:
    """A stored moment as UTC with a zone (SQLite hands back naive values), as planner_items.utc."""
    if value is None:
        return None
    return value.replace(tzinfo=timezone.utc) if value.tzinfo is None else value.astimezone(timezone.utc)


async def with_subtasks(db: AsyncSession, user_id: int, items_by_stream: dict[str, list[dict]]) -> dict[str, list[dict]]:
    """Each lane item dict gains `subtasks` (its checklist length), for the Make it a habit confirmation, and the capture extras
    (link, deadline_at, tracked_seconds, timer_started_at) for the Plan cards. Kept out of pipeline_items so the item dicts the
    older views compare against stay as they were."""
    rows = {r.id: r for r in await _all(db, select(Task).where(Task.user_id == user_id, Task.lane.is_not(None)))}
    for items in items_by_stream.values():
        for it in items:
            r = rows.get(it["line"])
            it["subtasks"] = len(r.checklist or []) if r else 0
            it["link"] = r.link if r else None
            it["deadline_at"] = _utc(r.deadline_at) if r else None
            it["tracked_seconds"] = (r.tracked_seconds or 0) if r else 0
            it["timer_started_at"] = _utc(r.timer_started_at) if r else None
    return items_by_stream


async def ended_goals(db: AsyncSession, user_id: int, today: date, items_by_stream: dict[str, list[dict]]) -> dict[str, list[dict]]:
    """Per stream, the goal lines of earlier quarters that its items or habits are nested under (the current quarter's are in the quarter)."""
    label = quarter_for(today)
    wanted = {s: {i["goal_ref"] for i in items if i["goal_ref"]} for s, items in items_by_stream.items()}
    for stream, ref in (await db.execute(select(PlannerHabit.stream, PlannerHabit.goal_ref).where(
            PlannerHabit.user_id == user_id, PlannerHabit.goal_ref.is_not(None), PlannerHabit.stream.is_not(None)))).all():
        wanted.setdefault(stream, set()).add(ref)
    wanted = {s: refs for s, refs in wanted.items() if refs}
    if not wanted:
        return {}
    rows = await _all(db, select(QuarterStream).where(
        QuarterStream.user_id == user_id, QuarterStream.slug.in_(list(wanted))).order_by(QuarterStream.quarter.desc()))
    now = {(r.slug, g["id"]) for r in rows if r.quarter == label for g in r.goal_checklist or checklist_from_text(r.goal)}
    out: dict[str, list[dict]] = {}
    for r in rows:
        if r.quarter >= label:
            continue
        for g in r.goal_checklist or checklist_from_text(r.goal):
            if g["id"] in wanted[r.slug] and (r.slug, g["id"]) not in now and all(e["id"] != g["id"] for e in out.get(r.slug, [])):
                out.setdefault(r.slug, []).append({"id": g["id"], "text": g["text"], "quarter": r.quarter})
    return out


async def notebook_entries(db: AsyncSession, user_id: int) -> dict[str, list[dict]]:
    rows = await _all(db, select(NotebookEntry).where(NotebookEntry.user_id == user_id).order_by(NotebookEntry.position))
    out: dict[str, list[dict]] = {}
    for r in rows:
        url = URL.search(r.body)
        out.setdefault(r.stream, []).append({
            "line": r.id, "id": r.ext_id, "hash": "", "kind": r.kind, "title": r.title, "date": r.entry_date, "body": r.body,
            "open": r.is_open if r.kind == "blocker" else None, "url": url.group(0) if url else None,
        })
    return out


async def week_start_of(db: AsyncSession, user_id: int) -> int:
    """The day this user's weeks start on (Monday=0), from their schedule; Sunday when none is saved."""
    return configured_week_start(await db.scalar(select(PlannerScheduleSetting.meta).where(PlannerScheduleSetting.user_id == user_id)) or {})


async def schedule(db: AsyncSession, user_id: int) -> dict | None:
    setting = (await db.execute(select(PlannerScheduleSetting).where(PlannerScheduleSetting.user_id == user_id))).scalar_one_or_none()
    if setting is None:
        return None
    rows = await _all(db, select(PlannerScheduleBlock).where(PlannerScheduleBlock.user_id == user_id).order_by(PlannerScheduleBlock.position))
    days: dict[str, list[dict]] = {}
    for r in rows:
        days.setdefault(r.day_type, []).append({"block": r.block, "start": r.start, "end": r.end, "what": r.what, "stream": r.stream})
    return {"meta": {"weekend_days": ["sat", "sun"], **setting.meta}, "days": days, "errors": []}


async def calendar_feeds(db: AsyncSession, user_id: int) -> list[dict]:
    rows = await _all(db, select(PlannerCalendarFeed).where(PlannerCalendarFeed.user_id == user_id).order_by(PlannerCalendarFeed.position))
    return [{"name": r.name, "url": r.url, "color": r.color, "email": r.email} for r in rows]
