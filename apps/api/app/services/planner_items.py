"""Items: the user's own tasks and the calendar events they annotated, read over a range of days and written by one set of rules.

An own item is a planner_tasks row. A time (start_min/end_min) belongs to its `scheduled_on` date only: a task that also
has a due or start date shows on those days too, all day. A calendar event's title and time always come from its feed;
the user's additions live in planner_event_overlays, matched by event key. Writes flush; the caller commits.
"""
from datetime import date, datetime, timedelta, timezone

from sqlalchemy import and_, func, or_, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.planner import EventOverlay, Task
from app.services import log_tags, planner_store, planner_work
from app.services.planner_day import _known_stream, _label, _task_fields, set_status, slot_on_day
from app.services.rules import (
    HASHTAG, MAX_DESCRIPTION_CHARS, clean_minutes, clean_status, clean_subtasks, clean_weight, item_status, item_tags, week_for,
)

# An item a login made from the Plan page's weekly log (`in_log`) carries this origin, so the log lists it even with no stream ("Unfiled").
LOG_ORIGIN = "weekly-log"
MAX_RANGE_DAYS = 14
MAX_KEY_CHARS = 400
MAX_ORPHAN_LOOKUPS = 10  # Calendar API lookups per read for overlays the range did not show

# Run after every rollout, rollback or roll-forward: older code writes only `done`, so `status` is made to agree (`done` wins).
RECONCILE_SQL = ("UPDATE planner_tasks SET status = CASE WHEN done THEN 'done' WHEN status = 'done' THEN 'open' ELSE status END "
                 "WHERE done <> (status = 'done')")


class ItemNotFound(LookupError):
    """No such item for this user (another user's item is reported the same way)."""


MAX_ESTIMATE_MIN = 1440
MAX_BATCH = 200  # ids per batch or reorder call
MAX_ARCHIVE_PAGE = 200
MAX_ROLLOVERS = 32767  # rollover_count is a SmallInteger
MAX_DAY_POSITION = 2_147_483_647
BATCH_ACTIONS = ("archive", "restore", "move_today", "move_week", "done", "skip")


def _now() -> datetime:
    return datetime.now(timezone.utc)


def week_bounds(label: str, week_start: int) -> tuple[date, date, str]:
    """First day, last day and label of a week label ('2026-W50') under the user's week start. ValueError when it is not one."""
    try:
        year, number = int(label[:4]), int(label[6:])
        if len(label) != 8 or label[4:6] != "-W" or not 2000 <= year <= 2100:
            raise ValueError
        tuesday = date.fromisocalendar(year, number, 2)  # week_for names a configured week by the ISO week of its Tuesday
    except (ValueError, IndexError, TypeError):
        raise ValueError("week must look like 2026-W50, in the years 2000 to 2100")
    return week_for(tuesday, week_start)


def clean_week(label: str | None) -> str | None:
    if label is None:
        return None
    week_bounds(label, 0)  # the label itself does not depend on the week start
    return label


def clean_estimate(minutes: int | None) -> int | None:
    if minutes is None:
        return None
    if type(minutes) is not int or not 1 <= minutes <= MAX_ESTIMATE_MIN:
        raise ValueError(f"est_minutes must be 1-{MAX_ESTIMATE_MIN}")
    return minutes


def escape_like(text: str) -> str:
    """A user's search text as a LIKE pattern body: its own %, _ and backslash match themselves (used with escape='\\')."""
    return text.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")


def _iso(value: date | None) -> str | None:
    return value.isoformat() if value else None


def utc(value: datetime | None) -> datetime | None:
    """A stored moment as UTC with a zone (SQLite hands back naive values; Postgres aware ones)."""
    if value is None:
        return None
    return value.replace(tzinfo=timezone.utc) if value.tzinfo is None else value.astimezone(timezone.utc)


def set_extras(task: Task, fields: dict) -> None:
    """Apply the capture extras that were sent (link, deadline_at, tracked_seconds, timer_started_at); the others stay."""
    for name in ("link", "deadline_at", "tracked_seconds", "timer_started_at"):
        if name in fields:
            setattr(task, name, fields[name])


