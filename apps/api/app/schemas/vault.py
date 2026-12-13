from datetime import date, datetime

from typing import Literal
from uuid import UUID

from pydantic import BaseModel, Field, model_serializer, model_validator

from app.schemas.capture import TaskExtrasIn


class VaultDayResponse(BaseModel):
    date: date
    mode: str
    possible: int
    blocks: dict[str, int]
    total: int
    pct: int
    focus: str | None
    log: str | None


class VaultWeekResponse(BaseModel):
    days: list[VaultDayResponse]
    totals: dict[str, int]
    week_total: int
    week_possible: int
    week_pct: int


class VaultMonthResponse(BaseModel):
    month: str
    days: list[VaultDayResponse]
    totals: dict[str, int]
    modes: dict[str, int]
    month_pct: int


class VaultBlocksSeriesResponse(BaseModel):
    range: int
    blocks: dict[str, list[int | None]]
    averages: dict[str, float]


class VaultStreakEntry(BaseModel):
    current: int
    longest: int


class VaultStreaksResponse(BaseModel):
    streaks: dict[str, VaultStreakEntry]


class ScheduleBlockResponse(BaseModel):
    block: str
    start: str
    end: str
    what: str
    stream: str | None = None


class VaultScheduleResponse(BaseModel):
    meta: dict
    days: dict[str, list[ScheduleBlockResponse]]
    errors: list[str]


class DaysStatus(BaseModel):
    days: int  # days the user has logged


class ModeIn(BaseModel):
    mode: str


class VoteIn(BaseModel):
    block: str
    stars: int


class NoteIn(BaseModel):
    section: str  # e.g. "OT"
    span: str  # e.g. "06:00-16:03"
    text: str


class EditAccessResponse(BaseModel):
    allowed: bool


class EditResponse(BaseModel):
    commit: str
    day: VaultDayResponse | None


class TaskResponse(BaseModel):
    path: str
    line: int
    hash: str
    text: str
    done: bool
    stream: str | None = None
    products: list[str] = []  # tags, typed as #word in the text
    description: str = ""


class TaskToggleIn(BaseModel):
    path: str = ""
    line: int
    hash: str = ""
    done: bool


class TaskIn(BaseModel):
    text: str
    stream: str | None = None


class TaskStreamIn(BaseModel):
    """Put a task in a stream, or take it out of its stream with `stream` null."""
    line: int
    stream: str | None = None


class TaskTextIn(BaseModel):
    path: str = ""
    line: int
    hash: str = ""
    text: str


class TaskDescriptionIn(BaseModel):
    line: int
    description: str = ""


class TaskMoveIn(BaseModel):
    line: int
    from_day: date
    to_day: date


class TaskRemoveIn(BaseModel):
    path: str = ""
    line: int
    hash: str = ""


class LogEntryResponse(BaseModel):
    index: int
    hash: str
    text: str


class LogEntryIn(BaseModel):
    index: int
    hash: str = ""
    text: str


class LogEntryRemoveIn(BaseModel):
    index: int
    hash: str = ""


Month = Literal["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"]
Lane = Literal["now", "next", "backlog", "done"]
Status = Literal["active", "committed", "paused", "archived"]


class ChecklistItem(BaseModel):
    id: str
    text: str
    done: bool
    product: str | None = None  # goal lines only (Plan v3): the slug of one of the block's products; left out when empty

    @model_serializer(mode="wrap")
    def _without_empty_product(self, handler):
        data = handler(self)
        if data.get("product") is None:
            data.pop("product", None)
        return data


class ChecklistItemIn(BaseModel):
    id: str | None = None  # a new line has none; the server gives it one
    text: str
    done: bool = False
    product: str | None = None  # goal lines only: a product slug of the block; anything else is dropped (422 on PUT /plan/goals)


class StreamInfo(BaseModel):
    """What a stream looks like and where its time goes; defined by its section in the quarter note."""
    stream: str
    name: str
    color: str
    icon: str
    slot: str
    weekly: bool
    status: str


class ObjectiveItem(BaseModel):
    stream: str
    name: str
    color: str
    icon: str
    text: str
    done: bool
    checkpoint: Month | None = None


class ObjectivesResponse(BaseModel):
    week: str  # "2026-W41"
    period: str  # "2026-10-04/2026-10-10"
    items: list[ObjectiveItem]


