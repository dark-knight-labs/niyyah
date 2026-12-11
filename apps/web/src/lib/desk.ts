/** The Overview's Quiet Focus Desk: pure rules for today's list, the rollover, undo bodies and the prayer strip. */
import { addDays, dayLabel } from "@/lib/quick-capture";
import { nextBlock } from "@/lib/ring";
import type { ResolvedDay } from "@/lib/routine";
import type { ItemCreate, ItemData, ItemPatch } from "@/lib/vault-types";

export const DESK_MODE_KEY = "niy-desk-mode";
export const DESK_MODES = ["focus", "calendar"] as const;
export type DeskMode = (typeof DESK_MODES)[number];

/** Today's own items and the unfinished ones from earlier days (an item shows once: a task due today but scheduled earlier is overdue). */
export function splitDesk(items: readonly ItemData[], today: string): { today: ItemData[]; overdue: ItemData[] } {
  const own = items.filter((i) => i.kind === "task" && i.id !== null);
  const overdue = own.filter((i) => i.day !== null && i.day < today && !i.done && i.status === "open" && (i.scheduled_on ?? i.day) < today);
  const seen = new Set(overdue.map((i) => i.id));
  const todays = own.filter((i) => i.day === today && !seen.has(i.id));
  return { today: dedupe(todays), overdue: dedupe(overdue) };
}

/**
 * The due marker an open own item shows (PO-2): past due is overdue, today and later read as a plain date. Null for an item with no
 * due date, a finished or skipped one, or a calendar event. A rescheduled item keeps its due date, so → Today still says it is late.
 */
export function dueBadge(item: Pick<ItemData, "kind" | "due_on" | "done" | "status">, today: string): { label: string; title: string; overdue: boolean } | null {
  if (item.kind !== "task" || !item.due_on || item.done || item.status !== "open") return null;
  const when = dayLabel(item.due_on, today);
  const overdue = item.due_on < today;
  const label = `Due ${/^[A-Z][a-z]+$/.test(when) ? when.toLowerCase() : when}`;
  return { label, overdue, title: overdue ? `Overdue: was due ${item.due_on}` : `Due ${item.due_on}` };
}

function dedupe(list: ItemData[]): ItemData[] {
  const seen = new Set<number>();
  return list.filter((i) => (seen.has(i.id!) ? false : (seen.add(i.id!), true)));
}

/**
 * Open before finished; then rows with a saved order (Alt+↑/↓), by it, before rows without one; then timed by start, then heavier
 * first, then as the server listed them. Each key is a total tier, so the comparator is a strict weak order (no cycles between a
 * saved order and weight or time). The focus item is left out (it sits above).
 */
export function sortToday(list: readonly ItemData[], focusId: number | null): ItemData[] {
  return list
    .map((item, n) => ({ item, n }))
    .filter(({ item }) => item.id !== focusId)
    .sort((a, b) => Number(a.item.status !== "open") - Number(b.item.status !== "open")
      || Number(a.item.day_position == null) - Number(b.item.day_position == null)
      || (a.item.day_position ?? 0) - (b.item.day_position ?? 0)
      || Number(a.item.start_min === null) - Number(b.item.start_min === null)
      || (a.item.start_min ?? 0) - (b.item.start_min ?? 0)
      || b.item.weight - a.item.weight
      || a.n - b.n)
    .map(({ item }) => item);
}

type OpenLane = "now" | "next" | "backlog";
const openLane = (lane: ItemData["lane"]): OpenLane | null => (lane === "now" || lane === "next" || lane === "backlog" ? lane : null);

/** The item's own time, when it has one (a timed item on its scheduled day). */
function timeOf(item: Pick<ItemData, "start_min" | "end_min" | "all_day">): { start_min: number; end_min: number } | null {
  return item.start_min !== null && item.end_min !== null && !item.all_day ? { start_min: item.start_min, end_min: item.end_min } : null;
}

/**
 * PO-6 timeboxing: the PATCH that puts an open, untimed item into `slot` on `today`, and the one that takes it back out (no time again,
 * on the day, lane or weekly bucket it came from). Null for a closed or already timed item: nothing to timebox.
 */
export function timeboxPatch(
  item: Pick<ItemData, "status" | "scheduled_on" | "day" | "lane" | "target_week" | "start_min" | "end_min" | "all_day">,
  slot: { start_min: number; end_min: number },
  today: string,
): { patch: ItemPatch; undo: ItemPatch } | null {
  if (item.status !== "open" || timeOf(item)) return null;
  const from = item.scheduled_on ?? item.day;
  const lane = openLane(item.lane);
  const untimed: ItemPatch = { start_min: null, end_min: null };
  const undo: ItemPatch = from ? { day: from, ...untimed } : lane ? { lane } : { target_week: item.target_week ?? null };
  return { patch: { day: today, start_min: slot.start_min, end_min: slot.end_min }, undo };
}