def task_item(task: Task, day: date | None) -> dict:
    """A task as an item on `day`; its time shows only on its scheduled date."""
    timed = task.start_min is not None and task.scheduled_on is not None and task.scheduled_on == day
    return {
        "kind": "task", "id": task.id, "key": None, "day": _iso(day), "title": task.text,
        "status": item_status(task.done, task.status), "done": task.done, "weight": task.weight, "stream": task.stream,
        "products": list(task.products or []), "description": task.description or "", "checklist": list(task.checklist or []),
        "all_day": not timed, "start_min": task.start_min if timed else None, "end_min": task.end_min if timed else None,
        "due_on": _iso(task.due_on), "scheduled_on": _iso(task.scheduled_on), "start_on": _iso(task.start_on),
        "path": task.source_path or "",
        "link": task.link, "deadline_at": utc(task.deadline_at), "tracked_seconds": task.tracked_seconds or 0,
        "timer_started_at": utc(task.timer_started_at),
        "lane": task.lane, "focus_week": task.focus_week, "checkpoint": task.checkpoint, "parent_id": task.parent_id,
        "archived_at": utc(task.archived_at), "target_week": task.target_week, "est_minutes": task.est_minutes,
        "completed_at": utc(task.completed_at), "rollover_count": task.rollover_count or 0, "day_position": task.day_position,
        "done_on": _iso(task.done_on),
    }


def _home_day(task: Task) -> date | None:
    return task.scheduled_on or task.due_on or task.start_on


def written_task(task: Task) -> dict:
    return task_item(task, _home_day(task))


def overlay_fields(overlay: EventOverlay | None) -> dict:
    """The annotation an event carries; defaults when it has none."""
    if overlay is None:
        return {"annotated": False, "status": "open", "done": False, "weight": 0, "stream": None, "products": [], "description": "", "checklist": []}
    return {"annotated": True, "status": item_status(overlay.status == "done", overlay.status), "done": overlay.status == "done", "weight": overlay.weight, "stream": overlay.stream,
            "products": list(overlay.products or []), "description": overlay.description or "", "checklist": list(overlay.checklist or [])}


def overlay_out(overlay: EventOverlay) -> dict:
    return {"key": overlay.event_key, "calendar": overlay.source_calendar, "title": overlay.title, "day": _iso(overlay.day),
            **overlay_fields(overlay)}


def event_item(event: dict, overlay: EventOverlay | None) -> dict:
    return {
        "kind": "event", "id": None, "key": event["key"], "day": event["day"].isoformat(), "title": event["title"],
        "event_id": event["id"], "uid": event["uid"], "instance": event["instance"], "calendar": event["calendar"],
        "color": event["color"], "location": event["location"], "meeting_url": event["meeting_url"],
        "all_day": event["all_day"], "start_min": event["start_min"], "end_min": event["end_min"], **overlay_fields(overlay),
    }


def check_range(first: date, last: date) -> None:
    if last < first:
        raise ValueError("`to` must not be before `from`")
    if (last - first).days + 1 > MAX_RANGE_DAYS:
        raise ValueError(f"at most {MAX_RANGE_DAYS} days at a time")


async def tasks_in_range(db: AsyncSession, user_id: int, first: date, last: date) -> list[dict]:
    """Own items per day: a task shows on each of its due, scheduled and start dates that fall in the range."""
    inside = lambda col: and_(col >= first, col <= last)  # noqa: E731
    rows = (await db.execute(select(Task).where(Task.user_id == user_id, Task.archived_at.is_(None),
                                                or_(inside(Task.due_on), inside(Task.scheduled_on), inside(Task.start_on)))
                             .order_by(Task.day_position.is_(None), Task.day_position, func.coalesce(Task.source_path, ""), Task.position, Task.id))
            ).scalars().all()
    out = []
    for task in rows:
        for day in sorted({d for d in (task.due_on, task.scheduled_on, task.start_on) if d is not None and first <= d <= last}):
            out.append(task_item(task, day))
    return out


async def overlays_for(db: AsyncSession, user_id: int) -> list[EventOverlay]:
    return list((await db.execute(select(EventOverlay).where(EventOverlay.user_id == user_id).order_by(EventOverlay.id))).scalars().all())


MAX_OVERDUE = 200