class GoalItem(BaseModel):
    title: str
    value: str
    caption: str
    checklist: list[ChecklistItem] = []
    progress: int | None  # 0-100: from the checklist when there is one, else the number typed in; None when neither


class GoalsResponse(BaseModel):
    items: list[GoalItem]


class GoalIn(BaseModel):
    title: str
    value: str
    caption: str = ""
    progress: int | None = None
    checklist: list[ChecklistItemIn] = []


class GoalItemTickIn(BaseModel):
    id: str
    done: bool


class GoalsIn(BaseModel):
    items: list[GoalIn]


class ObjectiveIn(BaseModel):
    stream: str
    text: str | None = None
    done: bool | None = None
    checkpoint: Month | Literal[""] | None = None  # "" clears it

    @model_validator(mode="after")
    def _something_to_change(self):
        if self.text is None and self.done is None and self.checkpoint is None:
            raise ValueError("give text, done and/or checkpoint")
        return self


# --- Quarter and pipelines ---------------------------------------------------------------------------------------

class QuarterCheckpoint(BaseModel):
    month: Month
    text: str  # the lines joined, for anything that only shows text
    checklist: list[ChecklistItem] = []


class QuarterStream(StreamInfo):
    goal: str  # the goal's lines joined
    goal_checklist: list[ChecklistItem] = []
    checkpoints: list[QuarterCheckpoint]


class QuarterResponse(BaseModel):
    quarter: str  # "2026-Q4"
    starts: str | None
    ends: str | None
    objective: str
    objective_ar: str
    week_of_quarter: int
    weeks_in_quarter: int
    current_month: Month
    months: list[Month]
    colors: list[str]
    icons: list[str]
    streams: list[QuarterStream]


class SuperObjectiveIn(BaseModel):
    text: str
    arabic: str | None = None


class StreamFieldsIn(BaseModel):
    """Fields of one stream to change; month checkpoints go in `checkpoints` keyed by month."""
    stream: str
    name: str | None = None
    color: str | None = None
    icon: str | None = None
    slot: str | None = None
    weekly: bool | None = None
    goal: str | None = None  # plain text: becomes a single line
    status: Status | None = None
    checkpoints: dict[Month, str] | None = None
    goal_checklist: list[ChecklistItemIn] | None = None  # replaces the goal's lines
    month_checklists: dict[Month, list[ChecklistItemIn]] | None = None  # replaces the lines of the months given


class StreamItemTickIn(BaseModel):
    stream: str
    scope: str  # "goal" or a month key
    id: str
    done: bool


class StreamAddIn(StreamFieldsIn):
    name: str


class PipelineItem(BaseModel):
    line: int
    hash: str
    text: str
    description: str = ""  # free notes kept as indented lines under the task
    blocked_by: list[str] = []  # ids of notebook blockers this item waits on
    lane: Lane
    checkpoint: Month | None
    added: str | None
    done_on: str | None
    focus: str | None  # week label when this item is that week's small domino
    product: str | None = None  # the first of products, kept for older clients
    products: list[str] = []  # the parts of the block it belongs to, from a [product:: X, Y] field
    done: bool
    age_days: int
    goal_ref: str | None = None  # id of the quarter goal line this item is nested under
    label_month: str | None = None  # "2026-11"
    label_date: str | None = None  # a day, ISO; never together with label_month
    subtasks: int = 0  # how many sub-tasks (checklist lines) it has
    stale: bool
    # capture extras (docs/capture-api.md), for the Plan cards; tracked_seconds is 0 when none is banked
    link: str | None = None
    deadline_at: datetime | None = None
    tracked_seconds: int = 0
    timer_started_at: datetime | None = None


class EndedGoal(BaseModel):
    """A goal line of an earlier quarter that some item of the stream is still nested under."""
    id: str
    text: str
    quarter: str  # "2026-Q3"


class ProductOut(BaseModel):
    id: int
    block: str
    slug: str
    name: str
    position: int
    tasks: int = 0  # tasks of the block carrying it (filled by GET /products, 0 on the pipelines read)
    goals: int = 0  # goal lines carrying it


class QuarterGoals(BaseModel):
    """The goal lines of one block in one quarter (this one or a later one)."""
    quarter: str  # "2027-Q1"
    goals: list[ChecklistItem]


class PipelineStreamData(StreamInfo):
    items: list[PipelineItem]
    ended_goals: list[EndedGoal] = []
    products: list[ProductOut] = []
    quarter_goals: list[QuarterGoals] = []  # current and later quarters that have a row for this block


