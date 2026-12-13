"""The planner API: days, votes, log, tasks, goals, quarter, streams, pipelines, notebooks, and the settings behind them.

Everything is scoped to the signed-in user. Writes go through the services in app/services/planner_*.py, which flush;
`_db_run` commits once and turns bad input (ValueError) into a 422 with nothing saved.
"""
import asyncio
from datetime import date, datetime, time as clock, timedelta
from typing import NamedTuple
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from fastapi import APIRouter, Depends, HTTPException, Query, Request, Response
from fastapi.responses import RedirectResponse
from sqlalchemy import func, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload

from app.core.config import settings
from app.core.database import get_db
from app.core.deps import get_capture_user, get_current_user, get_optional_user
from app.models.google import GoogleCredential
from app.models.planner import PlannerPin, PlannerScheduleSetting
from app.models.user import User
from app.models.vault import VaultDay
from app.schemas.capture import WeeklyLog
from app.schemas.vault import (
    BlockerFromTaskResponse,
    BlocksConfigIn,
    BlocksConfigResponse,
    CalendarEventChangeResponse,
    CalendarEventIn,
    CalendarEventMoveIn,
    CalendarEventResponse,
    CalendarEventsResponse,
    DaysStatus,
    EditAccessResponse,
    EditResponse,
    FeedIn,
    FeedResponse,
    GoalItemTickIn,
    GoalsIn,
    GoalsResponse,
    GoogleConnectResponse,
    GoogleStatusResponse,
    ArchiveResponse,
    ItemBatchIn,
    ItemBatchResponse,
    ItemCreateIn,
    ItemPatchIn,
    ItemReorderIn,
    ItemReorderResponse,
    ProgressSummaryResponse,
    VisualsResponse,
    ItemResponse,
    ItemsResponse,
    OverlayIn,
    OverlayResponse,
    HabitCheckIn,
    HabitFieldsIn,
    HabitFromTaskResponse,
    HabitIn,
    HabitsResponse,
    LogEntryIn,
    LogEntryRemoveIn,
    LogEntryResponse,
    ModeIn,
    NoteIn,
    PinIn,
    NotebookAddIn,
    NotebookBlockerIn,
    NotebookEditIn,
    NotebookToTaskIn,
    NotebooksResponse,
    ObjectiveIn,
    ObjectivesResponse,
    PipelineAddIn,
    PipelineBlockedByIn,
    PipelineCheckpointIn,
    PipelineDescriptionIn,
    PipelineGoalIn,
    PipelineLabelIn,
    PipelineMoveIn,
    PipelineProductsIn,
    PlanGoalsIn,
    ProductDeleteResponse,
    ProductIn,
    ProductRenameIn,
    ProductReorderIn,
    ProductsResponse,
    PipelineRefIn,
    PipelineReorderIn,
    PipelineTextIn,
    PipelinesResponse,
    QuarterResponse,
    ScheduleConfigIn,
    StreamAddIn,
    StreamFieldsIn,
    StreamItemTickIn,
    SuperObjectiveIn,
    TaskIn,
    TaskMoveIn,
    TaskStreamIn,
    TaskDescriptionIn,
    TaskFromNoteResponse,
    TaskRemoveIn,
    TaskResponse,
    TaskTextIn,
    TaskToggleIn,
    UndatedItemsResponse,
    VaultBlocksSeriesResponse,
    VaultDayResponse,
    VaultMonthResponse,
    VaultScheduleResponse,
    VaultStreakEntry,
    VaultStreaksResponse,
    VaultWeekResponse,
    VoteIn,
)
from app.services import capture_tasks, device_tokens, google_calendar, plan_v2, planner_blocks, planner_config, planner_day, planner_habits, planner_items, planner_products, planner_store, planner_work, progress_summary, visuals
from app.services.calendar_events import events_for_day, events_for_range, fixture_feeds
from app.services.google_calendar import GoogleCalendarError
from app.services.planner_views import notebooks_response, objectives_response, pipelines_response, quarter_response
from app.services.rules import configured_week_start, habit_week_start, quarter_for, week_for

router = APIRouter(prefix="/vault", tags=["vault"])

EDIT_WINDOW_DAYS = 7


def _day_to_response(day: VaultDay) -> VaultDayResponse:
    blocks = {v.block: v.stars for v in day.block_votes}
    pct = round(100 * day.total / day.possible) if day.possible else 0
    return VaultDayResponse(
        date=day.date, mode=day.mode, possible=day.possible, blocks=blocks,
        total=day.total, pct=pct, focus=day.focus, log=day.log,
    )


async def _get_day(db: AsyncSession, target_date: date, user: User) -> VaultDay | None:
    result = await db.execute(select(VaultDay).where(VaultDay.user_id == user.id, VaultDay.date == target_date)
                              .options(selectinload(VaultDay.block_votes)))
    return result.scalar_one_or_none()


async def _get_days_range(db: AsyncSession, start: date, end: date, user: User) -> list[VaultDay]:
    result = await db.execute(
        select(VaultDay).where(VaultDay.user_id == user.id, VaultDay.date >= start, VaultDay.date <= end)
        .options(selectinload(VaultDay.block_votes)).order_by(VaultDay.date))
    return list(result.scalars().all())


def _local_now() -> datetime:
    return datetime.now(ZoneInfo(settings.app_timezone))


class Calendar(NamedTuple):
    """One request's view of time: the user's date, clock and zone, and the week start they chose."""
    today: date
    week_start: int
    habit_week_start: int  # habits count Monday to Sunday until the user saves a week start
    now: datetime
    zone: ZoneInfo


async def _calendar(db: AsyncSession, user: User) -> Calendar:
    """The user's date, week start and zone, resolved from the same schedule the web reads. Reads and writes share it."""
    meta = await db.scalar(select(PlannerScheduleSetting.meta).where(PlannerScheduleSetting.user_id == user.id)) or {}
    now = _local_now()
    if now.tzinfo is None:
        now = now.replace(tzinfo=ZoneInfo(settings.app_timezone))
    try:
        zone = ZoneInfo(meta.get("tz") or user.timezone or "UTC")
    except (TypeError, ValueError, ZoneInfoNotFoundError):
        zone = ZoneInfo("UTC")
    local = now.astimezone(zone)
    return Calendar(local.date(), configured_week_start(meta), habit_week_start(meta), local, zone)


def _check_day(day: date, today: date) -> None:
    if not today - timedelta(days=EDIT_WINDOW_DAYS) <= day <= today:
        raise HTTPException(status_code=422, detail=f"Only the last {EDIT_WINDOW_DAYS} days can be edited")


def _check_task_day(day: date, today: date) -> None:
    """Tasks can be planned ahead (up to a year), unlike the log and votes, which only cover days that have happened."""
    if not today - timedelta(days=EDIT_WINDOW_DAYS) <= day <= today + timedelta(days=366):
        raise HTTPException(status_code=422, detail="That day is out of range for a task")


async def _db_run(db: AsyncSession, work):
    """Run a database write and commit it. Bad input or a stale row (ValueError) is a 422 and nothing is saved."""
    try:
        result = await work()
        await db.commit()
        return result
    except ValueError as exc:
        await db.rollback()
        raise HTTPException(status_code=409 if isinstance(exc, planner_products.Conflict) else 422, detail=str(exc))