async def overdue_tasks(db: AsyncSession, user_id: int, before: date) -> list[dict]:
    """Unfinished own items from before `before` (the rollover list): open, not done, not in the Done lane, with text, oldest first.
    An item is from its scheduled date, or, with none, from its due date (a dated import such as an Obsidian 📅 task): rescheduling
    it to today or later takes it off the list and keeps the due date. Each shows once, on that date. Week objectives with no item
    are not items and never show."""
    home = func.coalesce(Task.scheduled_on, Task.due_on)
    rows = (await db.execute(select(Task).where(
        Task.user_id == user_id, Task.archived_at.is_(None), home.is_not(None), home < before, Task.done.is_(False), Task.status == "open",
        or_(Task.lane.is_(None), Task.lane != "done"), func.trim(Task.text) != "",
    ).order_by(home, Task.position, Task.id).limit(MAX_OVERDUE))).scalars().all()
    return [task_item(t, t.scheduled_on or t.due_on) for t in rows if not planner_work.is_objective_only(t)]


async def week_items(db: AsyncSession, user_id: int, week: str, week_start: int) -> list[dict]:
    """One week's own items: the unarchived weekly bucket (`target_week`, no day needed, stream or not), the unarchived items scheduled
    on one of the week's seven days (under the user's week start), and every item finished inside the week (`done_on`), archived
    or not, so a Sweep never erases the week's done marks. An open archived item never shows. Each shows once. Open first."""
    first, last, label = week_bounds(week, week_start)
    rows = (await db.execute(select(Task).where(
        Task.user_id == user_id, func.trim(Task.text) != "",
        or_(and_(Task.archived_at.is_(None), or_(Task.target_week == label, and_(Task.scheduled_on >= first, Task.scheduled_on <= last))),
            and_(Task.done.is_(True), Task.done_on >= first, Task.done_on <= last)),
    ).order_by(Task.done, func.coalesce(Task.day_position, Task.position), Task.id).limit(MAX_OVERDUE))).scalars().all()
    return [task_item(t, t.scheduled_on) for t in rows if not planner_work.is_objective_only(t)]


def key_uid(key: str) -> str | None:
    """The UID a key was made from; None for a no-UID key (`t|...`)."""
    if key.startswith("t|"):
        return None
    uid, sep, instance = key.rpartition("|")
    return uid if sep and instance[:8].isdigit() else key


def orphan_candidates(overlays: list[EventOverlay], seen: set[str], errors: list[str], uids: set[str], first: date, last: date,
                      feed_count: int) -> tuple[list[EventOverlay], list[EventOverlay]]:
    """(orphans, to_check). An overlay is only in question when there are feeds and every one was read, it was last seen in
    the range and its key did not show. A UID a feed still holds (the event moved, or another occurrence shows) is not an
    orphan; one no read feed holds goes to `to_check` (the caller asks Google, if one is connected) or is an orphan."""
    if errors or not feed_count:
        return [], []
    orphans, to_check = [], []
    for overlay in overlays:
        if overlay.event_key in seen or overlay.day is None or not first <= overlay.day <= last:
            continue
        uid = key_uid(overlay.event_key)
        if uid is None:
            orphans.append(overlay)
        elif uid not in uids:
            to_check.append(overlay)
    return orphans, to_check


# --- Writes -------------------------------------------------------------------------------------------------------

async def _own_task(db: AsyncSession, user_id: int, task_id: int) -> Task:
    task = (await db.execute(select(Task).where(Task.user_id == user_id, Task.id == task_id))).scalar_one_or_none()
    if task is None or planner_work.is_objective_only(task):  # a week objective with no item is not an item
        raise ItemNotFound("no such item")
    return task


def _description(text: str) -> str:
    if len(text) > MAX_DESCRIPTION_CHARS:
        raise ValueError(f"description is longer than {MAX_DESCRIPTION_CHARS} characters")
    return text.strip()


async def _annotate(db: AsyncSession, user_id: int, row, fields: dict, text_tags: list[str] | None = None) -> None:
    """Fields shared by tasks and overlays: weight, stream, tags (a list and #words in the notes), notes, sub-tasks."""
    if "weight" in fields:
        row.weight = clean_weight(fields["weight"])
    if "stream" in fields:
        row.stream = await _known_stream(db, user_id, fields["stream"])
    if "description" in fields:
        row.description = _description(fields["description"] or "")
    if "checklist" in fields:
        row.checklist = clean_subtasks(fields["checklist"])
    if "products" in fields or "description" in fields or text_tags:
        listed = fields["products"] if "products" in fields else list(row.products or [])
        noted = HASHTAG.findall(fields["description"] or "") if "description" in fields else []
        row.products = item_tags(listed or [], text_tags or [], noted)


