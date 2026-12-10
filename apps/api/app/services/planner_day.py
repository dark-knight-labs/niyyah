"""Database writes for the day: mode, votes, log notes, tasks and log entries.

Each function makes one change and flushes; the caller commits (see `_db_run` in the vault router).
A `ValueError` carries the same message the vault path gives for the same bad input.
"""
from datetime import date, datetime, timezone

from sqlalchemy import func, select
from sqlalchemy.orm import selectinload

from app.models.planner import LogEntry, QuarterStream, Task
from app.models.vault import VaultBlockVote, VaultDay
from app.services import planner_blocks, planner_work
from app.services.rules import MODE_META, clean_status, line_hash, one_line_note, possible_for_count, split_tags, MAX_DESCRIPTION_CHARS

TASK_GONE = "this task no longer exists; reload and try again"
LOG_GONE = "this log entry changed; reload and try again"


async def _find_day(db, user_id: int, day: date) -> VaultDay | None:
    return (await db.execute(select(VaultDay).where(VaultDay.user_id == user_id, VaultDay.date == day)
                             .options(selectinload(VaultDay.block_votes)))).scalar_one_or_none()


async def _day(db, user_id: int, day: date) -> VaultDay:
    """The day's row; a missing day is created from the user's current counted blocks (all zero stars)."""
    row = await _find_day(db, user_id, day)
    if row is not None:
        return row
    keys = await planner_blocks.counted_keys(db, user_id)
    if not keys:
        raise ValueError("add a block that counts for stars in Settings first")
    row = VaultDay(user_id=user_id, date=day, mode="full", possible=possible_for_count("full", len(keys)), total=0, focus=None, log=None)
    row.block_votes = [VaultBlockVote(block=b, stars=0) for b in keys]
    db.add(row)
    await db.flush()
    return row


async def set_mode(db, user_id: int, day: date, mode: str) -> VaultDay:
    if mode not in MODE_META:
        raise ValueError(f"unknown mode '{mode}'")
    row = await _day(db, user_id, day)
    row.mode = mode
    row.possible = possible_for_count(mode, len(row.block_votes))
    return row


async def set_vote(db, user_id: int, day: date, block: str, stars: int) -> VaultDay:
    block = block.lower()
    if block not in await planner_blocks.counted_keys(db, user_id, include_archived=True):
        raise ValueError(f"unknown block '{block}'")
    if not 0 <= stars <= 3:
        raise ValueError("stars must be 0-3")
    row = await _day(db, user_id, day)
    vote = next((v for v in row.block_votes if v.block == block), None)
    if vote is None:  # a block added after this day was created joins it on its first vote
        vote = VaultBlockVote(block=block, stars=0)
        row.block_votes.append(vote)
        row.possible = possible_for_count(row.mode, len(row.block_votes))
    vote.stars = stars
    row.total = sum(v.stars for v in row.block_votes)
    return row


async def _entries(db, user_id: int, day: date) -> list[LogEntry]:
    return list((await db.execute(select(LogEntry).where(LogEntry.user_id == user_id, LogEntry.day == day)
                                  .order_by(LogEntry.position))).scalars().all())


async def _summarise(db, user_id: int, row: VaultDay) -> None:
    """The day's `log` text is its entries as '- ' bullets, as the daily-note parser reads them."""
    await db.flush()
    entries = await _entries(db, user_id, row.date)
    row.log = "\n".join(f"- {e.text}" for e in entries) or None


async def add_note(db, user_id: int, day: date, clock: str, section: str, span: str, text: str) -> VaultDay:
    entry = f"{clock} · {one_line_note(section)} ({one_line_note(span)}): {one_line_note(text)}"
    row = await _day(db, user_id, day)
    top = (await db.execute(select(func.max(LogEntry.position)).where(LogEntry.user_id == user_id, LogEntry.day == day))).scalar()
    db.add(LogEntry(user_id=user_id, day=day, position=0 if top is None else top + 1, text=entry))
    await _summarise(db, user_id, row)
    return row


async def _log_entry(db, user_id: int, day: date, index: int, expected_hash: str) -> LogEntry:
    entry = (await db.execute(select(LogEntry).where(LogEntry.user_id == user_id, LogEntry.day == day,
                                                     LogEntry.position == index))).scalar_one_or_none()
    if entry is None or line_hash(entry.text) != expected_hash:
        raise ValueError(LOG_GONE)
    return entry


async def edit_log_entry(db, user_id: int, day: date, index: int, expected_hash: str, text: str) -> VaultDay | None:
    body = one_line_note(text)
    entry = await _log_entry(db, user_id, day, index, expected_hash)
    entry.text = body
    row = await _find_day(db, user_id, day)
    if row is not None:
        await _summarise(db, user_id, row)
    return row


async def remove_log_entry(db, user_id: int, day: date, index: int, expected_hash: str) -> VaultDay | None:
    entry = await _log_entry(db, user_id, day, index, expected_hash)
    await db.delete(entry)
    await db.flush()
    for n, left in enumerate(await _entries(db, user_id, day)):  # keep positions 0..n-1, like the note's bullets
        left.position = n
    row = await _find_day(db, user_id, day)
    if row is not None:
        await _summarise(db, user_id, row)
    return row