class PipelinesResponse(BaseModel):
    week: str  # the current week, '2026-W41': items with focus == week are this week's small dominoes
    now_limit: int
    stale_days: int
    streams: list[PipelineStreamData]
    quarters: list[str] = []  # the quarter tabs: this one, the next, and any later one with goals


class ProductsResponse(BaseModel):
    products: list[ProductOut]


class ProductDeleteResponse(ProductsResponse):
    tasks: int  # tasks that lost the tag
    goals: int  # goal lines that lost it


class ProductIn(BaseModel):
    block: str
    name: str


class ProductRenameIn(BaseModel):
    name: str


class ProductReorderIn(BaseModel):
    block: str
    ids: list[int]


class PlanGoalsIn(BaseModel):
    """Replace the goal lines of a block in one quarter (this or a later one; a missing quarter row is created)."""
    stream: str
    quarter: str
    goals: list[ChecklistItemIn]


class PipelineAddIn(BaseModel):
    texts: list[str]
    descriptions: list[str] | None = None  # optional notes, one per text
    lane: Lane = "backlog"


class PipelineRefIn(BaseModel):
    stream: str
    line: int
    hash: str = ""


class PipelineMoveIn(PipelineRefIn):
    lane: Lane


class PipelineCheckpointIn(PipelineRefIn):
    checkpoint: Month | Literal[""]


class PipelineGoalIn(PipelineRefIn):
    goal_ref: str | None = None  # a goal line id of the stream this quarter; None = not nested


class PipelineLabelIn(PipelineRefIn):
    """Exactly one label, or none to clear it: a month 'YYYY-MM' or a day."""
    month: str | None = Field(default=None, pattern=r"^[0-9]{4}-(0[1-9]|1[0-2])$")
    day: date | None = None


class PipelineReorderIn(PipelineRefIn):
    direction: Literal["up", "down"]


class PipelineProductsIn(PipelineRefIn):
    products: list[str]  # product slugs of the task's block; replaces the task's product tags, other tags stay


class PipelineTextIn(PipelineRefIn):
    text: str


class PipelineDescriptionIn(PipelineRefIn):
    description: str



class CalendarEventResponse(BaseModel):
    id: str | None = None  # Google event id; present only on events that can be moved or deleted
    title: str
    calendar: str
    color: str | None
    all_day: bool
    location: str | None
    meeting_url: str | None = None  # https Zoom / Meet / Teams link found on the event
    start_min: int | None  # minutes since local midnight; None for all-day events
    end_min: int | None


class CalendarEventEntry(CalendarEventResponse):
    """An event read from a feed."""
    uid: str | None = None  # the iCal UID (Google: iCalUID)
    instance: str | None = None  # one occurrence of a repeating event: its original start
    key: str | None = None  # names the event for overlays: uid, uid|instance, or t|title|day|start without a UID


class CalendarEventIn(BaseModel):
    title: str = Field(min_length=1, max_length=200)
    start: str = Field(pattern=r"^([01]\d|2[0-3]):[0-5]\d$")  # local HH:MM
    end: str = Field(pattern=r"^([01]\d|2[0-3]):[0-5]\d$")
    location: str | None = Field(default=None, max_length=200)


class CalendarEventMoveIn(BaseModel):
    day: date
    start: str | None = Field(default=None, pattern=r"^([01]\d|2[0-3]):[0-5]\d$")  # local HH:MM; both omitted = an all-day event
    end: str | None = Field(default=None, pattern=r"^([01]\d|2[0-3]):[0-5]\d$")


class CalendarEventChangeResponse(BaseModel):
    ok: bool = True


class GoogleStatusResponse(BaseModel):
    configured: bool
    connected: bool
    email: str | None


class GoogleConnectResponse(BaseModel):
    url: str


class CalendarEventsResponse(BaseModel):
    events: list[CalendarEventEntry]
    errors: list[str]


NotebookKind = Literal["idea", "meeting", "blocker"]


class NotebookEntry(BaseModel):
    line: int
    id: str | None  # stable across renames; None only until the note is next written
    hash: str
    kind: NotebookKind
    title: str
    date: str | None
    body: str
    open: bool | None  # blockers only: True until cleared
    url: str | None  # the first URL in the body, if any


class NotebookStreamData(StreamInfo):
    entries: list[NotebookEntry]


class NotebooksResponse(BaseModel):
    streams: list[NotebookStreamData]


