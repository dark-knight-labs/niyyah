"""The planner's vocabulary and validation rules: streams, quarters and weeks, pipeline lanes, notebook kinds, day modes, time strings.

Pure data and functions, no I/O. Everything the planner services check input against lives here.
"""
import hashlib
import re
import uuid
from dataclasses import dataclass
from datetime import date, timedelta

# --- Streams and the vocabulary around them --------------------------------

COLORS = ("emerald", "amber", "violet", "fuchsia", "cyan", "rose", "slate", "teal", "orange", "indigo", "lime", "sky")

ICONS = (
    "moon", "dumbbell", "server", "shopping-bag", "clapperboard", "users", "landmark", "bed",
    "briefcase", "book-open", "heart", "home", "car", "wrench", "plane", "shopping-cart",
    "graduation-cap", "wallet", "target", "circle-dot",
)

STATUSES = ("active", "committed", "paused", "archived")

MONTHS = ("jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec")

MONTH_TAG = re.compile(r"(?:^|\s)#(" + "|".join(MONTHS) + r")\b", re.IGNORECASE)

SLUG = re.compile(r"^[a-z][a-z0-9-]{1,23}$")

@dataclass
class Stream:
    id: str
    name: str
    color: str
    icon: str
    slot: str
    weekly: bool  # has a one-line weekly objective
    goal: bool  # has a quarter goal and a pipeline
    status: str

    @property
    def archived(self) -> bool:
        return self.status == "archived"

def split_month_tag(text: str) -> tuple[str, str | None]:
    """('Ship it #nov') -> ('Ship it', 'nov'); the last month tag wins, text is whitespace-normalised."""
    found = MONTH_TAG.findall(text)
    month = found[-1].lower() if found else None
    return " ".join(MONTH_TAG.sub("", text).split()), month

def make_stream(stream_id: str, fields: dict[str, str] | None = None) -> Stream:
    """A stream from the fields a user gave it, with plain defaults for whatever they left out."""
    fields = fields or {}
    color, icon, weekly = fields.get("color") or "slate", fields.get("icon") or "circle-dot", fields.get("weekly")
    return Stream(
        id=stream_id,
        name=fields.get("name") or stream_id.replace("-", " ").title(),
        color=color if color in COLORS else "slate",
        icon=icon if icon in ICONS else "circle-dot",
        slot=fields.get("slot", ""),
        weekly=True if weekly is None else weekly.strip().lower() not in ("no", "false", "0"),
        goal=True,
        status=fields.get("status") or "committed",
    )


# --- Quarters and weeks ----------------------------------------------------

FIELD_KEYS = ("name", "color", "icon", "slot", "weekly", "goal", "status")

MAX_FIELD_CHARS = 400

def quarter_for(day: date) -> str:
    return f"{day.year}-Q{(day.month - 1) // 3 + 1}"

def quarter_months(label: str) -> list[str]:
    """The three month keys of '2026-Q4' -> ['oct', 'nov', 'dec']."""
    first = 3 * (int(label[-1]) - 1)
    return list(MONTHS[first:first + 3])

def one_line_field(value: str, what: str) -> str:
    cleaned = " ".join(value.split())
    if len(cleaned) > MAX_FIELD_CHARS:
        raise ValueError(f"{what} is longer than {MAX_FIELD_CHARS} characters")
    return cleaned

def validate_field(key: str, value: str) -> str:
    value = one_line_field(value, key)
    if key == "color" and value not in COLORS:
        raise ValueError(f"unknown colour '{value}'")
    if key == "icon" and value not in ICONS:
        raise ValueError(f"unknown icon '{value}'")
    if key == "status" and value not in STATUSES:
        raise ValueError(f"unknown status '{value}'")
    if key == "weekly" and value.lower() not in ("yes", "no"):
        raise ValueError("weekly must be yes or no")
    if key == "name" and not value:
        raise ValueError("name is empty")
    return value

MAX_OBJECTIVE_CHARS = 200

DEFAULT_WEEK_START = 6  # Sunday, as every installation has always counted weeks. Monday (0) is planned for Phase 2.