def _set_time(task: Task, fields: dict) -> None:
    if "start_min" in fields or "end_min" in fields:
        task.start_min, task.end_min = clean_minutes(fields.get("start_min"), fields.get("end_min"))
    if task.start_min is not None and task.scheduled_on is None:
        raise ValueError("a time needs a scheduled day: send `day` too")


async def _set_parent(db: AsyncSession, task: Task, parent_id: int | None) -> None:
    """Link an item as a piece of another (a domino and its pieces): one level, same user, never itself."""
    if parent_id is None:
        task.parent_id = None
        return
    if task.id is not None and parent_id == task.id:
        raise ValueError("an item cannot be its own piece")
    parent = (await db.execute(select(Task).where(Task.user_id == task.user_id, Task.id == parent_id))).scalar_one_or_none()
    if parent is None or planner_work.is_objective_only(parent):
        raise ValueError("no such parent item")
    if parent.parent_id is not None:
        raise ValueError("a piece cannot have pieces of its own")
    if task.id is not None and (await db.execute(select(func.count(Task.id)).where(Task.parent_id == task.id))).scalar():
        raise ValueError("an item that has pieces cannot become a piece")
    task.parent_id = parent.id


async def _log_fields(db: AsyncSession, user_id: int, text: str | None, fields: dict, had_stream: str | None,
                      had_products: list[str] | None) -> tuple[str | None, dict]:
    """The weekly log's create/edit rules for stream, products and #tags. Returns (text to store or None when unchanged, fields to apply).

    The stream is the one sent, else the item's own (`had_stream`; None for a new item), else, for an entry with no stream, the single
    live stream that a #slug in the text belongs to. Products are the ones sent (each must be a product of the stream: 422) plus the
    resolved #slugs; changing the stream keeps only the products the new stream has, and none under no stream. A stream of `""` is none."""
    fields = dict(fields)
    stream = fields["stream"] if "stream" in fields else had_stream
    stream = await _known_stream(db, user_id, stream or None)
    label, found = text, []
    if text is not None:
        label, resolved, found = await log_tags.resolve(db, user_id, text, stream)
        if resolved != stream:
            stream = await _known_stream(db, user_id, resolved)
        _label(label)  # 1-300 characters, whatever the text left after the tags came out
    changed_stream = stream != had_stream
    if "products" in fields:
        picked = await log_tags.explicit(db, user_id, stream, list(fields["products"] or []), None if changed_stream else had_products)
    elif had_products is None:  # a new item
        picked = []
    elif changed_stream:
        picked = await log_tags.keep_for(db, user_id, stream, had_products)
    else:
        picked = had_products
    products = log_tags.merge(picked, found)
    if changed_stream or "stream" in fields:
        fields["stream"] = stream
    if "products" in fields or products != (had_products or []):
        fields["products"] = products
    if text is not None:
        fields["text"] = label
    return label, fields


