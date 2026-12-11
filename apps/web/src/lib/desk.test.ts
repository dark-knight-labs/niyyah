import { describe, expect, it } from "vitest";
import { chunkIds, countdown, dueBadge, goalNumber, isEvening, movePatch, nextPrayer, nextUp, slotPhase, planCalendarDayMove, restoreBody, restoreFollowUp, sortToday, splitDesk } from "@/lib/desk";
import type { ResolvedDay } from "@/lib/routine";
import type { ItemData } from "@/lib/vault-types";

const today = "2026-12-10";
let id = 1;
function task(over: Partial<ItemData> = {}): ItemData {
  return {
    kind: "task", id: id++, key: null, day: today, title: "t", status: "open", done: false, weight: 0, stream: null, products: [], description: "",
    checklist: [], all_day: true, start_min: null, end_min: null, scheduled_on: today, lane: null, ...over,
  };
}

describe("desk: today and the rollover", () => {
  it("splits today's own items from unfinished earlier ones, events and done ones left out of the rollover", () => {
    const a = task({ title: "today" });
    const b = task({ title: "old", day: "2026-12-01", scheduled_on: "2026-12-01" });
    const c = task({ title: "old done", day: "2026-12-02", scheduled_on: "2026-12-02", done: true, status: "done" });
    const e: ItemData = { ...task({ title: "event" }), kind: "event", id: null, key: "k" };
    const s = splitDesk([a, b, c, e], today);
    expect(s.today.map((i) => i.title)).toEqual(["today"]);
    expect(s.overdue.map((i) => i.title)).toEqual(["old"]);
  });

  it("PO-2: a past-due item with no scheduled date (as the API sends it, on its due day) is overdue; → Today keeps it on today", () => {
    const due = task({ title: "pay invoice", day: "2026-12-07", scheduled_on: null, due_on: "2026-12-07" });
    const moved = task({ title: "moved", day: today, scheduled_on: today, due_on: "2026-12-07" });
    const s = splitDesk([due, moved], today);
    expect(s.overdue.map((i) => i.title)).toEqual(["pay invoice"]);
    expect(s.today.map((i) => i.title)).toEqual(["moved"]);
    // → Today on a due-only item sets the scheduled day; the undo puts it back on the due day it showed on.
    expect(movePatch(due, "today", today)).toEqual({ patch: { day: today }, undo: { day: "2026-12-07" } });
  });

  it("PO-2: dueBadge marks past due as overdue, reads today and later as plain dates, and skips finished items and events", () => {
    expect(dueBadge(task({ due_on: "2026-12-07" }), today)).toEqual({ label: "Due Mon 7 Dec", title: "Overdue: was due 2026-12-07", overdue: true });
    expect(dueBadge(task({ due_on: "2026-12-09" }), today)).toMatchObject({ label: "Due yesterday", overdue: true });
    expect(dueBadge(task({ due_on: today }), today)).toEqual({ label: "Due today", title: `Due ${today}`, overdue: false });
    expect(dueBadge(task({ due_on: "2026-12-11" }), today)).toMatchObject({ label: "Due tomorrow", overdue: false });
    expect(dueBadge(task({ due_on: null }), today)).toBeNull();
    expect(dueBadge(task({ due_on: "2026-12-07", done: true, status: "done" }), today)).toBeNull();
    expect(dueBadge(task({ due_on: "2026-12-07", status: "skipped" }), today)).toBeNull();
    expect(dueBadge({ ...task({ due_on: "2026-12-07" }), kind: "event" }, today)).toBeNull();
  });

  it("sorts open before done, timed by start, heavier first, and leaves the focus item out", () => {
    const done = task({ title: "done", status: "done", done: true });
    const late = task({ title: "late", start_min: 900, end_min: 960, all_day: false });
    const early = task({ title: "early", start_min: 540, end_min: 600, all_day: false });
    const heavy = task({ title: "heavy", weight: 3 });
    const light = task({ title: "light" });
    const focus = task({ title: "focus" });
    expect(sortToday([done, light, late, heavy, early, focus], focus.id).map((i) => i.title)).toEqual(["early", "late", "heavy", "light", "done"]);
  });

  it("is a strict weak order with a partial saved order: the same result from every input order (review r1 P1-4)", () => {
    // The cycle the old comparator had: B < A by day_position, A < C by weight, C < B by weight.
    const b = task({ title: "B", weight: 0, day_position: 0 });
    const a = task({ title: "A", weight: 3, day_position: 1 });
    const c = task({ title: "C", weight: 1, day_position: null });
    const timed = task({ title: "timed", weight: 0, start_min: 480, end_min: 540, all_day: false });
    const heavy = task({ title: "heavy", weight: 3 });
    const pinnedTimed = task({ title: "pinned timed", weight: 2, day_position: 2, start_min: 300, end_min: 360, all_day: false });
    const finished = task({ title: "done", status: "done", done: true, day_position: 0 });
    const all = [b, a, c, timed, heavy, pinnedTimed, finished];
    const want = ["B", "A", "pinned timed", "timed", "heavy", "C", "done"];
    const perms = (xs: ItemData[]): ItemData[][] => (xs.length <= 1 ? [xs] : xs.flatMap((x, n) => perms([...xs.slice(0, n), ...xs.slice(n + 1)]).map((rest) => [x, ...rest])));
    for (const order of perms(all)) expect(sortToday(order, null).map((i) => i.title)).toEqual(want);
  });
});