/**
 * The POST body that brings a deleted item back as it was: text, stream, tags, notes, sub-tasks, weight, status, link and deadline,
 * its day and time or its lane. A dated pipeline item comes back in its lane first; restoreFollowUp puts its day and time back.
 */
export function restoreBody(item: ItemData): ItemCreate {
  const base: ItemCreate = {
    text: item.title,
    ...(item.stream ? { stream: item.stream } : {}),
    ...(item.products.length ? { products: item.products } : {}),
    ...(item.weight ? { weight: item.weight } : {}),
    ...(item.description ? { description: item.description } : {}),
    ...(item.checklist.length ? { checklist: item.checklist.map((l) => ({ text: l.text, done: l.done })) } : {}),
    ...(item.status === "done" || (item.status === "skipped" && !item.lane) ? { status: item.status } : {}),
    ...(item.link ? { link: item.link } : {}),
    ...(item.deadline_at ? { deadline_at: item.deadline_at } : {}),
    ...(item.tracked_seconds ? { tracked_seconds: item.tracked_seconds } : {}),
    ...(item.timer_started_at ? { timer_started_at: item.timer_started_at } : {}),
  };
  const lane = openLane(item.lane);
  const day = item.scheduled_on ?? item.day;
  if (lane && item.stream) return { ...base, lane };
  return { ...base, day: day ?? undefined, ...(timeOf(item) ?? {}) };
}

/** The second write of a restore: a dated pipeline item, re-made in its lane, goes back onto its day and time. Null when none is needed. */
export function restoreFollowUp(item: ItemData): ItemPatch | null {
  const lane = openLane(item.lane);
  const day = item.scheduled_on ?? item.day;
  return lane && item.stream && day ? { lane, day, ...(timeOf(item) ?? {}) } : null;
}

export type Move = "today" | "tomorrow" | "week" | "someday" | "skip";

export const MOVE_LABEL: Record<Move, string> = { today: "Today", tomorrow: "Tomorrow", week: "This week", someday: "Someday", skip: "Skip" };

/**
 * The PATCH a triage move sends, and the PATCH that undoes it (from the item as it was). Null when the move does not apply (an item
 * that is not open, or a move to where it already is). The undo puts back the day, the time, the lane and the week in one write.
 * With `week` (this week's label), This week puts a plain item in the weekly bucket (`target_week`, no stream needed); a pipeline item
 * still goes to its stream's Now. Without it, This week is the stream's Now lane (the older rule).
 */
export function movePatch(item: Pick<ItemData, "status" | "scheduled_on" | "day" | "lane" | "target_week" | "start_min" | "end_min" | "all_day">, move: Move, today: string, week = ""): { patch: ItemPatch; undo: ItemPatch } | null {
  if (item.status !== "open") return null;
  const from = item.scheduled_on ?? item.day;
  const lane = openLane(item.lane);
  const time = timeOf(item) ?? {};
  // Back where it was: a lane (with its day and time), a day (with its time), or the weekly bucket it sat in.
  const bucket: ItemPatch = { target_week: item.target_week ?? null };
  const back: ItemPatch = lane && !from ? { lane } : lane ? { lane, day: from!, ...time } : from ? { lane: null, day: from, ...time } : bucket;
  switch (move) {
    case "today":
    case "tomorrow": {
      const day = move === "today" ? today : addDays(today, 1);
      if (from === day) return null;
      return { patch: { day }, undo: lane && !from ? back : from ? { day: from, ...time } : bucket };
    }
    case "week":
      if (week && !lane) {
        if (item.target_week === week && !from) return null;
        return { patch: { target_week: week }, undo: from ? { day: from, ...time } : bucket };
      }
    // falls through: a pipeline item (or no week label) goes to its stream's Now lane
    case "someday": {
      const to = move === "week" ? "now" : "backlog";
      if (lane === to && !from) return null;
      return { patch: { lane: to }, undo: back };
    }
    case "skip":
      // A pipeline item cannot be skipped: it goes to Someday instead.
      return lane ? { patch: { lane: "backlog" }, undo: back } : { patch: { status: "skipped" }, undo: { status: item.status } };
  }
}

export const MAX_BATCH_IDS = 200;

/** Split a list of IDs into slices of at most `size` (API batch cap is 200). */
export function chunkIds<T>(list: readonly T[], size = MAX_BATCH_IDS): T[][] {
  const step = Math.max(1, Math.floor(size));
  const out: T[][] = [];
  for (let i = 0; i < list.length; i += step) out.push(list.slice(i, i + step));
  return out;
}