async def create_item(db: AsyncSession, user_id: int, day: date | None, fields: dict, today: date, *, week_start: int) -> Task:
    """A new own item scheduled on `day`, an undated pipeline item in `lane`, or a weekly item (`target_week`, stream optional).
    `#word`s in its text become tags. No time = all day."""
    lane = fields.get("lane")
    week = clean_week(fields.get("target_week"))
    if week is not None and (day is not None or lane is not None):
        raise ValueError("a weekly item has no `day` or `lane`: send only `target_week`")
    if week is None and (day is None) == (lane is None):
        raise ValueError("send exactly one of `day` and `lane`")
    estimate = clean_estimate(fields.get("est_minutes"))
    if week is not None:
        label, tags = _task_fields(fields["text"])
        top = (await db.execute(select(func.max(Task.position)).where(Task.user_id == user_id))).scalar()
        task = Task(user_id=user_id, text=label, products=[], done=False, status="open", weight=0, checklist=[], description="",
                    target_week=week, position=0 if top is None else top + 1)
        _set_time(task, fields)  # a time needs a day: refused
        await _annotate(db, user_id, task, fields, tags)
        if fields.get("status"):
            set_status(task, fields["status"], today)
        db.add(task)
    elif lane is not None:
        task = await _create_planning(db, user_id, lane, fields, today, week_start=week_start)
    else:
        if fields.get("in_log"):  # the weekly log's own text: #slug names a product of the stream (see log_tags), other #words stay text
            label, fields = await _log_fields(db, user_id, fields["text"], fields, None, None)
            tags: list[str] = []
        else:
            label, tags = _task_fields(fields["text"])
        top = (await db.execute(select(func.max(Task.position)).where(Task.user_id == user_id))).scalar()
        task = Task(user_id=user_id, text=label, products=[], done=False, status="open", scheduled_on=day, weight=0, checklist=[],
                    description="", source_path=f"Calendar/Daily/{day.isoformat()}.md", position=0 if top is None else top + 1)
        _set_time(task, fields)
        await _annotate(db, user_id, task, fields, tags)
        if fields.get("status"):
            set_status(task, fields["status"], today)
        if fields.get("in_log"):
            task.origin = LOG_ORIGIN
        db.add(task)
    set_extras(task, fields)
    task.added_on = task.added_on or today
    task.est_minutes = estimate
    if fields.get("day_position") is not None:
        task.day_position = fields["day_position"]
    if task.done:
        task.completed_at = _now()
    await db.flush()
    if fields.get("parent_id") is not None:
        await _set_parent(db, task, fields["parent_id"])
        await db.flush()
    return task


async def _create_planning(db: AsyncSession, user_id: int, lane: str, fields: dict, today: date, *, week_start: int) -> Task:
    """An undated item in a stream's pipeline lane: the same row the pipeline page shows, cleaned as pipeline items are."""
    stream = fields.get("stream")
    if lane not in ("now", "next", "backlog"):
        raise ValueError(f"cannot add to lane '{lane}'")
    if stream is None:
        raise ValueError("an item in a lane needs a stream")
    if stream not in await planner_work.pipeline_streams(db, user_id, today):
        raise ValueError(f"unknown stream '{stream}'")
    if fields.get("status") not in (None, "open", "done"):
        raise ValueError("a new pipeline item can only be open or done")
    task = (await planner_work.add_rows(db, user_id, stream, [fields["text"]], lane, today))[0]
    _set_time(task, fields)
    await _annotate(db, user_id, task, {k: v for k, v in fields.items() if k != "stream"}, list(task.products or []))
    if fields.get("status") == "done":  # born done (a capture client that already finished it): the pipeline's own tick
        await planner_work.set_row_done(db, user_id, task, True, today, week_start=week_start)
    return task


async def _set_lane(db: AsyncSession, user_id: int, task: Task, lane: str | None, fields: dict, today: date, *, week_start: int) -> None:
    """`lane` on an edit. A lane (now / next / backlog) takes the item off the calendar into that lane of its stream's pipeline: its
    scheduled, due and start dates and its time are cleared (This week / Next / Someday). A lane sent with a `day` keeps it in the lane
    and schedules it on that day (with `start_min`/`end_min` if sent): how an Undo puts back a dated pipeline item. `null` takes a
    pipeline item back out of the pipeline onto the `day` sent with it. Open items only; this week's small domino stays a pipeline item."""
    if lane is not None:
        if lane not in ("now", "next", "backlog"):
            raise ValueError(f"cannot move to lane '{lane}'")
        if task.done or task.status != "open":
            raise ValueError("only an open item can move to a lane")
        stream = fields["stream"] if "stream" in fields else task.stream
        if stream is None:
            raise ValueError("an item in a lane needs a stream")
        if stream not in await planner_work.pipeline_streams(db, user_id, today):
            raise ValueError(f"unknown stream '{stream}'")
        if planner_work.is_planning(task):
            if "stream" in fields and stream != task.stream:
                await planner_work.set_row_stream(db, user_id, task, stream, today)
            if task.lane != lane:
                streams = await planner_store.streams_for(db, user_id, today)
                await planner_work.move_and_tick(db, user_id, task, lane, today, streams, week_start=week_start)
        else:
            task.stream = stream
            task.lane = lane
            task.lane_position = await planner_work.next_position(db, user_id, stream)
            task.added_on = task.added_on or today
        fields.pop("stream", None)
        if fields.get("day") is not None:  # kept on a day: the caller's `day` (and time) code below schedules it
            return
        task.scheduled_on = task.due_on = task.start_on = None
        task.start_min = task.end_min = None
        return
    if not planner_work.is_planning(task):
        return
    if fields.get("day") is None:
        raise ValueError("taking an item out of its lane needs a `day`")
    if task.focus_week is not None:
        raise ValueError("this week's small domino stays in its lane")
    if task.done:
        raise ValueError("a finished pipeline item stays in Done")
    task.lane = None
    task.lane_position = None
    if task.source_path is None:
        top = (await db.execute(select(func.max(Task.position)).where(Task.user_id == user_id))).scalar()
        task.source_path = f"Calendar/Daily/{fields['day'].isoformat()}.md"
        task.position = 0 if top is None else top + 1