class NotebookAddIn(BaseModel):
    kind: NotebookKind
    title: str = ""
    body: str = ""


class NotebookEditIn(PipelineRefIn):
    title: str
    body: str


class NotebookBlockerIn(PipelineRefIn):
    open: bool


class NotebookToTaskIn(PipelineRefIn):
    lane: Literal["now", "next", "backlog"] = "next"


class TaskFromNoteResponse(EditResponse):
    item_id: int


class BlockerFromTaskResponse(EditResponse):
    entry_id: int
    blocker_id: str


class PipelineBlockedByIn(PipelineRefIn):
    ids: list[str]


class BlockConfig(BaseModel):
    key: str
    label: str
    ring_name: str
    color: str
    counts_for_stars: bool
    archived: bool


class BlocksConfigResponse(BaseModel):
    blocks: list[BlockConfig]


class BlocksConfigIn(BaseModel):
    blocks: list[BlockConfig]


class ScheduleRowIn(BaseModel):
    block: str
    start: str
    end: str
    what: str = ""
    stream: str | None = None


class ScheduleMetaIn(BaseModel):
    city: str | None = None
    lat: float | None = None
    lon: float | None = None
    tz: str
    method: str
    madhab: str
    weekend_days: list[str]
    week_start: int = Field(default=6, ge=0, le=6, strict=True)  # Sunday; only a client that sends it saves it


class ScheduleConfigIn(BaseModel):
    meta: ScheduleMetaIn
    weekday: list[ScheduleRowIn]
    weekend: list[ScheduleRowIn]


class PinIn(BaseModel):
    key: str = Field(min_length=3, max_length=400, pattern=r"^[et]:")
    pinned: bool


class FeedIn(BaseModel):
    name: str
    url: str


class FeedResponse(BaseModel):
    id: int
    name: str
    host: str
    color: str | None = None
    email: str | None = None


class HabitWeek(BaseModel):
    start: date
    count: int
    pct: int
    current: bool


class HabitResponse(BaseModel):
    id: int
    name: str
    block: str
    anchor: str
    per_week: int
    minimum: str
    stage: str
    stream: str | None = None
    plan_block: str | None = None  # the Plan block: `stream`, else `block` when that is a Plan block slug of this quarter
    goal_ref: str | None = None  # a goal line of the Plan block (this quarter or later)
    gate_pct: int
    gate_weeks: int
    trip_pct: int | None = None
    trip_weeks: int | None = None
    started_on: date
    today: str | None = None
    streak: int
    gate_run: int
    gate_met: bool
    tripwire: str | None = None
    weeks: list[HabitWeek]
    days: dict[str, str]


class HabitsResponse(BaseModel):
    today: date
    installing_limit: int
    habits: list[HabitResponse]


class HabitFromTaskResponse(HabitsResponse):
    habit_id: int


class HabitIn(BaseModel):
    name: str
    block: str
    anchor: str = ""
    per_week: int = 7
    minimum: str = ""
    stream: str | None = None
    goal_ref: str | None = None


class HabitFieldsIn(BaseModel):
    name: str | None = None
    block: str | None = None
    anchor: str | None = None
    per_week: int | None = None
    minimum: str | None = None
    stage: str | None = None
    stream: str | None = None
    gate_pct: int | None = None
    gate_weeks: int | None = None
    trip_pct: int | None = None
    trip_weeks: int | None = None
    goal_ref: str | None = None
    clear_stream: bool = False
    clear_goal: bool = False
    force: bool = False


class HabitCheckIn(BaseModel):
    day: date
    level: str | None = None


# --- Items: own tasks and annotated calendar events ------------------------------------------------------------

ItemStatus = Literal["open", "done", "skipped"]
WEEK_PATTERN = r"^\d{4}-W\d{2}$"


class ItemFieldsIn(BaseModel):
    """What a user can add to any item, own or calendar. Only the fields sent change. Tags may also be typed as #word in the notes."""
    status: ItemStatus | None = None
    weight: int | None = Field(default=None, ge=0, le=3)
    stream: str | None = None  # null takes the item out of its stream
    products: list[str] | None = Field(default=None, max_length=12)
    description: str | None = Field(default=None, max_length=4000)
    checklist: list[ChecklistItemIn] | None = Field(default=None, max_length=50)