export interface DayMovePlan {
  /** "patch" updates scheduled_on only via PATCH /vault/items/{id} so separate due_on/start_on stay intact; "move" calls PUT /vault/tasks/move. */
  strategy: "patch" | "move";
  /** False when a due/start-only copy moves onto scheduled_on, where PUT /vault/tasks/move merges both dates and cannot losslessly undo. */
  canUndo: boolean;
}

/**
 * Choose how to move a task from `fromDay` to `toDay` on the calendar without clobbering separate `due_on`/`start_on` dates on move or Undo.
 */
export function planCalendarDayMove(
  item: Pick<ItemData, "scheduled_on" | "due_on" | "start_on">,
  fromDay: string,
  toDay: string,
): DayMovePlan {
  const hasSeparateDate =
    (item.due_on != null && item.due_on !== fromDay) ||
    (item.start_on != null && item.start_on !== fromDay);
  if (item.scheduled_on === fromDay && hasSeparateDate) {
    return { strategy: "patch", canUndo: true };
  }
  const collidesOnTarget =
    item.scheduled_on === toDay && (item.due_on === fromDay || item.start_on === fromDay);
  if (collidesOnTarget) {
    return { strategy: "move", canUndo: false };
  }
  return { strategy: "move", canUndo: true };
}

/** The next prayer after now (tomorrow's Fajr after Isha), with minutes to go. */
export function nextPrayer(day: ResolvedDay, nowMin: number): { name: string; at: number; inMin: number } | null {
  const list = Object.entries(day.prayers).map(([name, at]) => ({ name, at })).sort((a, b) => a.at - b.at);
  if (!list.length) return null;
  const next = list.find((p) => p.at > nowMin) ?? { ...list[0], at: list[0].at + 1440 };
  return { name: next.name[0].toUpperCase() + next.name.slice(1), at: next.at % 1440, inMin: next.at - nowMin };
}

/**
 * The one NEXT the Focus rail shows (PO-3): the nearer of the next prayer and the next block, so the rail never shows two NEXT rows
 * that disagree (tomorrow's first block against this afternoon's prayer). A tie goes to the prayer. `block` is the block's id.
 */
export function nextUp(day: ResolvedDay, nowMin: number): { kind: "prayer" | "block"; name: string; at: number; inMin: number } | null {
  const prayer = nextPrayer(day, nowMin);
  const b = nextBlock(day, nowMin);
  const block = b ? { kind: "block" as const, name: b.block, at: b.startMin % 1440, inMin: (((b.startMin - nowMin) % 1440) + 1440) % 1440 } : null;
  if (prayer && (!block || prayer.inMin <= block.inMin)) return { kind: "prayer", ...prayer };
  return block;
}

/** Where a timed item on today's list sits against the clock: past (its slot ended), now (inside it), later; null when untimed. */
export function slotPhase(item: Pick<ItemData, "all_day" | "start_min" | "end_min">, nowMin: number): "past" | "now" | "later" | null {
  if (item.all_day || item.start_min === null || item.end_min === null) return null;
  return nowMin >= item.end_min ? "past" : nowMin >= item.start_min ? "now" : "later";
}

/**
 * The one number a goal line shows (PO-3). A typed value that already carries a percentage ("62% paid") keeps it, and the checklist
 * shows as steps ("1/2"); otherwise the progress % (the checklist's, else the typed number). Never two percentages side by side.
 */
export function goalNumber(g: { value: string; progress: number | null; checklist: readonly { done: boolean }[] }): { text: string; title: string } | null {
  const ownPct = /\d\s*%/.test(g.value);
  const done = g.checklist.filter((c) => c.done).length;
  const steps = g.checklist.length;
  if (steps) {
    const title = `Checklist: ${done} of ${steps} done`;
    return ownPct ? { text: `${done}/${steps}`, title } : { text: `${g.progress ?? Math.round((100 * done) / steps)}%`, title };
  }
  return ownPct || g.progress === null ? null : { text: `${g.progress}%`, title: "Progress" };
}

/** "in 1h 05m" / "in 12m". */
export function countdown(min: number): string {
  const h = Math.floor(min / 60), m = min % 60;
  return h ? `in ${h}h ${String(m).padStart(2, "0")}m` : `in ${m}m`;
}

/** Evening: from Maghrib (or 18:00 when the schedule has none) until midnight, when the day's votes are due. */
export function isEvening(day: ResolvedDay | null, nowMin: number): boolean {
  const from = (day?.prayers as Record<string, number> | undefined)?.maghrib ?? 18 * 60;
  return nowMin >= from;
}