describe("desk: undo bodies", () => {
  it("restores a deleted dated item with its text, stream, tags, notes, sub-tasks, weight and time", () => {
    const item = task({ title: "Ship", stream: "ops", products: ["dns"], weight: 2, description: "~30m estimate", checklist: [{ id: "1", text: "a", done: true }],
      all_day: false, start_min: 540, end_min: 600 });
    expect(restoreBody(item)).toEqual({ text: "Ship", stream: "ops", products: ["dns"], weight: 2, description: "~30m estimate", checklist: [{ text: "a", done: true }],
      day: today, start_min: 540, end_min: 600 });
  });

  it("restores an undated pipeline item into its lane, and a finished one as finished", () => {
    expect(restoreBody(task({ title: "Later", stream: "ops", lane: "backlog", day: null, scheduled_on: null }))).toEqual({ text: "Later", stream: "ops", lane: "backlog" });
    expect(restoreBody(task({ title: "Done", status: "done", done: true }))).toMatchObject({ status: "done", day: today });
    expect(restoreFollowUp(task({ title: "Later", stream: "ops", lane: "backlog", day: null, scheduled_on: null }))).toBeNull();
    expect(restoreFollowUp(task({ title: "Plain" }))).toBeNull();
  });

  it("restores a deleted dated pipeline item in its lane, then back onto its day and time, with its link, deadline, tracked time and live timer", () => {
    const item = task({ title: "Pulled", stream: "ops", lane: "now", all_day: false, start_min: 540, end_min: 600,
      link: "https://example.com/x", deadline_at: "2026-12-12T17:00:00Z", tracked_seconds: 120, timer_started_at: "2026-12-10T10:00:00Z" });
    expect(restoreBody(item)).toEqual({ text: "Pulled", stream: "ops", lane: "now", link: "https://example.com/x", deadline_at: "2026-12-12T17:00:00Z", tracked_seconds: 120, timer_started_at: "2026-12-10T10:00:00Z" });
    expect(restoreFollowUp(item)).toEqual({ lane: "now", day: today, start_min: 540, end_min: 600 });
  });
});

