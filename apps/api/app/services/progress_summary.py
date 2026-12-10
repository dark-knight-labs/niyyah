"""The Progress page in one read: logged days, block averages and streaks, the 14-day mode-normalized rhythm, the daily share of
finished items that served a stream, and each day's finished items (archived ones included: archiving never erases history).

The rhythm is compassionate on purpose: an `off` or `minimal` day is rest and is left out of the window instead of counting as a
miss, days before the first logged day do not count, and today counts only once it is logged.
"""
from dataclasses import dataclass
from datetime import date, timedelta

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload

from app.models.planner import Task
from app.models.vault import VaultDay

REST_MODES = frozenset({"off", "minimal"})
RHYTHM_WINDOW = 14
MAX_WINS_PER_DAY = 12


@dataclass(frozen=True)
class DayScore:
    mode: str
    total: int
    possible: int


def rhythm_series(dates: list[date], scores: dict[date, DayScore], today: date) -> list[tuple[date, float | None, bool]]:
    """(day, value, rest) per day: value is the mean of min(1, total/possible) over the 14 days ending that day, leaving out rest days
    (off / minimal), days before the first logged day, a logged day with nothing possible, and an unlogged today. An unlogged past day
    counts as 0. None when the window holds no counted day."""
    first = min(scores) if scores else None
    out = []
    for d in dates:
        row = scores.get(d)
        rest = row is not None and row.mode in REST_MODES
        values: list[float] = []
        if first is not None:
            for k in range(RHYTHM_WINDOW):
                w = d - timedelta(days=k)
                if w < first:
                    break
                r = scores.get(w)
                if r is None:
                    if w != today:
                        values.append(0.0)
                elif r.mode not in REST_MODES and r.possible > 0:
                    values.append(min(1.0, r.total / r.possible))
        out.append((d, round(sum(values) / len(values), 3) if values else None, rest))
    return out


def streaks(day_rows: list[VaultDay]) -> dict[str, dict[str, int]]:
    """Per block: the current run of logged days with at least one star, and the longest (as GET /vault/streaks)."""
    running: dict[str, int] = {}
    longest: dict[str, int] = {}
    for day in sorted(day_rows, key=lambda d: d.date):
        for vote in day.block_votes:
            running[vote.block] = running.get(vote.block, 0) + 1 if vote.stars > 0 else 0
            longest[vote.block] = max(longest.get(vote.block, 0), running[vote.block])
    return {b: {"current": running.get(b, 0), "longest": longest[b]} for b in longest}


async def summary(db: AsyncSession, user_id: int, today: date, days: int) -> dict:
    start = today - timedelta(days=days - 1)
    all_days = list((await db.execute(select(VaultDay).where(VaultDay.user_id == user_id)
                                      .options(selectinload(VaultDay.block_votes)).order_by(VaultDay.date))).scalars().all())
    in_range = [d for d in all_days if start <= d.date <= today]

    sums: dict[str, list[int]] = {}
    for d in in_range:
        for v in d.block_votes:
            sums.setdefault(v.block, []).append(v.stars)
    averages = {b: round(sum(s) / len(s), 2) for b, s in sums.items() if s}

    scores = {d.date: DayScore(d.mode, d.total, d.possible) for d in all_days if d.date <= today}
    dates = [start + timedelta(days=n) for n in range(days)]
    rhythm = [{"date": d, "value": v, "rest": r} for d, v, r in rhythm_series(dates, scores, today)]

    finished = (await db.execute(select(Task.id, Task.text, Task.stream, Task.done_on, Task.archived_at, Task.lane, Task.focus_week).where(
        Task.user_id == user_id, Task.done.is_(True), Task.done_on.between(start, today)).order_by(Task.done_on, Task.id))).all()
    by_day: dict[date, list] = {}
    for row in finished:
        if row.lane is None and row.focus_week is not None:  # a week objective with no item is not an item
            continue
        if not (row.text or "").strip():
            continue
        by_day.setdefault(row.done_on, []).append(row)
    alignment, wins = [], []
    for d in sorted(by_day):
        rows = by_day[d]
        aligned = sum(1 for r in rows if r.stream)
        alignment.append({"date": d, "completed": len(rows), "aligned": aligned, "share": round(aligned / len(rows), 3)})
        wins.append({"date": d, "count": len(rows), "items": [
            {"id": r.id, "title": r.text, "stream": r.stream, "archived": r.archived_at is not None} for r in rows[:MAX_WINS_PER_DAY]]})
    return {"range": days, "start": start, "end": today, "averages": averages, "streaks": streaks(all_days), "rhythm": rhythm,
            "alignment": alignment, "wins": wins, "_days": in_range}