async def update_item(db: AsyncSession, user_id: int, task_id: int, fields: dict, today: date, *, week_start: int) -> Task:
    """Change the fields sent. `day` reschedules (scheduled_on; due and start dates stay); a time needs a scheduled day.
    `lane` moves the item into a pipeline lane, undated, or (null, with `day`) back out of it (see _set_lane).

    A pipeline item (an item with a lane) keeps the pipeline's rules: done goes to the Done lane and back to Now (a small
    domino's objective follows), a stream must have a pipeline this quarter, a rename keeps its tags and checkpoint."""
    fields = dict(fields)
    objective_week = fields.pop("objective_week", None)
    if objective_week is None:
        task = await _own_task(db, user_id, task_id)
    else:
        # Only this explicit operation can materialize an objective-only holder. Lock and verify
        # its identity before detaching the marker, so a stale inspector cannot move a newer domino.
        task = await db.scalar(select(Task).where(Task.user_id == user_id, Task.id == task_id,
                               Task.focus_week == objective_week, Task.lane.is_(None),
                               Task.archived_at.is_(None)).with_for_update())
        if task is None or objective_week != week_for(today, week_start)[2]:
            raise ItemNotFound("that weekly objective changed")
        if fields == {"day": today} and not task.done:
            await planner_work.clear_focus(db, task)  # retain the week's intention; this row becomes its dated task
        elif fields == {"archived": True}:
            task.focus_week = task.objective_text = task.objective_done = task.focus_checkpoint = None
        else:
            raise ValueError("a weekly objective can be pulled to today or archived")
    was_done, was_open, old_day = task.done, task.status == "open" and not task.done, task.scheduled_on
    archived = fields.pop("archived", None)
    week_sent = "target_week" in fields
    week = clean_week(fields.pop("target_week", None))
    if week is not None and (fields.get("day") is not None or fields.get("lane") is not None):
        raise ValueError("an item is on a day, in a lane or in the week's bucket: send `target_week` without `day` or `lane`")
    if week is not None and planner_work.is_planning(task) and "lane" not in fields:
        raise ValueError("a pipeline item moves to this week with `lane`")
    if "lane" in fields:
        to_lane = fields.pop("lane")
        await _set_lane(db, user_id, task, to_lane, fields, today, week_start=week_start)
        if to_lane is not None and not week_sent:
            task.target_week = None  # in a pipeline lane now, not the weekly bucket
    planning = planner_work.is_planning(task)
    left_stream = "stream" in fields and fields["stream"] is None and task.stream is not None
    if fields.get("done_on") is not None and not (task.done or fields.get("status") == "done"):
        raise ValueError("done_on needs a finished item")
    if planning and fields.get("status") == "skipped":
        raise ValueError("a pipeline item cannot be skipped: move it to a lane instead")
    text_tags = None
    if fields.get("in_log") and not planning:  # an edit from the weekly log: #slug tags and the stream/products pick are checked together
        label, fields = await _log_fields(db, user_id, fields.get("text"), fields, task.stream, list(task.products or []))
        if label is not None:
            task.text = label
    elif "text" in fields:
        if planning:
            planner_work.set_text_row(task, fields["text"], today)
        else:
            task.text, text_tags = _task_fields(fields["text"])
    if fields.get("day") is not None:
        task.scheduled_on = fields["day"]
        await slot_on_day(db, task, fields["day"])
        if was_open and old_day is not None and old_day < today <= fields["day"]:
            task.rollover_count = min((task.rollover_count or 0) + 1, MAX_ROLLOVERS)  # carried forward from an earlier day
        if not week_sent:
            task.target_week = None  # on a day now: out of the weekly bucket
    if week_sent:
        task.target_week = week
        if week is not None and fields.get("day") is None:  # into the weekly bucket: off the calendar, no time
            task.scheduled_on = task.due_on = task.start_on = None
            task.start_min = task.end_min = None
    _set_time(task, fields)
    if "est_minutes" in fields:
        task.est_minutes = clean_estimate(fields["est_minutes"])
    if "day_position" in fields:
        position = fields["day_position"]
        if position is not None and (type(position) is not int or not 0 <= position <= MAX_DAY_POSITION):
            raise ValueError(f"day_position must be 0-{MAX_DAY_POSITION}")
        task.day_position = position
    if planning and "stream" in fields:
        await planner_work.set_row_stream(db, user_id, task, fields["stream"], today)
        fields = {k: v for k, v in fields.items() if k != "stream"}
    await _annotate(db, user_id, task, fields, text_tags)
    set_extras(task, fields)
    if "status" in fields:
        if planning:
            await planner_work.set_row_done(db, user_id, task, fields["status"] == "done", today, week_start=week_start)
        else:
            set_status(task, fields["status"], today)
    if fields.get("done_on") is not None:  # after the status: finishing stamps today, the log's own day wins
        task.done_on = fields["done_on"]
    if left_stream and not planning and task.origin is None:  # taken out of its stream from the weekly log: it stays there, as Unfiled
        task.origin = LOG_ORIGIN
    if "parent_id" in fields:
        await _set_parent(db, task, fields["parent_id"])
    if task.done and not was_done:
        task.completed_at = _now()
    elif not task.done:
        task.completed_at = None
    if archived is None and was_done and not task.done and task.archived_at is not None:
        task.archived_at = None  # reopened from a report or the log: back in the active views, not open and invisible
    if archived and task.archived_at is None and task.focus_week is not None:
        await planner_work.clear_focus(db, task)  # the week's objective stays, on a row of its own; no hidden small domino
    if archived is not None:
        task.archived_at = (task.archived_at or _now()) if archived else None
    await db.flush()
    return task