def _stored_week_start(meta: dict) -> int | None:
    start = meta.get("week_start")
    return start if type(start) is int and 0 <= start <= 6 else None


def configured_week_start(meta: dict) -> int:
    """The week start of the planner pages: the user's setting, Sunday while none is saved (no backfill, no migration)."""
    stored = _stored_week_start(meta)
    return DEFAULT_WEEK_START if stored is None else stored


def habit_week_start(meta: dict) -> int:
    """The week start of the habit counts. Habits have always counted Monday to Sunday, so they stay on Monday until the user saves a week start."""
    stored = _stored_week_start(meta)
    return 0 if stored is None else stored


def week_for(day: date, week_start: int = DEFAULT_WEEK_START) -> tuple[date, date, str]:
    """Range and label of the week containing day (Monday=0). The ISO week of its Tuesday is the durable label.
    Out-of-tree callers omit week_start and get the default Sunday week; the planner passes the user's setting."""
    start = day - timedelta(days=(day.weekday() - week_start) % 7)
    tuesday = start + timedelta(days=(1 - week_start) % 7)
    year, number, _ = tuesday.isocalendar()
    return start, start + timedelta(days=6), f"{year}-W{number:02d}"

def weekly_streams(streams: list[Stream]) -> list[Stream]:
    return [s for s in streams if s.weekly and not s.archived]

# --- Pipelines -------------------------------------------------------------

LANES = ("now", "next", "backlog", "done")

NOW_LIMIT = 3

STALE_DAYS = 14

MAX_TEXT_CHARS = 300

MAX_DESCRIPTION_CHARS = 4000

BLOCKER_ID = re.compile(r"^[a-z0-9]{4,16}$")

PRODUCT = re.compile(r"\s*\[product::\s*([^\]]*?)\s*\]")

# #dns, #home-lab: a tag typed in the text. Month names stay checkpoints (#oct), and #12 is an issue number, not a tag.
HASHTAG = re.compile(r"(?:^|(?<=\s))#(?!(?:" + "|".join(MONTHS) + r")\b)([A-Za-z][\w-]*)")

MAX_PRODUCTS = 8
MAX_PRODUCT_CHARS = 100


def clean_products(raw, limit: int = MAX_PRODUCTS) -> list[str]:
    """Trim, drop blanks, dedupe case-insensitively (first spelling wins), keep at most `limit`."""
    seen, tags = set(), []
    for tag in raw or []:
        tag = " ".join(str(tag).split())[:MAX_PRODUCT_CHARS]
        if tag and tag.lower() not in seen:
            seen.add(tag.lower())
            tags.append(tag)
    return tags[:limit]

def split_tags(text: str) -> tuple[str, list[str]]:
    """('Wire it #router [product:: DNS, Switch]') -> ('Wire it', ['DNS', 'Switch', 'router']): tags are a field, not part of the text.

    A tag is either `#word` (no spaces) or a `[product:: a, b]` list (spaces allowed). Month tags such as #oct are left for the checkpoint."""
    listed = PRODUCT.search(text)
    tags = listed.group(1).split(",") if listed else []
    text = PRODUCT.sub("", text)
    tags += HASHTAG.findall(text)
    text = " ".join(HASHTAG.sub("", text).split())
    return text, clean_products(tags)


BRACKET_MONTH = re.compile(r"\s*\[(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)\]\s*$", re.IGNORECASE)

def clean_item(text: str) -> tuple[str, str | None]:
    """One line of user text -> (text, month): a trailing [Nov] counts as #nov."""
    bracket = BRACKET_MONTH.search(text)
    if bracket:
        text = BRACKET_MONTH.sub("", text) + f" #{bracket.group(1).lower()}"
    cleaned, month = split_month_tag(text)
    if not cleaned:
        raise ValueError("item text is empty")
    if len(cleaned) > MAX_TEXT_CHARS:
        raise ValueError(f"item is longer than {MAX_TEXT_CHARS} characters")
    return cleaned, month

# --- Items: tasks and annotated calendar events ---------------------------

ITEM_STATUSES = ("open", "done", "skipped")
MAX_WEIGHT = 3
MAX_ITEM_TAGS = 12
MAX_SUBTASKS = 50
MAX_SUBTASK_CHARS = 200