describe("desk: triage moves and their undo", () => {
  it("today / tomorrow reschedule and undo back to the old day", () => {
    const old = task({ day: "2026-12-05", scheduled_on: "2026-12-05" });
    expect(movePatch(old, "today", today)).toEqual({ patch: { day: today }, undo: { day: "2026-12-05" } });
    expect(movePatch(task(), "tomorrow", today)).toEqual({ patch: { day: "2026-12-11" }, undo: { day: today } });
    expect(movePatch(task(), "today", today)).toBeNull();
  });

  it("this week with a week label: a plain task goes to the weekly bucket, stream or not; a pipeline item to its Now", () => {
    const week = "2026-W50";
    expect(movePatch(task(), "week", today, week)).toEqual({ patch: { target_week: week }, undo: { day: today } });
    expect(movePatch(task({ stream: "ops", start_min: 540, end_min: 600, all_day: false }), "week", today, week))
      .toEqual({ patch: { target_week: week }, undo: { day: today, start_min: 540, end_min: 600 } });
    const bucket = task({ day: null, scheduled_on: null, target_week: week });
    expect(movePatch(bucket, "week", today, week)).toBeNull();
    expect(movePatch(bucket, "today", today, week)).toEqual({ patch: { day: today }, undo: { target_week: week } });
    expect(movePatch(task({ stream: "ops", lane: "next" }), "week", today, week)).toEqual({ patch: { lane: "now" }, undo: { lane: "next", day: today } });
  });

  it("this week / someday move into a lane; undo takes a plain task back out onto its day", () => {
    expect(movePatch(task({ stream: "ops" }), "week", today)).toEqual({ patch: { lane: "now" }, undo: { lane: null, day: today } });
    expect(movePatch(task({ stream: "ops" }), "someday", today)).toEqual({ patch: { lane: "backlog" }, undo: { lane: null, day: today } });
    const dated = task({ stream: "ops", lane: "now" });
    expect(movePatch(dated, "week", today)).toEqual({ patch: { lane: "now" }, undo: { lane: "now", day: today } });
  });

  it("a pulled pipeline item goes back to its lane on undo", () => {
    const undated = task({ stream: "ops", lane: "now", day: null, scheduled_on: null });
    expect(movePatch(undated, "today", today)).toEqual({ patch: { day: today }, undo: { lane: "now" } });
  });

  it("skip marks a plain task skipped (undo reopens) and sends a pipeline item to Someday", () => {
    expect(movePatch(task(), "skip", today)).toEqual({ patch: { status: "skipped" }, undo: { status: "open" } });
    expect(movePatch(task({ stream: "ops", lane: "now" }), "skip", today)).toEqual({ patch: { lane: "backlog" }, undo: { lane: "now", day: today } });
  });

  it("a timed task moved to a lane comes back with its time", () => {
    const timed = task({ stream: "ops", all_day: false, start_min: 540, end_min: 600 });
    expect(movePatch(timed, "week", today)).toEqual({ patch: { lane: "now" }, undo: { lane: null, day: today, start_min: 540, end_min: 600 } });
    expect(movePatch(timed, "someday", today)?.undo).toEqual({ lane: null, day: today, start_min: 540, end_min: 600 });
    const old = task({ day: "2026-12-05", scheduled_on: "2026-12-05", all_day: false, start_min: 600, end_min: 660 });
    expect(movePatch(old, "today", today)?.undo).toEqual({ day: "2026-12-05", start_min: 600, end_min: 660 });
  });

  it("a dated timed pipeline item sent to Someday or skipped comes back to its lane, day and time", () => {
    const item = task({ stream: "ops", lane: "now", all_day: false, start_min: 540, end_min: 600 });
    const want = { lane: "now", day: today, start_min: 540, end_min: 600 };
    expect(movePatch(item, "someday", today)).toEqual({ patch: { lane: "backlog" }, undo: want });
    expect(movePatch(item, "skip", today)).toEqual({ patch: { lane: "backlog" }, undo: want });
  });

  it("finished rows take no triage move", () => {
    for (const m of ["today", "tomorrow", "week", "someday", "skip"] as const) {
      expect(movePatch(task({ status: "done", done: true, stream: "ops", day: "2026-12-05", scheduled_on: "2026-12-05" }), m, today)).toBeNull();
      expect(movePatch(task({ status: "skipped", stream: "ops" }), m, today)).toBeNull();
    }
  });
});

describe("PO-3: Focus truth", () => {
  const prayers = { fajr: 300, dhuhr: 720, asr: 930, maghrib: 1050, isha: 1140 };
  const blocks = (list: [number, number, string][]) => list.map(([startMin, endMin, block]) => ({ block, startMin, endMin, what: "", stream: null }));
  const rd = (list: [number, number, string][]) => ({ dayType: "weekend", sunrise: 360, warnings: [], prayers, blocks: blocks(list) }) as unknown as ResolvedDay;

  it("shows one NEXT: the nearer of the next prayer and the next block", () => {
    // 13:37 on a weekend, no block until tomorrow's Soul 05:24: Asr 15:30 is nearer.
    expect(nextUp(rd([[324, 420, "soul"], [540, 630, "work"]]), 817)).toEqual({ kind: "prayer", name: "Asr", at: 930, inMin: 113 });
    // A block that starts before the prayer wins.
    expect(nextUp(rd([[840, 900, "deep"]]), 817)).toEqual({ kind: "block", name: "deep", at: 840, inMin: 23 });
    // A tie goes to the prayer; no blocks at all still gives the prayer.
    expect(nextUp(rd([[930, 960, "deep"]]), 817)?.kind).toBe("prayer");
    expect(nextUp(rd([]), 1200)).toEqual({ kind: "prayer", name: "Fajr", at: 300, inMin: 540 });
  });

  it("places a timed row against the clock: past, now, later; untimed rows have no phase", () => {
    const timed = { all_day: false, start_min: 540, end_min: 600 };
    expect(slotPhase(timed, 718)).toBe("past");
    expect(slotPhase(timed, 600)).toBe("past");
    expect(slotPhase(timed, 540)).toBe("now");
    expect(slotPhase(timed, 539)).toBe("later");
    expect(slotPhase({ all_day: true, start_min: null, end_min: null }, 718)).toBeNull();
  });

  it("gives a goal line one number, never two percentages", () => {
    const half = [{ done: true }, { done: false }];
    // "62% paid" with a 1-of-2 checklist: the typed % stays, the checklist reads as steps.
    expect(goalNumber({ value: "62% paid", progress: 50, checklist: half })).toEqual({ text: "1/2", title: "Checklist: 1 of 2 done" });
    expect(goalNumber({ value: "Fewer things", progress: 50, checklist: half })).toEqual({ text: "50%", title: "Checklist: 1 of 2 done" });
    // No checklist: the typed number is already on the line, so no second copy; a value without one shows the progress.
    expect(goalNumber({ value: "62% paid", progress: 62, checklist: [] })).toBeNull();
    expect(goalNumber({ value: "Ship it", progress: 40, checklist: [] })).toEqual({ text: "40%", title: "Progress" });
    expect(goalNumber({ value: "", progress: null, checklist: [] })).toBeNull();
  });
});