class ItemCreateIn(ItemFieldsIn, TaskExtrasIn):
    day: date | None = None  # a scheduled item ...
    lane: Literal["now", "next", "backlog"] | None = None  # ... or an undated one in this lane of its stream's pipeline (send `stream`); a login sends exactly one (the route checks), a device's `lane` is ignored
    parent_id: int | None = None  # makes it a piece of another item (one level)
    client_id: UUID | None = None  # a capture client's retry key: with a device token, a repeat returns the first item (200)
    in_log: bool = False  # a login only: the Plan page's weekly log lists the item even with no stream (under "Unfiled"); a device's is ignored
    text: str = Field(min_length=1, max_length=300)
    start_min: int | None = Field(default=None, ge=0, le=1440)  # both omitted = all day
    end_min: int | None = Field(default=None, ge=0, le=1440)
    target_week: str | None = Field(default=None, pattern=WEEK_PATTERN)  # a weekly item ("2026-W50"): no day, stream optional; instead of `day` / `lane`
    est_minutes: int | None = Field(default=None, ge=1, le=1440)  # how long it should take
    day_position: int | None = Field(default=None, ge=0, le=2_147_483_647)  # order in its day's list


class ItemPatchIn(ItemFieldsIn, TaskExtrasIn):
    objective_week: str | None = Field(default=None, pattern=WEEK_PATTERN)  # explicitly pull or archive this standalone weekly objective
    text: str | None = Field(default=None, min_length=1, max_length=300)
    day: date | None = None  # reschedules: sets the scheduled date, leaves due and start dates alone (an undated item takes the day)
    parent_id: int | None = None  # a piece of another item; send null to unlink
    in_log: bool = False  # the edit comes from the weekly log: #slug in `text` names a product of the stream, `products` must be the stream's, a new stream drops the others
    done_on: date | None = None  # the day a finished item counts for (the weekly log files it there); 422 for an item that is not done
    lane: Literal["now", "next", "backlog"] | None = None  # moves an open item into this lane of its stream's pipeline, undated; null (with `day`) takes a pipeline item back out
    start_min: int | None = Field(default=None, ge=0, le=1440)  # send both null to make it all day
    end_min: int | None = Field(default=None, ge=0, le=1440)
    archived: bool | None = None  # true archives (off every active view, still counted in reports); false restores
    target_week: str | None = Field(default=None, pattern=WEEK_PATTERN)  # into that week's bucket (off its day, no time); null takes it out
    est_minutes: int | None = Field(default=None, ge=1, le=1440)  # null clears the estimate
    day_position: int | None = Field(default=None, ge=0, le=2_147_483_647)


class OverlayIn(ItemFieldsIn):
    key: str = Field(min_length=1, max_length=400)  # the event's `key` from GET /vault/items
    title: str | None = Field(default=None, max_length=300)  # cached for orphans and exports; the feed's title always shows
    calendar: str | None = Field(default=None, max_length=120)
    day: date | None = None  # the day the event was seen on


class ItemResponse(BaseModel):
    """One item on one day. Own items (`kind` task) have an `id`; calendar items (`kind` event) a `key` and the feed's fields."""
    kind: Literal["task", "event"]
    id: int | None = None
    key: str | None = None
    day: date | None
    title: str
    status: ItemStatus
    done: bool
    weight: int
    stream: str | None
    products: list[str]
    description: str
    checklist: list[ChecklistItem]
    all_day: bool
    start_min: int | None
    end_min: int | None
    # own items
    due_on: date | None = None
    scheduled_on: date | None = None
    start_on: date | None = None
    path: str | None = None
    # capture extras of an own item (docs/capture-api.md); tracked_seconds is 0 when none is banked
    link: str | None = None
    deadline_at: datetime | None = None
    tracked_seconds: int = 0
    timer_started_at: datetime | None = None
    # pipeline fields of an own item (null for a plain task)
    lane: Lane | None = None
    focus_week: str | None = None
    checkpoint: str | None = None
    parent_id: int | None = None
    # archive, weekly bucket and estimate of an own item
    archived_at: datetime | None = None
    target_week: str | None = None
    est_minutes: int | None = None
    completed_at: datetime | None = None
    rollover_count: int = 0
    day_position: int | None = None
    done_on: date | None = None  # the day an own item was finished
    # calendar items
    annotated: bool | None = None
    event_id: str | None = None  # Google event id, for moving or deleting through /vault/events
    uid: str | None = None
    instance: str | None = None
    calendar: str | None = None
    color: str | None = None
    location: str | None = None
    meeting_url: str | None = None