def item_status(done: bool, status: str | None) -> str:
    """The status to show. `done` wins: older code writes only `done`, so a disagreeing `status` is stale."""
    if done:
        return "done"
    return status if status in ITEM_STATUSES and status != "done" else "open"


def clean_status(status: str) -> str:
    if status not in ITEM_STATUSES:
        raise ValueError("status must be open, done or skipped")
    return status


def clean_weight(weight: int) -> int:
    if not isinstance(weight, int) or isinstance(weight, bool) or not 0 <= weight <= MAX_WEIGHT:
        raise ValueError(f"weight must be 0-{MAX_WEIGHT}")
    return weight


def clean_minutes(start: int | None, end: int | None) -> tuple[int | None, int | None]:
    """A time range in minutes from midnight (0 <= start < end <= 1440), or (None, None) for all day."""
    if start is None and end is None:
        return None, None
    if start is None or end is None:
        raise ValueError("send both start_min and end_min, or neither for all day")
    if not 0 <= start < end <= 1440:
        raise ValueError("the time must be 0 <= start_min < end_min <= 1440")
    return start, end


def item_tags(*sources: list[str]) -> list[str]:
    """Tags from several places (a list, #words in the text or notes), deduped; more than MAX_ITEM_TAGS is refused."""
    tags = clean_products([tag for source in sources for tag in source], limit=MAX_ITEM_TAGS + 1)
    if len(tags) > MAX_ITEM_TAGS:
        raise ValueError(f"at most {MAX_ITEM_TAGS} tags")
    return tags


def clean_subtasks(raw: list[dict] | None) -> list[dict]:
    return clean_checklist(raw, MAX_SUBTASKS, MAX_SUBTASK_CHARS)


# --- Notebooks -------------------------------------------------------------

KINDS = ("idea", "meeting", "blocker")

LABELS = {"idea": "Idea", "meeting": "Meeting", "blocker": "Blocker"}

MAX_TITLE_CHARS = 200

MAX_BODY_CHARS = 8000

URL = re.compile(r"https?://[^\s<>)\]]+")

TOP_HEADING = re.compile(r"^#{1,2} ")

def clean_entry(kind: str, title: str, body: str) -> tuple[str, str]:
    """(title, body) ready to write: headings in the body are demoted, a blank title is derived."""
    if kind not in KINDS:
        raise ValueError(f"unknown kind '{kind}'")
    title = " ".join(title.split())
    body = body.strip("\n").rstrip()
    if len(title) > MAX_TITLE_CHARS:
        raise ValueError(f"title is longer than {MAX_TITLE_CHARS} characters")
    if len(body) > MAX_BODY_CHARS:
        raise ValueError(f"entry is longer than {MAX_BODY_CHARS} characters")
    body = "\n".join(TOP_HEADING.sub("### ", l) for l in body.split("\n"))
    if not title:
        first = next((l.strip() for l in body.split("\n") if l.strip()), "")
        title = first[:80] or LABELS[kind]
    return title, body

def new_id() -> str:
    return uuid.uuid4().hex[:8]

# --- Tasks, goals, notes, modes, times -------------------------------------

def line_hash(line: str) -> str:
    return hashlib.sha1(line.encode("utf-8")).hexdigest()[:10]

MAX_GOALS = 6

MAX_NOTE_CHARS = 500

def one_line_note(text: str) -> str:
    cleaned = " ".join(text.split())
    if not cleaned:
        raise ValueError("note is empty")
    if len(cleaned) > MAX_NOTE_CHARS:
        raise ValueError(f"note is longer than {MAX_NOTE_CHARS} characters")
    return cleaned

MODE_META = {
    "full":       {"possible": 21, "color": "#10b981"},
    "yellow":     {"possible": 14, "color": "#f59e0b"},
    "compressed": {"possible": 21, "color": "#3b82f6"},
    "minimal":    {"possible": 12, "color": "#8b5cf6"},
    "off":        {"possible": 2,  "color": "#ef4444"},
    "ramadan":    {"possible": 14, "color": "#06b6d4"},
    "fasting":    {"possible": 21, "color": "#f59e0b"},
}