async def archived_items(db: AsyncSession, user_id: int, q: str, stream: str | None, limit: int, offset: int) -> tuple[list[dict], int]:
    """The user's archived items, newest archive first; `q` matches the title (case-insensitive, its % and _ taken literally)."""
    where = [Task.user_id == user_id, Task.archived_at.is_not(None), or_(Task.lane.is_not(None), Task.focus_week.is_(None))]
    q = q.strip()
    if q:
        where.append(Task.text.ilike(f"%{escape_like(q)}%", escape="\\"))
    if stream:
        where.append(Task.stream == stream)
    total = (await db.execute(select(func.count(Task.id)).where(*where))).scalar_one()
    rows = (await db.execute(select(Task).where(*where).order_by(Task.archived_at.desc(), Task.id.desc())
                             .limit(min(max(limit, 1), MAX_ARCHIVE_PAGE)).offset(max(offset, 0)))).scalars().all()
    return [written_task(t) for t in rows if not planner_work.is_objective_only(t)], total


async def _own_tasks(db: AsyncSession, user_id: int, ids: list[int]) -> list[int]:
    """The ids, each once and in order, after checking every one is an item of this user (any other: ItemNotFound, nothing done)."""
    unique = list(dict.fromkeys(ids))
    if not unique:
        raise ValueError("send at least one id")
    if len(unique) > MAX_BATCH:
        raise ValueError(f"at most {MAX_BATCH} items at a time")
    rows = (await db.execute(select(Task).where(Task.user_id == user_id, Task.id.in_(unique)))).scalars().all()
    if len(rows) != len(unique) or any(planner_work.is_objective_only(t) for t in rows):
        raise ItemNotFound("no such item")
    return unique