class UndatedItemResponse(ItemResponse):
    pieces: int = 0  # how many items are linked to this one as pieces
    origin: str | None = None  # the migrated row it came from, 'pipeline:7' (null for items made since)


class UndatedItemsResponse(BaseModel):
    items: list[UndatedItemResponse]  # pipeline items with no day, by stream and pipeline order


class OverlayResponse(BaseModel):
    key: str
    calendar: str
    title: str
    day: date | None
    annotated: bool
    status: ItemStatus
    done: bool
    weight: int
    stream: str | None
    products: list[str]
    description: str
    checklist: list[ChecklistItem]


class ItemsResponse(BaseModel):
    items: list[ItemResponse]  # by day, all day first, then by start
    orphans: list[OverlayResponse]  # annotations whose event no longer shows, only claimed when every feed was read
    errors: list[str]
    week_items: list[ItemResponse] = []  # with `week`: that week's unarchived own items (its bucket plus its scheduled days)


class ArchiveResponse(BaseModel):
    items: list[ItemResponse]  # newest archive first
    total: int
    limit: int
    offset: int


BatchAction = Literal["archive", "restore", "move_today", "move_week", "done", "skip"]


class ItemBatchIn(BaseModel):
    action: BatchAction
    ids: list[int] = Field(min_length=1, max_length=200)
    day: date | None = None  # move_today / restore: the day (default today; restore keeps the item where it was)
    target_week: str | None = Field(default=None, pattern=WEEK_PATTERN)  # move_week / restore: the week (default this week)


class ItemBatchResponse(BaseModel):
    action: BatchAction
    items: list[ItemResponse]  # in the order sent


class ItemReorderIn(BaseModel):
    ids: list[int] = Field(min_length=1, max_length=200)  # the day's items in their new order


class ItemReorderResponse(BaseModel):
    items: list[ItemResponse]


class RhythmPoint(BaseModel):
    date: date
    value: float | None  # 0-1: the 14-day mode-normalized consistency; null before the first logged day
    rest: bool  # an off / minimal day: it never breaks the rhythm


class AlignmentPoint(BaseModel):
    date: date
    completed: int  # own items finished that day (archived ones included)
    aligned: int  # of those, the ones linked to a stream
    share: float | None  # aligned / completed; null on a day with none


class WinItem(BaseModel):
    id: int
    title: str
    stream: str | None
    archived: bool


class DayWins(BaseModel):
    date: date
    count: int
    items: list[WinItem]  # at most 12, archived ones included


class ProgressSummaryResponse(BaseModel):
    range: int
    start: date
    end: date
    days: list[VaultDayResponse]  # logged days in the range, oldest first
    averages: dict[str, float]  # stars per block over the range's logged votes
    streaks: dict[str, VaultStreakEntry]
    rhythm: list[RhythmPoint]  # one per day of the range
    alignment: list[AlignmentPoint]  # days with a finished item only
    wins: list[DayWins]  # days with a finished item only


class VisualItem(BaseModel):
    id: int
    title: str
    stream: str | None
    done: bool
    status: ItemStatus
    day: date | None
    scheduled_on: date | None
    due_on: date | None
    start_on: date | None
    all_day: bool
    start_min: int | None
    end_min: int | None
    lane: Lane | None
    products: list[str]
    weight: int
    focus_week: str | None
    target_week: str | None
    est_minutes: int | None
    rollover_count: int
    added_on: date | None
    blocked_by: list[str]
    # capture extras: a running timer pulses its satellite, tracked time feeds stream mass
    link: str | None = None
    deadline_at: datetime | None = None
    tracked_seconds: int = 0
    timer_started_at: datetime | None = None


class VisualObjective(BaseModel):
    id: int
    stream: str
    title: str
    done: bool


class VisualWins(BaseModel):
    stream: str | None
    day: date
    tasks: int
    minutes: int  # estimates (30m when none)
    actual_minutes: int = 0  # tracked time where a finished task has some, else its estimate (30m when none)


class VisualBlocker(BaseModel):
    stream: str
    title: str


class VisualCheck(BaseModel):
    stream: str | None
    block: str
    day: date


class VisualVote(BaseModel):
    block: str
    stars: int
    day: date


class VisualsResponse(BaseModel):
    today: date
    start: date
    end: date
    week: str
    items: list[VisualItem]
    objectives: list[VisualObjective]
    wins: list[VisualWins]
    blockers: list[VisualBlocker]
    checks: list[VisualCheck]
    votes: list[VisualVote]