def possible_for_count(mode: str, count: int) -> int:
    """Star ceiling for `count` counted blocks: the mode's table value is for seven blocks."""
    return round(MODE_META.get(mode, MODE_META["full"])["possible"] * count / 7)

ANCHORS = ("fajr", "sunrise", "dhuhr", "asr", "maghrib", "isha")  # prayer times a schedule row can start or end at
TIME_RE = re.compile(rf"^(?:(\d{{1,2}}):(\d{{2}})|({'|'.join(ANCHORS)})(?:([+-])(\d+))?)$")

def valid_time(value: str) -> bool:
    match = TIME_RE.match(value)
    if not match:
        return False
    if match.group(1) is not None:
        return int(match.group(1)) < 24 and int(match.group(2)) < 60
    return True


# --- Checklists: the lines under a goal or a month ---------------------------------------------------------------

MAX_CHECKLIST = 15
MAX_LINE_CHARS = 400
_LINE_ID = re.compile(r"^[a-z0-9]{4,12}$")


def clean_checklist(raw: list[dict] | None, max_lines: int = MAX_CHECKLIST, max_chars: int = MAX_LINE_CHARS,
                    products: set[str] | None = None, strict: bool = False, stored: dict[str, str] | None = None) -> list[dict]:
    """Validated lines as [{id, text, done}]. A new line (no id) gets one, an id is never reused within a list, empty lines are dropped.

    Goal lines may carry a `product` (Plan v3): `products` is the set of product slugs the block has. A line's product is kept
    when it is in the set; otherwise it is dropped, or (`strict`) refused with a ValueError. `products=None` is a list that
    has no products (month checklists): a `product` there is always dropped."""
    out: list[dict] = []
    seen: set[str] = set()
    for item in raw or []:
        text = " ".join(str(item.get("text", "")).split())
        if not text:
            continue
        if len(text) > max_chars:
            raise ValueError(f"a line is longer than {max_chars} characters")
        line_id = item.get("id")
        if not isinstance(line_id, str) or not _LINE_ID.match(line_id) or line_id in seen:
            line_id = new_id()
        seen.add(line_id)
        line = {"id": line_id, "text": text, "done": bool(item.get("done", False))}
        product = item.get("product")
        if product:
            if products is not None and product in products:
                line["product"] = product
            elif strict and (stored or {}).get(line_id) != product:  # a stale slug the line already had is just dropped
                raise ValueError(f"'{product}' is not a product of this block")
        out.append(line)
    if len(out) > max_lines:
        raise ValueError(f"at most {max_lines} lines in a list")
    return out


def checklist_text(items: list[dict]) -> str:
    """The lines on one line, for places that only hold text (the summary column, the vault mirror)."""
    return " \u00b7 ".join(i["text"] for i in items)


def checklist_from_text(text: str) -> list[dict]:
    """A plain goal or checkpoint written before checklists: one line, not done."""
    text = " ".join((text or "").split())
    # The id comes from the text so the same plain text always yields the same line: a tick sent after a reload still finds it.
    return [{"id": hashlib.sha1(text.encode("utf-8")).hexdigest()[:8], "text": text, "done": False}] if text else []


def checklist_progress(items: list[dict]) -> int | None:
    """Percent of lines done (0-100), or None for an empty list."""
    return round(100 * sum(1 for i in items if i.get("done")) / len(items)) if items else None


# --- Products (Plan v3) -------------------------------------------------------

PRODUCT_SLUG = re.compile(r"^[a-z][a-z0-9-]{0,31}$")
MAX_PRODUCT_NAME = 60


def tag_slug(tag: str) -> str:
    """The product slug a tag stands for: lowercase, runs of anything but letters and digits become one dash ('Home Lab' -> 'home-lab')."""
    return re.sub(r"[^a-z0-9]+", "-", str(tag).lower()).strip("-")[:32].strip("-")


def product_slug_of(name: str) -> str:
    """The slug of a product name, or a ValueError when the name leaves nothing tag-safe (it must start with a letter)."""
    slug = tag_slug(name)
    if not PRODUCT_SLUG.match(slug):
        raise ValueError("a product name needs letters or digits and must start with a letter")
    return slug