describe("desk: the prayer strip", () => {
  const day = { prayers: { fajr: 300, dhuhr: 720, asr: 930, maghrib: 1050, isha: 1140 } } as unknown as ResolvedDay;
  it("finds the next prayer, and tomorrow's Fajr after Isha", () => {
    expect(nextPrayer(day, 800)).toEqual({ name: "Asr", at: 930, inMin: 130 });
    expect(nextPrayer(day, 1200)).toEqual({ name: "Fajr", at: 300, inMin: 540 });
    expect(countdown(130)).toBe("in 2h 10m");
    expect(countdown(9)).toBe("in 9m");
  });
  it("calls it evening from Maghrib", () => {
    expect(isEvening(day, 1049)).toBe(false);
    expect(isEvening(day, 1050)).toBe(true);
    expect(isEvening(null, 18 * 60)).toBe(true);
  });
});

describe("desk: batch chunkIds", () => {
  it("slices ID lists into <= 200-item chunks so bulk Stash archive respects the API cap", () => {
    expect(chunkIds([])).toEqual([]);
    expect(chunkIds([1, 2, 3])).toEqual([[1, 2, 3]]);
    const exact = Array.from({ length: 200 }, (_, i) => i + 1);
    expect(chunkIds(exact)).toHaveLength(1);
    const over = Array.from({ length: 405 }, (_, i) => i + 1);
    const chunks = chunkIds(over);
    expect(chunks.map((c) => c.length)).toEqual([200, 200, 5]);
    expect(chunks.flat()).toEqual(over);
  });
});

describe("desk: planCalendarDayMove preserves separate due_on/start_on", () => {
  it("uses PATCH (never PUT /vault/tasks/move) when moving a scheduled task that has a separate due_on or start_on", () => {
    expect(planCalendarDayMove({ scheduled_on: "2026-12-07", due_on: "2026-12-08", start_on: null }, "2026-12-07", "2026-12-08")).toEqual({
      strategy: "patch",
      canUndo: true,
    });
    expect(planCalendarDayMove({ scheduled_on: "2026-12-07", due_on: "2026-12-08", start_on: null }, "2026-12-07", "2026-12-09")).toEqual({
      strategy: "patch",
      canUndo: true,
    });
    expect(planCalendarDayMove({ scheduled_on: "2026-12-07", due_on: null, start_on: "2026-12-06" }, "2026-12-07", "2026-12-09")).toEqual({
      strategy: "patch",
      canUndo: true,
    });
  });

  it("keeps PUT /vault/tasks/move when no separate date would be clobbered, and disables Undo if a due-copy collides onto scheduled_on", () => {
    expect(planCalendarDayMove({ scheduled_on: "2026-12-07", due_on: null, start_on: null }, "2026-12-07", "2026-12-08")).toEqual({
      strategy: "move",
      canUndo: true,
    });
    expect(planCalendarDayMove({ scheduled_on: "2026-12-07", due_on: "2026-12-07", start_on: null }, "2026-12-07", "2026-12-08")).toEqual({
      strategy: "move",
      canUndo: true,
    });
    expect(planCalendarDayMove({ scheduled_on: "2026-12-07", due_on: "2026-12-08", start_on: null }, "2026-12-08", "2026-12-07")).toEqual({
      strategy: "move",
      canUndo: false,
    });
  });
});