async def _day_write(db: AsyncSession, work) -> EditResponse:
    """A write whose `work()` returns the day row (or None); the response carries the day so the page can refresh at once."""
    row = await _db_run(db, work)
    return EditResponse(commit="db", day=_day_to_response(row) if row is not None else None)


# --- Days ---------------------------------------------------------------------------------------------------------

@router.get("/today", response_model=VaultDayResponse)
async def get_today(user: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    cal = await _calendar(db, user)
    day = await _get_day(db, cal.today, user)
    if day is None:
        raise HTTPException(status_code=404, detail="No data for today yet")
    return _day_to_response(day)


@router.get("/week", response_model=VaultWeekResponse)
async def get_week(user: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    cal = await _calendar(db, user)
    end = cal.today
    start = end - timedelta(days=6)  # a rolling seven days ending today, whatever day the week starts on
    responses = [_day_to_response(d) for d in await _get_days_range(db, start, end, user)]

    totals: dict[str, int] = {}
    for r in responses:
        for block, stars in r.blocks.items():
            totals[block] = totals.get(block, 0) + stars

    week_total = sum(r.total for r in responses)
    week_possible = sum(r.possible for r in responses)
    week_pct = round(100 * week_total / week_possible) if week_possible else 0

    return VaultWeekResponse(
        days=responses, totals=totals, week_total=week_total,
        week_possible=week_possible, week_pct=week_pct,
    )


@router.get("/month", response_model=VaultMonthResponse)
async def get_month(month: str, user: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    try:
        year_str, month_str = month.split("-")
        start = date(int(year_str), int(month_str), 1)
    except (ValueError, IndexError):
        raise HTTPException(status_code=400, detail="month must be YYYY-MM")
    end = date(start.year + (start.month == 12), start.month % 12 + 1, 1) - timedelta(days=1)

    responses = [_day_to_response(d) for d in await _get_days_range(db, start, end, user)]

    totals: dict[str, int] = {}
    modes: dict[str, int] = {}
    for r in responses:
        for block, stars in r.blocks.items():
            totals[block] = totals.get(block, 0) + stars
        modes[r.mode] = modes.get(r.mode, 0) + 1

    month_total = sum(r.total for r in responses)
    month_possible = sum(r.possible for r in responses)
    month_pct = round(100 * month_total / month_possible) if month_possible else 0

    return VaultMonthResponse(month=month, days=responses, totals=totals, modes=modes, month_pct=month_pct)


@router.get("/blocks", response_model=VaultBlocksSeriesResponse)
async def get_blocks(
    days: int = Query(30, ge=1, le=366),
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    cal = await _calendar(db, user)
    end = cal.today
    start = end - timedelta(days=days - 1)
    day_rows = await _get_days_range(db, start, end, user)

    # Every block gets one entry per day in [start, end], using None where that block has no vote at all that day.
    # A block present on only some days must not yield a shorter array than one present every day: the frontend renders
    # each array element as an equal-width bar, so mismatched lengths would draw different time spans at the same width.
    votes_by_date = {day.date: {v.block: v.stars for v in day.block_votes} for day in day_rows}
    date_range = [start + timedelta(days=i) for i in range(days)]

    block_keys = await planner_blocks.counted_keys(db, user.id, include_archived=True)
    series: dict[str, list[int | None]] = {block: [] for block in block_keys}
    for d in date_range:
        day_votes = votes_by_date.get(d, {})
        for block in block_keys:
            series[block].append(day_votes.get(block))

    averages: dict[str, float] = {}
    for block, values in series.items():
        present = [v for v in values if v is not None]
        if present:
            averages[block] = round(sum(present) / len(present), 2)

    return VaultBlocksSeriesResponse(range=days, blocks=series, averages=averages)


@router.get("/streaks", response_model=VaultStreaksResponse)
async def get_streaks(user: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    result = await db.execute(select(VaultDay).where(VaultDay.user_id == user.id)
                              .options(selectinload(VaultDay.block_votes)).order_by(VaultDay.date.asc()))
    day_rows = list(result.scalars().all())

    running: dict[str, int] = {}
    longest: dict[str, int] = {}

    for day in day_rows:
        for vote in day.block_votes:
            running[vote.block] = running.get(vote.block, 0) + 1 if vote.stars > 0 else 0
            longest[vote.block] = max(longest.get(vote.block, 0), running[vote.block])

    streaks = {
        block: VaultStreakEntry(current=running.get(block, 0), longest=longest.get(block, 0))
        for block in longest
    }
    return VaultStreaksResponse(streaks=streaks)


@router.get("/status", response_model=DaysStatus)
async def get_status(user: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    """How many days the user has logged, for the Vault page's status line."""
    days = (await db.execute(select(func.count()).select_from(VaultDay).where(VaultDay.user_id == user.id))).scalar_one()
    return DaysStatus(days=days)


# --- Settings: blocks, schedule, calendars, goals -----------------------------------------------------------------

@router.get("/schedule", response_model=VaultScheduleResponse)
async def get_schedule(user: User | None = Depends(get_optional_user), db: AsyncSession = Depends(get_db)):
    if user is None:
        raise HTTPException(status_code=401, detail="Sign in to see your schedule")
    found = await planner_store.schedule(db, user.id)
    if found is None:
        raise HTTPException(status_code=404, detail="No schedule yet")
    return found


@router.get("/config/blocks", response_model=BlocksConfigResponse)
async def get_blocks_config(user: User | None = Depends(get_optional_user), db: AsyncSession = Depends(get_db)):
    if user is None:
        raise HTTPException(status_code=401, detail="Sign in to see your blocks")
    return BlocksConfigResponse(blocks=await planner_blocks.list_blocks(db, user.id))


@router.put("/config/blocks", response_model=BlocksConfigResponse)
async def put_blocks_config(data: BlocksConfigIn, user: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    await _db_run(db, lambda: planner_blocks.replace_blocks(db, user.id, [b.model_dump() for b in data.blocks]))
    return BlocksConfigResponse(blocks=await planner_blocks.list_blocks(db, user.id))


@router.put("/config/schedule", response_model=VaultScheduleResponse)
async def put_schedule_config(data: ScheduleConfigIn, user: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    cal = await _calendar(db, user)
    today = cal.today
    streams = await planner_store.streams_for(db, user.id, today)
    ids = {s.id for s in streams}
    await _db_run(db, lambda: planner_config.replace_schedule(
        db, user.id, data.meta.model_dump(exclude_unset=True), [r.model_dump() for r in data.weekday], [r.model_dump() for r in data.weekend], ids))
    return await planner_store.schedule(db, user.id)


@router.get("/config/feeds", response_model=list[FeedResponse])
async def get_feeds(user: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    return await planner_config.list_feeds(db, user.id)


@router.post("/config/feeds", response_model=FeedResponse)
async def post_feed(data: FeedIn, user: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    await _db_run(db, lambda: planner_config.add_feed(db, user.id, data.name, data.url))
    return (await planner_config.list_feeds(db, user.id))[-1]


@router.delete("/config/feeds/{feed_id}", status_code=204)
async def delete_feed(feed_id: int, user: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    if not await planner_config.remove_feed(db, user.id, feed_id):
        raise HTTPException(status_code=404, detail="no such calendar")
    await db.commit()


@router.get("/pins", response_model=list[str])
async def get_pins(user: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    """Keys of the events and tasks the user marked important."""
    return list((await db.execute(select(PlannerPin.key).where(PlannerPin.user_id == user.id).order_by(PlannerPin.id))).scalars())


@router.put("/pins", response_model=list[str])
async def put_pin(data: PinIn, user: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    """Mark an event or task important, or clear the mark. Repeating either is harmless."""
    where = (PlannerPin.user_id == user.id, PlannerPin.key == data.key)
    existing = (await db.execute(select(PlannerPin).where(*where))).scalar_one_or_none()
    if data.pinned and not existing:
        db.add(PlannerPin(user_id=user.id, key=data.key))
    elif existing and not data.pinned:
        await db.delete(existing)
    await db.commit()
    return await get_pins(user, db)


@router.get("/goals", response_model=GoalsResponse)
async def get_goals(user: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    """Goal cards for the Overview header."""
    return GoalsResponse(items=await planner_store.goals(db, user.id))


@router.put("/goals/item", response_model=GoalsResponse)
async def put_goal_item(data: GoalItemTickIn, user: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    """Tick or untick one line of a goal card."""
    await _db_run(db, lambda: planner_config.toggle_goal_item(db, user.id, data.id, data.done))
    return GoalsResponse(items=await planner_store.goals(db, user.id))


@router.put("/config/goals", response_model=GoalsResponse)
async def put_goals_config(data: GoalsIn, user: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    await _db_run(db, lambda: planner_config.replace_goals(db, user.id, [g.model_dump() for g in data.items]))
    return GoalsResponse(items=await planner_store.goals(db, user.id))


@router.get("/edit-access", response_model=EditAccessResponse)
async def edit_access(user: User = Depends(get_current_user)):
    """Every signed-in user may edit their own data; the web app asks this to tell a signed-in page from a public one."""
    return EditAccessResponse(allowed=True)


# --- Day: mode, votes, log notes, tasks ---------------------------------------------------------------------------

@router.put("/day/{day}/mode", response_model=EditResponse)
async def put_mode(day: date, data: ModeIn, user: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    cal = await _calendar(db, user)
    _check_day(day, cal.today)
    return await _day_write(db, lambda: planner_day.set_mode(db, user.id, day, data.mode))


@router.put("/day/{day}/vote", response_model=EditResponse)
async def put_vote(day: date, data: VoteIn, user: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    cal = await _calendar(db, user)
    _check_day(day, cal.today)
    return await _day_write(db, lambda: planner_day.set_vote(db, user.id, day, data.block, data.stars))


@router.post("/day/{day}/notes", response_model=EditResponse)
async def post_note(day: date, data: NoteIn, user: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    cal = await _calendar(db, user)
    _check_day(day, cal.today)
    now = cal.now.strftime("%H:%M")
    return await _day_write(db, lambda: planner_day.add_note(db, user.id, day, now, data.section, data.span, data.text))


@router.get("/day/{day}/tasks", response_model=list[TaskResponse])
async def get_day_tasks(day: date, include_archived_done: bool = Query(default=False),
                        user: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    """Tasks due, scheduled or starting on `day`. Archived tasks are left out; `include_archived_done` keeps the archived
    finished ones (the weekly report: a swept win is still a win)."""
    return await planner_store.day_tasks(db, user.id, day, include_archived_done)


@router.put("/tasks", response_model=EditResponse)
async def put_task(data: TaskToggleIn, user: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    cal = await _calendar(db, user)
    return await _day_write(db, lambda: planner_day.set_task_done(db, user.id, data.line, data.done, cal.today, week_start=cal.week_start))


@router.put("/tasks/text", response_model=EditResponse)
async def put_task_text(data: TaskTextIn, user: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    cal = await _calendar(db, user)
    return await _day_write(db, lambda: planner_day.set_task_text(db, user.id, data.line, data.text, cal.today))


@router.put("/tasks/description", response_model=EditResponse)
async def put_task_description(data: TaskDescriptionIn, user: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    return await _day_write(db, lambda: planner_day.set_task_description(db, user.id, data.line, data.description))


@router.put("/tasks/stream", response_model=EditResponse)
async def put_task_stream(data: TaskStreamIn, user: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    """Put a task in a stream, or take it out of one (`stream` null). Change it any time."""
    cal = await _calendar(db, user)
    return await _day_write(db, lambda: planner_day.set_task_stream(db, user.id, data.line, data.stream, cal.today))


@router.put("/tasks/move", response_model=EditResponse)
async def put_task_move(data: TaskMoveIn, user: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    cal = await _calendar(db, user)
    _check_task_day(data.to_day, cal.today)
    return await _day_write(db, lambda: planner_day.move_task(db, user.id, data.line, data.from_day, data.to_day))


@router.post("/tasks/remove", response_model=EditResponse)
async def post_task_remove(data: TaskRemoveIn, user: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    cal = await _calendar(db, user)
    return await _day_write(db, lambda: planner_day.remove_task(db, user.id, data.line, cal.today, week_start=cal.week_start))


@router.post("/day/{day}/tasks", response_model=EditResponse)
async def post_task(day: date, data: TaskIn, user: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    cal = await _calendar(db, user)
    _check_task_day(day, cal.today)
    return await _day_write(db, lambda: planner_day.add_task(db, user.id, day, data.text, data.stream))


@router.get("/day/{day}/log", response_model=list[LogEntryResponse])
async def get_day_log(day: date, user: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    cal = await _calendar(db, user)
    _check_day(day, cal.today)
    return await planner_store.day_log(db, user.id, day)


@router.put("/day/{day}/log", response_model=EditResponse)
async def put_log_entry(day: date, data: LogEntryIn, user: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    cal = await _calendar(db, user)
    _check_day(day, cal.today)
    return await _day_write(db, lambda: planner_day.edit_log_entry(db, user.id, day, data.index, data.hash, data.text))


@router.post("/day/{day}/log/remove", response_model=EditResponse)
async def post_log_remove(day: date, data: LogEntryRemoveIn, user: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    cal = await _calendar(db, user)
    _check_day(day, cal.today)
    return await _day_write(db, lambda: planner_day.remove_log_entry(db, user.id, day, data.index, data.hash))


# --- Calendar events and Google Calendar --------------------------------------------------------------------------

EVENT_AHEAD_DAYS = 60
GOOGLE_PATH = "/calendar/google"


async def _credential(db: AsyncSession, user: User) -> GoogleCredential | None:
    return (await db.execute(select(GoogleCredential).where(GoogleCredential.user_id == user.id))).scalar_one_or_none()


async def _event_sources(db: AsyncSession, user: User) -> tuple[list[dict], tuple | None, GoogleCredential | None]:
    """(feeds, google, credential) to read events from. The feed matching the connected Google account is read through the
    Calendar API (fresh), the rest via iCal. In development a CALENDAR_FIXTURE_FILE replaces all of them."""
    fixture = fixture_feeds(settings)
    if fixture:
        return fixture, None, None
    cred = await _credential(db, user)
    google = None
    if cred:
        refresh = cred.refresh_token
        google = (cred.email, lambda start, end: google_calendar.list_events(google_calendar.access_token(refresh), start, end))
    return await planner_store.calendar_feeds(db, user.id), google, cred


@router.get("/day/{day}/events", response_model=CalendarEventsResponse)
async def get_day_events(day: date, user: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    """The day's events from the user's calendar feeds."""
    cal = await _calendar(db, user)
    feeds, google, _ = await _event_sources(db, user)
    events, errors = await asyncio.to_thread(events_for_day, day, cal.zone.key, feeds, google)
    return {"events": events, "errors": errors}


@router.get(f"{GOOGLE_PATH}/status", response_model=GoogleStatusResponse)
async def google_status(user: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    cred = await _credential(db, user)
    return {"configured": google_calendar.configured(), "connected": cred is not None, "email": cred.email if cred else None}


@router.get(f"{GOOGLE_PATH}/connect", response_model=GoogleConnectResponse)
async def google_connect(user: User = Depends(get_current_user)):
    if not google_calendar.configured():
        raise HTTPException(status_code=409, detail="Google Calendar is not set up on the server")
    return {"url": google_calendar.build_auth_url(google_calendar.make_state(user.id))}


@router.get(f"{GOOGLE_PATH}/callback", include_in_schema=False)
async def google_callback(code: str = "", state: str = "", db: AsyncSession = Depends(get_db)):
    """Google sends the browser here, so there is no auth header: the signed state proves who started the flow."""
    back = f"{settings.web_public_url.rstrip('/')}/?calendar="
    user_id = google_calendar.read_state(state)
    if user_id is None or not code or not google_calendar.configured():
        return RedirectResponse(back + "error", status_code=302)
    user = await db.get(User, user_id)
    if user is None:
        return RedirectResponse(back + "error", status_code=302)
    try:
        refresh, email = await asyncio.to_thread(google_calendar.exchange_code, code)
    except GoogleCalendarError:
        return RedirectResponse(back + "error", status_code=302)
    cred = await _credential(db, user)
    if cred:
        cred.refresh_token, cred.email = refresh, email
    else:
        db.add(GoogleCredential(user_id=user.id, email=email, refresh_token=refresh))
    await db.commit()
    return RedirectResponse(back + "connected", status_code=302)


@router.post("/day/{day}/events", response_model=CalendarEventResponse)
async def post_event(day: date, data: CalendarEventIn, user: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    """Add an event to the user's primary Google calendar. Today and the next 60 days."""
    cal = await _calendar(db, user)
    today = cal.today
    if not today <= day <= today + timedelta(days=EVENT_AHEAD_DAYS):
        raise HTTPException(status_code=422, detail=f"Events can be added for today and the next {EVENT_AHEAD_DAYS} days")
    title = data.title.strip()
    if not title:
        raise HTTPException(status_code=422, detail="Title is required")
    if data.end <= data.start:  # zero-padded HH:MM compares correctly as text
        raise HTTPException(status_code=422, detail="End must be after start")
    if not google_calendar.configured():
        raise HTTPException(status_code=409, detail="Google Calendar is not set up on the server")
    cred = await _credential(db, user)
    if not cred:
        raise HTTPException(status_code=409, detail="Connect Google Calendar first")

    zone = cal.zone
    start = datetime.combine(day, clock.fromisoformat(data.start), zone)
    end = datetime.combine(day, clock.fromisoformat(data.end), zone)
    location = (data.location or "").strip() or None
    try:
        def add():
            token = google_calendar.access_token(cred.refresh_token)
            return google_calendar.insert_event(token, title, start, end, cal.zone.key, location)
        await asyncio.to_thread(add)
    except GoogleCalendarError as exc:
        raise HTTPException(status_code=502, detail=str(exc))
    midnight = datetime.combine(day, clock.min, zone)
    return {
        "title": title,
        "calendar": "Google Calendar",
        "color": None,
        "all_day": False,
        "location": location,
        "start_min": int((start - midnight).total_seconds() // 60),
        "end_min": int((end - midnight).total_seconds() // 60),
    }


async def _google_token(db: AsyncSession, user: User) -> str:
    if not google_calendar.configured():
        raise HTTPException(status_code=409, detail="Google Calendar is not set up on the server")
    cred = await _credential(db, user)
    if not cred:
        raise HTTPException(status_code=409, detail="Connect Google Calendar first")
    try:
        return await asyncio.to_thread(google_calendar.access_token, cred.refresh_token)
    except GoogleCalendarError as exc:
        raise HTTPException(status_code=502, detail=str(exc))


@router.put("/events/{event_id}", response_model=CalendarEventChangeResponse)
async def move_event(event_id: str, data: CalendarEventMoveIn, user: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    """Move a Google Calendar event to another day and time (drag and drop). Timed events send start and end; all-day events send neither."""
    cal = await _calendar(db, user)
    if (data.start is None) != (data.end is None):
        raise HTTPException(status_code=422, detail="Send both start and end, or neither for an all-day event")
    if data.start is not None and data.end <= data.start:
        raise HTTPException(status_code=422, detail="End must be after start")
    token = await _google_token(db, user)
    if data.start is None:
        start, end = data.day, data.day + timedelta(days=1)
    else:
        zone = cal.zone
        start, end = datetime.combine(data.day, clock.fromisoformat(data.start), zone), datetime.combine(data.day, clock.fromisoformat(data.end), zone)
    try:
        await asyncio.to_thread(google_calendar.move_event, token, event_id, start, end, cal.zone.key)
    except GoogleCalendarError as exc:
        raise HTTPException(status_code=502, detail=str(exc))
    return {"ok": True}


@router.delete("/events/{event_id}", response_model=CalendarEventChangeResponse)
async def delete_event(event_id: str, user: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    """Delete a Google Calendar event."""
    token = await _google_token(db, user)
    try:
        await asyncio.to_thread(google_calendar.delete_event, token, event_id)
    except GoogleCalendarError as exc:
        raise HTTPException(status_code=502, detail=str(exc))
    return {"ok": True}


# --- Items: own tasks and annotated calendar events, over a range of days -----------------------------------------

def _google_holds(cred: GoogleCredential, uids: list[str]) -> set[str]:
    """Which of `uids` the connected Google calendar still has (any date). A failed lookup counts as held: never a false orphan."""
    held = set()
    try:
        token = google_calendar.access_token(cred.refresh_token)
    except GoogleCalendarError:
        return set(uids)
    for uid in uids:
        try:
            if google_calendar.has_ical_uid(token, uid):
                held.add(uid)
        except GoogleCalendarError:
            held.add(uid)
    return held


@router.get("/items", response_model=ItemsResponse)
async def get_items(from_: date = Query(alias="from"), to: date = Query(), overdue_before: date | None = Query(default=None),
                    week: str | None = Query(default=None, pattern=r"^\d{4}-W\d{2}$"),
                    user: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    """Own items and calendar events (with the user's annotations) from `from` to `to`, at most 14 days.

    Each calendar is read once for the whole range; one that fails is named in `errors` and the rest still show.
    `overdue_before` (usually today) also returns the unfinished own items scheduled (or, with no scheduled date, due) before that day
    and before `from`, each once on that date (the Overview's rollover list), in the same read. `week` (2026-W50) also returns `week_items`: that week's
    unarchived own items, the weekly bucket (no day, stream optional) plus the items scheduled on its days. Archived items never show."""
    cal = await _calendar(db, user)
    try:
        planner_items.check_range(from_, to)
        week_items = await planner_items.week_items(db, user.id, week, cal.week_start) if week else []
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc))
    feeds, google, cred = await _event_sources(db, user)
    read = await asyncio.to_thread(events_for_range, from_, to, cal.zone.key, feeds, google)
    overlays = await planner_items.overlays_for(db, user.id)
    by_key = {o.event_key: o for o in overlays}
    items = await planner_items.tasks_in_range(db, user.id, from_, to)
    if overdue_before is not None:
        items += await planner_items.overdue_tasks(db, user.id, min(overdue_before, from_))
    items += [planner_items.event_item(e, by_key.get(e["key"])) for e in read.events]
    items.sort(key=lambda i: (i["day"], not i["all_day"], i["start_min"] or 0))
    orphans, to_check = planner_items.orphan_candidates(overlays, {e["key"] for e in read.events}, read.errors, read.uids, from_, to, len(feeds))
    google_feed = cred is not None and any((f["email"] or "").lower() == cred.email.lower() for f in feeds)
    if to_check and google_feed:
        asked = to_check[:planner_items.MAX_ORPHAN_LOOKUPS]
        held = await asyncio.to_thread(_google_holds, cred, sorted({planner_items.key_uid(o.event_key) for o in asked}))
        orphans += [o for o in asked if planner_items.key_uid(o.event_key) not in held]
    elif to_check:
        orphans += to_check
    return {"items": items, "orphans": [planner_items.overlay_out(o) for o in orphans], "errors": read.errors, "week_items": week_items}


async def _item_run(db: AsyncSession, work):
    """`_db_run`, with an item that is not the user's (or gone) as a 404."""
    try:
        return await _db_run(db, work)
    except planner_items.ItemNotFound as exc:
        await db.rollback()
        raise HTTPException(status_code=404, detail=str(exc))


def _item_fields(data) -> dict:
    return data.model_dump(exclude_unset=True)


@router.get("/items/undated", response_model=UndatedItemsResponse)
async def get_undated_items(user: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    """Items with a lane and no day (the pipelines' items, plus any added with `lane`), for a tray to schedule from."""
    return {"items": await planner_items.undated_items(db, user.id)}


@router.post("/items", response_model=ItemResponse, status_code=201)
async def post_item(data: ItemCreateIn, request: Request, response: Response, user: User = Depends(get_capture_user),
                    db: AsyncSession = Depends(get_db)):
    """Add an own item on `day`, or an undated one in `lane` of the `stream`'s pipeline (exactly one of the two).
    `#word`s in the text become tags; no start_min/end_min = all day.

    A device token may send `client_id` (a UUID): a repeat with the same `client_id` from the same token returns the item the
    first call made (200) instead of adding another, so a capture client can retry safely. The repeat's other fields are ignored."""
    cal = await _calendar(db, user)
    token_id = getattr(request.state, "device_token_id", None)  # set only when a device token made the call
    if token_id is None and data.day is not None and data.lane is not None:  # a device's `lane` is ignored below, so only a login is refused
        raise HTTPException(status_code=422, detail="send exactly one of `day` and `lane`")  # neither is refused later (create_item)
    if data.day is not None:
        _check_task_day(data.day, cal.today)
    fields = _item_fields(data)
    fields.pop("client_id", None)
    user_id = user.id  # read now: a rollback below expires the user object
    if token_id is not None:  # a device capture is a task on a day with an optional stream: no lane, never a pipeline item
        data_day, fields = capture_tasks.capture_target(data.day, fields, cal.today)
        data = data.model_copy(update={"day": data_day, "lane": None})
    client_id = str(data.client_id) if data.client_id is not None and token_id is not None else None

    async def repeat():
        if client_id is None:
            return None
        return await device_tokens.captured_task(db, user_id, token_id, client_id)

    def reply_with(task):
        response.status_code = 200
        return planner_items.written_task(task)

    if (found := await repeat()) is not None:
        return reply_with(found)

    async def add():
        task = await planner_items.create_item(db, user_id, data.day, fields, cal.today, week_start=cal.week_start)
        if client_id is not None:
            device_tokens.remember_capture(db, token_id, client_id, task.id)
            await db.flush()
        return task

    try:
        task = await _item_run(db, add)
    except IntegrityError:  # a concurrent retry with the same client_id won the unique key: return its item
        await db.rollback()
        if (found := await repeat()) is None:
            raise
        return reply_with(found)
    return planner_items.written_task(task)


@router.post("/items/batch", response_model=ItemBatchResponse)
async def post_items_batch(data: ItemBatchIn, user: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    """One action on up to 200 own items in one transaction: all of them change, or (any refusal, any id not the user's) none."""
    cal = await _calendar(db, user)
    if data.day is not None and not date(2000, 1, 1) <= data.day <= cal.today + timedelta(days=366):
        raise HTTPException(status_code=422, detail="That day is out of range for a task")
    user_id = user.id
    tasks = await _item_run(db, lambda: planner_items.batch_items(db, user_id, data.action, data.ids, cal.today, week_start=cal.week_start,
                                                                  day=data.day, target_week=data.target_week))
    return {"action": data.action, "items": [planner_items.written_task(t) for t in tasks]}


@router.put("/items/reorder", response_model=ItemReorderResponse)
async def put_items_reorder(data: ItemReorderIn, user: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    """Save the order of a day's own items: each id's index becomes its `day_position`."""
    user_id = user.id
    tasks = await _item_run(db, lambda: planner_items.reorder_items(db, user_id, data.ids))
    return {"items": [planner_items.written_task(t) for t in tasks]}


@router.get("/archive", response_model=ArchiveResponse)
async def get_archive(q: str = Query(default="", max_length=200), stream: str | None = Query(default=None, max_length=24),
                      limit: int = Query(default=50, ge=1, le=200), offset: int = Query(default=0, ge=0, le=100_000),
                      user: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    """The user's archived items, newest archive first. `q` searches the titles (its % and _ match themselves); `stream` filters."""
    items, total = await planner_items.archived_items(db, user.id, q, stream, limit, offset)
    return {"items": items, "total": total, "limit": limit, "offset": offset}


@router.get("/visuals", response_model=VisualsResponse)
async def get_visuals(user: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    """Open backlog, current dominoes and recent attention for the signed-in planner."""
    cal = await _calendar(db, user)
    return await visuals.visual_data(db, user.id, cal.today, cal.week_start, cal.zone)


@router.get("/progress-summary", response_model=ProgressSummaryResponse)
async def get_progress_summary(days: int = Query(365, ge=1, le=366), user: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    """The Progress page in one read: logged days, block averages and streaks, the 14-day rhythm (rest days keep it), the daily share
    of finished items that served a stream, and each day's finished items (archived ones too)."""
    cal = await _calendar(db, user)
    out = await progress_summary.summary(db, user.id, cal.today, days)
    out["days"] = [_day_to_response(d) for d in out.pop("_days")]
    return out


@router.patch("/items/{item_id}", response_model=ItemResponse)
async def patch_item(item_id: int, data: ItemPatchIn, user: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    """Change an own item: only the fields sent. A time needs a scheduled day (send `day` with it for a task that has none).
    `done_on` moves a finished item to another day of the weekly log (`day` moves an open one).

    `day` may be any past day back to 2000 (an Undo puts an overdue item back on the day it came from, however old) and up to a
    year ahead; a new task still has to start inside the edit window (POST checks that)."""
    cal = await _calendar(db, user)
    if data.day is not None and not date(2000, 1, 1) <= data.day <= cal.today + timedelta(days=366):
        raise HTTPException(status_code=422, detail="That day is out of range for a task")
    if data.done_on is not None and not date(2000, 1, 1) <= data.done_on <= cal.today + timedelta(days=366):
        raise HTTPException(status_code=422, detail="That day is out of range for the weekly log")  # the log's own years, not the 7-day task window
    task = await _item_run(db, lambda: planner_items.update_item(db, user.id, item_id, _item_fields(data), cal.today, week_start=cal.week_start))
    return planner_items.written_task(task)


@router.delete("/items/{item_id}", status_code=204)
async def delete_item(item_id: int, user: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    cal = await _calendar(db, user)
    await _item_run(db, lambda: planner_items.remove_item(db, user.id, item_id, cal.today, week_start=cal.week_start))


@router.put("/items/overlay", response_model=OverlayResponse)
async def put_item_overlay(data: OverlayIn, user: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    """Annotate a calendar event by its key (status, weight, stream, tags, notes, sub-tasks). Its title and time stay the feed's."""
    fields = _item_fields(data)
    key = fields.pop("key")
    overlay = await _item_run(db, lambda: planner_items.upsert_overlay(db, user.id, key, fields))
    return planner_items.overlay_out(overlay)


# --- Quarter, streams, weekly objectives and pipelines ------------------------------------------------------------

@router.get("/objectives", response_model=ObjectivesResponse)
async def get_objectives(user: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    cal = await _calendar(db, user)
    today, week_start = cal.today, cal.week_start
    await _db_run(db, lambda: plan_v2.carry_streams(db, user.id, today))
    streams = await planner_store.streams_for(db, user.id, today)
    parsed = await planner_store.week_objectives(db, user.id, week_for(today, week_start)[2], streams)
    return objectives_response(parsed, streams, today, week_start)


@router.put("/objectives", response_model=ObjectivesResponse)
async def put_objective(data: ObjectiveIn, user: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    """Edit a week objective. For blocks with a pipeline the objective is its small-domino item: the item is renamed,
    created in Now (new text) or moved to Done / back to Now (done flag) in the same commit."""
    cal = await _calendar(db, user)
    today = cal.today
    week = week_for(today, cal.week_start)[2]
    streams = await planner_store.streams_for(db, user.id, today)
    block = next((s for s in streams if s.id == data.stream), None)

    async def work():
        await planner_work.update_objective(db, user.id, today, data.stream, data.text, data.done, data.checkpoint, streams, week_start=cal.week_start)
        if block and block.goal and not block.archived and (data.text is not None or data.done is not None):
            await planner_work.sync_focus(db, user.id, data.stream, week, today, text=data.text, done=data.done)

    await _db_run(db, work)
    parsed = await planner_store.week_objectives(db, user.id, week, streams)
    return objectives_response(parsed, streams, today, cal.week_start)


async def _quarter(db: AsyncSession, user: User, today: date) -> QuarterResponse:
    label = quarter_for(today)
    await _db_run(db, lambda: plan_v2.carry_streams(db, user.id, today))  # a new quarter starts with last quarter's blocks
    data = await planner_store.quarter_data(db, user.id, label)
    if data is None:  # a new account has no plan yet: start this quarter with the placeholder objective
        await _db_run(db, lambda: planner_work.ensure_quarter(db, user.id, label))
        data = await planner_store.quarter_data(db, user.id, label)
    return quarter_response(data, label, today)


@router.get("/quarter", response_model=QuarterResponse)
async def get_quarter(user: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    """This quarter's objective, goals and month checkpoints."""
    cal = await _calendar(db, user)
    today = cal.today
    return await _quarter(db, user, today)


def _fields(data: StreamFieldsIn) -> dict[str, str]:
    out = {k: v for k, v in {"name": data.name, "color": data.color, "icon": data.icon, "slot": data.slot,
                             "goal": data.goal, "status": data.status}.items() if v is not None}
    if data.weekly is not None:
        out["weekly"] = "yes" if data.weekly else "no"
    out.update(data.checkpoints or {})
    return out


def _lists(data: StreamFieldsIn):
    """The goal's lines and the months' lines from a stream request, as plain dicts (None where the request leaves them alone)."""
    goal = None if data.goal_checklist is None else [i.model_dump() for i in data.goal_checklist]
    months = None if data.month_checklists is None else {m: [i.model_dump() for i in items] for m, items in data.month_checklists.items()}
    return goal, months


@router.put("/quarter", response_model=QuarterResponse)
async def put_super_objective(data: SuperObjectiveIn, user: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    cal = await _calendar(db, user)
    today = cal.today
    label = quarter_for(today)
    await _db_run(db, lambda: planner_work.set_super_objective(db, user.id, label, data.text, data.arabic))
    return await _quarter(db, user, today)


@router.put("/quarter/stream", response_model=QuarterResponse)
async def put_stream(data: StreamFieldsIn, user: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    cal = await _calendar(db, user)
    today = cal.today
    label = quarter_for(today)
    fields = _fields(data)
    if not fields and data.goal_checklist is None and not data.month_checklists:
        raise HTTPException(status_code=422, detail="nothing to change")
    await _db_run(db, lambda: planner_work.update_stream(db, user.id, label, data.stream, fields, *_lists(data)))
    return await _quarter(db, user, today)


@router.put("/quarter/stream/item", response_model=QuarterResponse)
async def put_stream_item(data: StreamItemTickIn, user: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    """Tick or untick one line of a stream's goal or of one of its months."""
    cal = await _calendar(db, user)
    today = cal.today
    await _db_run(db, lambda: planner_work.toggle_stream_item(db, user.id, quarter_for(today), data.stream, data.scope, data.id, data.done))
    return await _quarter(db, user, today)


@router.post("/quarter/stream", response_model=QuarterResponse)
async def post_stream(data: StreamAddIn, user: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    cal = await _calendar(db, user)
    today = cal.today
    label = quarter_for(today)
    fields = _fields(data)
    await _db_run(db, lambda: planner_work.add_stream(db, user.id, label, data.stream, fields, *_lists(data)))
    return await _quarter(db, user, today)


@router.get("/weekly-log", response_model=WeeklyLog)
async def get_weekly_log(week: str | None = Query(default=None, pattern=r"^\d{4}-W\d{2}$"), user: User = Depends(get_current_user),
                         db: AsyncSession = Depends(get_db)):
    """One configured week (default this week) of tasks under the stream each belongs to, for the Plan page's weekly log."""
    try:
        cal = await _calendar(db, user)
        today, week_start = cal.today, cal.week_start
        return await capture_tasks.weekly_log(db, user.id, today, week, week_start)
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc))


@router.get("/pipelines", response_model=PipelinesResponse)
async def get_pipelines(include_archived_done: bool = Query(default=False),
                        user: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    """Every stream's pipeline. Archived items are left out; `include_archived_done` keeps the archived finished ones (reports)."""
    cal = await _calendar(db, user)
    today, week_start = cal.today, cal.week_start
    await _db_run(db, lambda: plan_v2.carry_streams(db, user.id, today))
    streams = await planner_store.streams_for(db, user.id, today)
    items = await planner_store.with_subtasks(db, user.id, await planner_store.pipeline_items(db, user.id, today, include_archived_done))
    return pipelines_response(streams, items, today, await planner_store.ended_goals(db, user.id, today, items),
                              await planner_products.grouped(db, user.id), await plan_v2.quarter_goals(db, user.id, today), week_start=week_start)


async def _known_stream(db: AsyncSession, user: User, stream: str, today: date) -> None:
    streams = await planner_store.streams_for(db, user.id, today)
    if stream not in {s.id for s in streams if s.goal and not s.archived}:
        raise HTTPException(status_code=422, detail=f"unknown stream '{stream}'")


@router.post("/pipeline/{stream}/items", response_model=EditResponse)
async def post_pipeline_items(stream: str, data: PipelineAddIn, user: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    cal = await _calendar(db, user)
    today = cal.today
    await _known_stream(db, user, stream, today)
    return await _day_write(db, lambda: planner_work.add_items(db, user.id, stream, data.texts, data.lane, today, data.descriptions))


@router.put("/pipeline/move", response_model=EditResponse)
async def put_pipeline_move(data: PipelineMoveIn, user: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    cal = await _calendar(db, user)
    today = cal.today
    await _known_stream(db, user, data.stream, today)
    week = week_for(today, cal.week_start)[2]
    streams = await planner_store.streams_for(db, user.id, today)

    async def work():
        # A swept (archived) win is reachable here: the weekly report reopens it (it leaves the Archive); an archived open item is not.
        item = await planner_work.item_row(db, user.id, data.stream, data.line, archived_done=True)
        if item.focus_week == week and (data.lane == "done") != item.done:  # finishing the small domino ticks the objective
            await planner_work.update_objective(db, user.id, today, data.stream, None, data.lane == "done", None, streams, week_start=cal.week_start)
        await planner_work.move_item(db, user.id, data.stream, data.line, data.lane, today, archived_done=True)

    return await _day_write(db, work)


@router.put("/pipeline/focus", response_model=EditResponse)
async def put_pipeline_focus(data: PipelineRefIn, user: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    """Make a pipeline item this week's small domino: it goes to Now and the objective line follows."""
    cal = await _calendar(db, user)
    today = cal.today
    await _known_stream(db, user, data.stream, today)
    week = week_for(today, cal.week_start)[2]
    streams = await planner_store.streams_for(db, user.id, today)

    async def work():
        item = await planner_work.item_row(db, user.id, data.stream, data.line)
        await planner_work.update_objective(db, user.id, today, data.stream, item.text, False, item.checkpoint or "", streams, week_start=cal.week_start)
        await planner_work.set_focus(db, user.id, data.stream, data.line, week, today)

    return await _day_write(db, work)


@router.put("/pipeline/checkpoint", response_model=EditResponse)
async def put_pipeline_checkpoint(data: PipelineCheckpointIn, user: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    cal = await _calendar(db, user)
    today = cal.today
    await _known_stream(db, user, data.stream, today)
    return await _day_write(db, lambda: planner_work.set_checkpoint(db, user.id, data.stream, data.line, data.checkpoint or None, today))


@router.put("/pipeline/goal", response_model=EditResponse)
async def put_pipeline_goal(data: PipelineGoalIn, user: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    """Nest an item under one of its block's quarter goals, or un-nest it (goal_ref null)."""
    cal = await _calendar(db, user)
    today = cal.today
    await _known_stream(db, user, data.stream, today)
    return await _day_write(db, lambda: plan_v2.set_goal(db, user.id, data.stream, data.line, data.goal_ref, today))


@router.put("/pipeline/products", response_model=EditResponse)
async def put_pipeline_products(data: PipelineProductsIn, user: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    """Set which of the block's products a task has (its other tags stay)."""
    cal = await _calendar(db, user)
    await _known_stream(db, user, data.stream, cal.today)

    async def work():
        row = await planner_work.item_row(db, user.id, data.stream, data.line)
        await planner_products.set_task_products(db, user.id, data.stream, row, data.products)

    return await _day_write(db, work)


@router.post("/pipeline/to-habit", response_model=HabitFromTaskResponse)
async def post_pipeline_to_habit(data: PipelineRefIn, user: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    """Make a task a habit and delete the task, in one transaction (name, block, 3 a week, installing, from today, same goal)."""
    cal = await _calendar(db, user)
    today = cal.today
    await _known_stream(db, user, data.stream, today)
    week = week_for(today, cal.week_start)[2]
    streams = await planner_store.streams_for(db, user.id, today)

    async def work():
        item = await planner_work.item_row(db, user.id, data.stream, data.line)
        habit = await planner_habits.from_task(db, user.id, today, item)
        if item.focus_week == week:
            await planner_work.update_objective(db, user.id, today, data.stream, "", None, "", streams, week_start=cal.week_start)
        await planner_work.remove_item(db, user.id, data.stream, data.line)
        return habit.id

    habit_id = await _db_run(db, work)
    return HabitFromTaskResponse(**(await _habits(db, user)).model_dump(), habit_id=habit_id)


@router.post("/pipeline/to-blocker", response_model=BlockerFromTaskResponse)
async def post_pipeline_to_blocker(data: PipelineRefIn, user: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    """Convert a pipeline task into an open blocker in the same stream and delete the task, in one transaction."""
    cal = await _calendar(db, user)
    today = cal.today
    await _known_stream(db, user, data.stream, today)
    streams = await planner_store.streams_for(db, user.id, today)

    async def work():
        entry = await planner_work.task_to_blocker(db, user.id, data.stream, data.line, today, streams, week_start=cal.week_start)
        return entry.id, entry.ext_id

    entry_id, blocker_id = await _db_run(db, work)
    return BlockerFromTaskResponse(commit="db", day=None, entry_id=entry_id, blocker_id=blocker_id)


@router.put("/plan/goals", response_model=EditResponse)
async def put_plan_goals(data: PlanGoalsIn, user: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    """Replace a block's goal lines in a quarter: the current one or a later one (an absent quarter row is created, carrying the
    blocks of the latest earlier quarter with empty goals). A line's `product` must be a product of the block, else 422."""
    cal = await _calendar(db, user)
    today = cal.today
    await _known_stream(db, user, data.stream, today)
    await _db_run(db, lambda: plan_v2.set_quarter_goals(db, user.id, data.stream, data.quarter, [g.model_dump() for g in data.goals], today))
    return EditResponse(commit="db", day=None)


# --- Products of a block ------------------------------------------------------------------------------------------

@router.get("/products", response_model=ProductsResponse)
async def get_products(block: str | None = None, user: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    """The owner's products, optionally of one block, with how many tasks and goal lines carry each."""
    return ProductsResponse(products=await planner_products.listing(db, user.id, block))


@router.post("/products", response_model=ProductsResponse, status_code=201)
async def post_product(data: ProductIn, user: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    """Add a product to a block; the slug comes from the name. A slug the block already has is a 409."""
    await _db_run(db, lambda: planner_products.create(db, user.id, data.block, data.name))
    return ProductsResponse(products=await planner_products.listing(db, user.id, data.block))


@router.put("/products/reorder", response_model=ProductsResponse)
async def put_products_reorder(data: ProductReorderIn, user: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    await _db_run(db, lambda: planner_products.reorder(db, user.id, data.block, data.ids))
    return ProductsResponse(products=await planner_products.listing(db, user.id, data.block))


@router.put("/products/{product_id}", response_model=ProductsResponse)
async def put_product(product_id: int, data: ProductRenameIn, user: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    """Rename (name and slug). The new slug replaces the old one on the block's tasks and goal lines, all in one transaction."""
    row = await _db_run(db, lambda: planner_products.rename(db, user.id, product_id, data.name))
    return ProductsResponse(products=await planner_products.listing(db, user.id, row.block))


@router.delete("/products/{product_id}", response_model=ProductDeleteResponse)
async def delete_product(product_id: int, user: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    """Delete a product and its tag on the block's tasks and goal lines; the tasks and goals stay."""
    async def work():
        row = await planner_products._find(db, user.id, product_id)
        return row.block, await planner_products.delete(db, user.id, product_id)

    block, counts = await _db_run(db, work)
    return ProductDeleteResponse(products=await planner_products.listing(db, user.id, block), **counts)


@router.put("/pipeline/label", response_model=EditResponse)
async def put_pipeline_label(data: PipelineLabelIn, user: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    """Label an item with a month ('YYYY-MM') or a day; neither clears it. The legacy month checkpoint follows."""
    cal = await _calendar(db, user)
    today = cal.today
    await _known_stream(db, user, data.stream, today)
    return await _day_write(db, lambda: plan_v2.set_label(db, user.id, data.stream, data.line, data.month, data.day, today))


@router.put("/pipeline/reorder", response_model=EditResponse)
async def put_pipeline_reorder(data: PipelineReorderIn, user: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    """Move an item one place up or down among its block's items in the same lane."""
    cal = await _calendar(db, user)
    await _known_stream(db, user, data.stream, cal.today)
    return await _day_write(db, lambda: plan_v2.reorder(db, user.id, data.stream, data.line, data.direction))


@router.put("/pipeline/text", response_model=EditResponse)
async def put_pipeline_text(data: PipelineTextIn, user: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    cal = await _calendar(db, user)
    today = cal.today
    await _known_stream(db, user, data.stream, today)
    # archived_done: the weekly report renames a swept win too; an archived open item stays out of reach.
    return await _day_write(db, lambda: planner_work.set_text(db, user.id, data.stream, data.line, data.text, today, archived_done=True))


@router.put("/pipeline/description", response_model=EditResponse)
async def put_pipeline_description(data: PipelineDescriptionIn, user: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    cal = await _calendar(db, user)
    await _known_stream(db, user, data.stream, cal.today)
    return await _day_write(db, lambda: planner_work.set_description(db, user.id, data.stream, data.line, data.description))


@router.put("/pipeline/blocked-by", response_model=EditResponse)
async def put_pipeline_blocked_by(data: PipelineBlockedByIn, user: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    cal = await _calendar(db, user)
    await _known_stream(db, user, data.stream, cal.today)
    return await _day_write(db, lambda: planner_work.set_blocked_by(db, user.id, data.stream, data.line, data.ids))


@router.post("/pipeline/remove", response_model=EditResponse)
async def post_pipeline_remove(data: PipelineRefIn, user: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    cal = await _calendar(db, user)
    today = cal.today
    await _known_stream(db, user, data.stream, today)
    week = week_for(today, cal.week_start)[2]
    streams = await planner_store.streams_for(db, user.id, today)

    async def work():
        item = await planner_work.item_row(db, user.id, data.stream, data.line)
        if item.focus_week == week:
            await planner_work.update_objective(db, user.id, today, data.stream, "", None, "", streams, week_start=cal.week_start)
        await planner_work.remove_item(db, user.id, data.stream, data.line)

    return await _day_write(db, work)


# --- Stream notebooks: ideas, meetings, blockers ------------------------------------------------------------------

@router.get("/notebooks", response_model=NotebooksResponse)
async def get_notebooks(user: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    cal = await _calendar(db, user)
    streams = await planner_store.streams_for(db, user.id, cal.today)
    return notebooks_response(streams, await planner_store.notebook_entries(db, user.id))


@router.post("/notebook/{stream}/entries", response_model=EditResponse)
async def post_notebook_entry(stream: str, data: NotebookAddIn, user: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    cal = await _calendar(db, user)
    today = cal.today
    await _known_stream(db, user, stream, today)
    return await _day_write(db, lambda: planner_work.add_entry(db, user.id, stream, data.kind, data.title, data.body, today))


@router.put("/notebook/entry", response_model=EditResponse)
async def put_notebook_entry(data: NotebookEditIn, user: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    cal = await _calendar(db, user)
    await _known_stream(db, user, data.stream, cal.today)
    return await _day_write(db, lambda: planner_work.set_entry(db, user.id, data.stream, data.line, data.title, data.body))


@router.put("/notebook/blocker", response_model=EditResponse)
async def put_notebook_blocker(data: NotebookBlockerIn, user: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    cal = await _calendar(db, user)
    await _known_stream(db, user, data.stream, cal.today)
    return await _day_write(db, lambda: planner_work.set_blocker(db, user.id, data.stream, data.line, data.open))


@router.post("/notebook/remove", response_model=EditResponse)
async def post_notebook_remove(data: PipelineRefIn, user: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    cal = await _calendar(db, user)
    await _known_stream(db, user, data.stream, cal.today)
    return await _day_write(db, lambda: planner_work.remove_entry(db, user.id, data.stream, data.line))


@router.post("/notebook/to-task", response_model=TaskFromNoteResponse)
async def post_notebook_to_task(data: NotebookToTaskIn, user: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    """Convert a notebook blocker into a pipeline task in the same stream, clean dangling blocked_by refs, and remove the blocker."""
    cal = await _calendar(db, user)
    today = cal.today
    await _known_stream(db, user, data.stream, today)

    async def work():
        task = await planner_work.blocker_to_task(db, user.id, data.stream, data.line, data.lane, today)
        return task.id

    item_id = await _db_run(db, work)
    return TaskFromNoteResponse(commit="db", day=None, item_id=item_id)


# --- Habits ---------------------------------------------------------------

async def _habits(db: AsyncSession, user: User) -> HabitsResponse:
    cal = await _calendar(db, user)
    today = cal.today
    return HabitsResponse(today=today, installing_limit=planner_habits.INSTALLING_LIMIT,
                          habits=await planner_habits.list_habits(db, user.id, today, week_start=cal.habit_week_start))


@router.get("/habits", response_model=HabitsResponse)
async def get_habits(user: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    return await _habits(db, user)


@router.post("/habits", response_model=HabitsResponse)
async def post_habit(data: HabitIn, user: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    cal = await _calendar(db, user)
    today = cal.today
    await _db_run(db, lambda: planner_habits.add_habit(db, user.id, today, data.model_dump()))
    return await _habits(db, user)


@router.put("/habits/{habit_id}", response_model=HabitsResponse)
async def put_habit(habit_id: int, data: HabitFieldsIn, user: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    cal = await _calendar(db, user)
    today = cal.today
    fields = data.model_dump(exclude_none=True, exclude={"clear_stream", "clear_goal", "force"})
    if data.clear_stream:
        fields["stream"] = None
    if data.clear_goal or data.clear_stream:
        fields["goal_ref"] = None
    await _db_run(db, lambda: planner_habits.update_habit(db, user.id, today, habit_id, fields, data.force, week_start=cal.habit_week_start))
    return await _habits(db, user)


@router.delete("/habits/{habit_id}", response_model=HabitsResponse)
async def delete_habit(habit_id: int, user: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    await _db_run(db, lambda: planner_habits.remove_habit(db, user.id, habit_id))
    return await _habits(db, user)


@router.put("/habits/{habit_id}/check", response_model=HabitsResponse)
async def put_habit_check(habit_id: int, data: HabitCheckIn, user: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    cal = await _calendar(db, user)
    _check_day(data.day, cal.today)
    await _db_run(db, lambda: planner_habits.set_check(db, user.id, habit_id, data.day, data.level))
    return await _habits(db, user)