async def batch_items(db: AsyncSession, user_id: int, action: str, ids: list[int], today: date, *, week_start: int,
                      day: date | None = None, target_week: str | None = None) -> list[Task]:
    """One action on many own items, all or none (the caller commits once; any refusal rolls every change back).

    archive / restore (back to `day` or `target_week` when sent) / move_today (`day`, default today) / move_week (`target_week`,
    default this week; a pipeline item goes to its stream's Now instead) / done / skip (a pipeline item goes to Someday)."""
    if action not in BATCH_ACTIONS:
        raise ValueError(f"unknown action '{action}'")
    if action == "restore" and day is not None and target_week is not None:
        raise ValueError("restore to a `day` or to a `target_week`, not both")
    week = clean_week(target_week) or week_for(today, week_start)[2]
    out = []
    for task_id in await _own_tasks(db, user_id, ids):
        task = await _own_task(db, user_id, task_id)
        planning = planner_work.is_planning(task)
        if action == "archive":
            fields: dict = {"archived": True}
        elif action == "restore":
            fields = {"archived": False, **({"day": day} if day else {}), **({"target_week": week} if target_week and not planning else {})}
        elif action == "move_today":
            fields = {"day": day or today}
        elif action == "move_week":
            fields = {"lane": "now"} if planning else {"target_week": week}
        elif action == "done":
            fields = {"status": "done"}
        else:
            fields = {"lane": "backlog"} if planning else {"status": "skipped"}
        out.append(await update_item(db, user_id, task_id, fields, today, week_start=week_start))
    return out


async def reorder_items(db: AsyncSession, user_id: int, ids: list[int]) -> list[Task]:
    """Persist a day's order: each id gets its index as `day_position`. Every id must be the user's (else nothing changes)."""
    if len(set(ids)) != len(ids):
        raise ValueError("an id is listed twice")
    unique = await _own_tasks(db, user_id, ids)
    rows = {t.id: t for t in (await db.execute(select(Task).where(Task.user_id == user_id, Task.id.in_(unique)))).scalars().all()}
    for n, task_id in enumerate(unique):
        rows[task_id].day_position = n
    await db.flush()
    return [rows[i] for i in unique]


async def remove_item(db: AsyncSession, user_id: int, task_id: int, today: date, *, week_start: int) -> None:
    task = await _own_task(db, user_id, task_id)
    if planner_work.is_planning(task):  # a pipeline item: its objective is cleared as the pipeline remove does
        await planner_work.remove_row(db, user_id, task, today, week_start=week_start)
    else:
        await db.execute(update(Task).where(Task.parent_id == task.id).values(parent_id=None))
        await db.delete(task)
    await db.flush()


async def undated_items(db: AsyncSession, user_id: int) -> list[dict]:
    """Items with a lane and no day, for the tray: pipeline items with text, by stream and pipeline order. `pieces` counts linked pieces."""
    rows = list((await db.execute(select(Task).where(
        Task.user_id == user_id, Task.lane.is_not(None), Task.archived_at.is_(None), Task.due_on.is_(None), Task.scheduled_on.is_(None),
        Task.start_on.is_(None), func.trim(Task.text) != "").order_by(Task.stream, Task.lane_position, Task.id))).scalars().all())
    counts = dict((await db.execute(select(Task.parent_id, func.count(Task.id)).where(
        Task.user_id == user_id, Task.archived_at.is_(None), Task.parent_id.in_([r.id for r in rows])).group_by(Task.parent_id))).all()) if rows else {}
    return [{**task_item(r, None), "pieces": counts.get(r.id, 0), "origin": r.origin} for r in rows]


async def upsert_overlay(db: AsyncSession, user_id: int, key: str, fields: dict) -> EventOverlay:
    """Annotate a calendar event: create its overlay on first write. `title`, `day` and `calendar` are cached for orphans and exports."""
    key = key.strip()
    if not key or len(key) > MAX_KEY_CHARS:
        raise ValueError(f"event key must be 1-{MAX_KEY_CHARS} characters")
    overlay = (await db.execute(select(EventOverlay).where(EventOverlay.user_id == user_id, EventOverlay.event_key == key))).scalar_one_or_none()
    if overlay is None:
        overlay = EventOverlay(user_id=user_id, event_key=key, source_calendar="", title="", status="open", weight=0, products=[],
                               description="", checklist=[])
        db.add(overlay)
    if fields.get("title") is not None:
        overlay.title = " ".join(fields["title"].split())[:300]
    if fields.get("calendar") is not None:
        overlay.source_calendar = fields["calendar"].strip()[:120]
    if fields.get("day") is not None:
        overlay.day = fields["day"]
    if "status" in fields:
        overlay.status = clean_status(fields["status"])
    await _annotate(db, user_id, overlay, fields)
    await db.flush()
    return overlay