def _label(text: str) -> str:
    label = " ".join(text.split())
    if not label or len(label) > 300:
        raise ValueError("task must be 1-300 characters")
    return label


def _task_fields(text: str) -> tuple[str, list[str]]:
    """'Fix DNS #router' -> ('Fix DNS', ['router']): the task's text and its tags, like a pipeline item."""
    bare, tags = split_tags(_label(text))
    return _label(bare), tags


async def _task(db, user_id: int, task_id: int) -> Task:
    task = (await db.execute(select(Task).where(Task.user_id == user_id, Task.id == task_id))).scalar_one_or_none()
    if task is None or planner_work.is_objective_only(task):  # a week objective with no item is not a task
        raise ValueError(TASK_GONE)
    return task


async def _known_stream(db, user_id: int, stream: str | None) -> str | None:
    """A task's stream must be one the user has defined in some quarter and not archived there; None means no stream."""
    if stream is None:
        return None
    latest = (await db.execute(select(QuarterStream.status).where(
        QuarterStream.user_id == user_id, QuarterStream.slug == stream).order_by(QuarterStream.quarter.desc()).limit(1))).first()
    if latest is None or latest[0] == "archived":  # the latest quarter's row decides, as the capture picker does: archived = gone
        raise ValueError("unknown stream")
    return stream


async def add_task(db, user_id: int, day: date, text: str, stream: str | None = None) -> VaultDay:
    label, tags = _task_fields(text)
    stream = await _known_stream(db, user_id, stream)
    row = await _day(db, user_id, day)
    top = (await db.execute(select(func.max(Task.position)).where(Task.user_id == user_id))).scalar()
    db.add(Task(user_id=user_id, text=label, products=tags, done=False, scheduled_on=day, stream=stream,
                source_path=f"Calendar/Daily/{day.isoformat()}.md", position=0 if top is None else top + 1))
    return row


def set_status(task: Task, status: str, today: date) -> None:
    """The one place a task's status changes: `done` and `done_on` follow it (a skipped task has no done_on)."""
    was_done = task.done
    task.status = clean_status(status)
    task.done = status == "done"
    task.done_on = today if task.done else None
    if task.done and not was_done:
        task.completed_at = datetime.now(timezone.utc)
    elif not task.done:
        task.completed_at = None
        if was_done:
            task.archived_at = None  # a swept win reopened (the report's tick): back on the desk, never open and hidden


async def set_task_done(db, user_id: int, task_id: int, done: bool, today: date, *, week_start: int) -> None:
    task = await _task(db, user_id, task_id)
    if planner_work.is_planning(task):  # a pipeline item: Done or back to Now, and its objective follows
        await planner_work.set_row_done(db, user_id, task, done, today, week_start=week_start)
        return
    set_status(task, "done" if done else "open", today)


async def set_task_text(db, user_id: int, task_id: int, text: str, today: date | None = None) -> None:
    task = await _task(db, user_id, task_id)
    if planner_work.is_planning(task):  # renamed as a pipeline item is: tags move to products only when typed
        planner_work.set_text_row(task, text, today)
        return
    label, tags = _task_fields(text)
    task.text = label
    task.products = tags


async def set_task_description(db, user_id: int, task_id: int, text: str) -> None:
    if len(text) > MAX_DESCRIPTION_CHARS:
        raise ValueError(f"description is longer than {MAX_DESCRIPTION_CHARS} characters")
    (await _task(db, user_id, task_id)).description = text.strip()


async def set_task_stream(db, user_id: int, task_id: int, stream: str | None, today: date) -> None:
    task = await _task(db, user_id, task_id)
    if planner_work.is_planning(task):  # a pipeline item may only be in a stream with a pipeline this quarter
        await planner_work.set_row_stream(db, user_id, task, stream, today)
        return
    task.stream = await _known_stream(db, user_id, stream)


async def slot_on_day(db, task: Task, day: date) -> None:
    """A pipeline item that gets its first day sorts in that day's list like a task made on it (note path, last position)."""
    if task.lane is not None and task.source_path is None:
        top = (await db.execute(select(func.max(Task.position)).where(Task.user_id == task.user_id))).scalar()
        task.source_path = f"Calendar/Daily/{day.isoformat()}.md"
        task.position = 0 if top is None else top + 1


async def move_task(db, user_id: int, task_id: int, from_day: date, to_day: date) -> None:
    """Move a task off `from_day`: each of its due, scheduled and start dates on that day follows it; with none there, it is scheduled on `to_day`."""
    task = await _task(db, user_id, task_id)
    moved = False
    for field in ("due_on", "scheduled_on", "start_on"):
        if getattr(task, field) == from_day:
            setattr(task, field, to_day)
            moved = True
    if not moved:
        task.scheduled_on = to_day
    await slot_on_day(db, task, to_day)


async def remove_task(db, user_id: int, task_id: int, today: date, *, week_start: int) -> None:
    task = await _task(db, user_id, task_id)
    if planner_work.is_planning(task):  # a pipeline item: its objective is cleared as the pipeline remove does
        await planner_work.remove_row(db, user_id, task, today, week_start=week_start)
        return
    await db.delete(task)
