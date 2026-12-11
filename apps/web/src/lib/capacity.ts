/**
 * The Prayer-Aware Daily Capacity Vessel: today's remaining free block time (the schedule's blocks from now on, minus prayer gaps and
 * timed calendar events, scaled by the day's mode) against what is still open on today's list (each item's estimate, 30 min when it
 * has none). Without a schedule it falls back to a five-item unit vessel. Pure, so the desk and the tests share it.
 */
import { readEstimate } from "@/lib/quick-capture";
import type { ResolvedDay } from "@/lib/routine";
import type { ItemData } from "@/lib/vault-types";

export const DEFAULT_ESTIMATE = 30;
export const PRAYER_GAP = 20;           // minutes a prayer takes out of a block
export const UNIT_CAPACITY = 5;         // the fallback vessel: five items
export const CALM_MAX = 0.85;

/** How much of the free time a mode leaves for committed work. */
export const MODE_FACTOR: Record<string, number> = {
  full: 1, fasting: 0.85, yellow: 0.75, ramadan: 0.7, compressed: 0.6, minimal: 0.4, off: 0,
};
/** Blocks that are not working or personal time. */
const REST_BLOCK = /sleep|rest|nap|bed/i;

type Span = [number, number];

function merge(spans: Span[]): Span[] {
  const out: Span[] = [];
  for (const s of [...spans].sort((a, b) => a[0] - b[0])) {
    const last = out[out.length - 1];
    if (last && s[0] <= last[1]) last[1] = Math.max(last[1], s[1]);
    else out.push([s[0], s[1]]);
  }
  return out;
}

function subtract(spans: Span[], cut: Span[]): Span[] {
  let left = spans;
  for (const [cs, ce] of merge(cut)) {
    left = left.flatMap(([s, e]) => (ce <= s || cs >= e ? [[s, e] as Span] : [...(cs > s ? [[s, cs] as Span] : []), ...(ce < e ? [[ce, e] as Span] : [])]));
  }
  return left;
}

type TimedLike = { start_min: number | null; end_min: number | null; all_day: boolean };

/** Today's free spans after `nowMin`: working blocks (no sleep/rest) minus prayer gaps and timed events, merged and in order. */
export function freeSpans(day: ResolvedDay, nowMin: number, events: readonly TimedLike[] = []): [number, number][] {
  const blocks = merge(day.blocks.filter((b) => !REST_BLOCK.test(b.block)).map((b) => [Math.max(b.startMin, nowMin), Math.min(b.endMin, 1440)] as Span).filter(([s, e]) => e > s));
  const prayers = Object.values(day.prayers).map((p) => [p, p + PRAYER_GAP] as Span);
  // A malformed event (end at or before start) cuts nothing: an inverted span would double-count in subtract().
  const timed = events.filter((e) => !e.all_day && e.start_min !== null && e.end_min !== null && e.end_min > e.start_min).map((e) => [e.start_min!, e.end_min!] as Span);
  return merge(subtract(blocks, [...prayers, ...timed]));
}

/** Minutes of block time left today after `nowMin`, before the mode factor. */
export function freeMinutes(day: ResolvedDay, nowMin: number, events: readonly TimedLike[] = []): number {
  return freeSpans(day, nowMin, events).reduce((sum, [s, e]) => sum + (e - s), 0);
}

/** Slot starts land on this grid (minutes): 13:07 becomes 13:10. */
export const SLOT_STEP = 5;

/**
 * PO-6 timeboxing: the first free stretch today, from `nowMin` on, long enough for `durationMin` (30 when unset or not positive), its
 * start rounded up to the 5-minute grid. Free = the working blocks minus prayer gaps and timed events (see freeSpans). Null when no
 * stretch that long is left today.
 */
export function nextFreeSlot(day: ResolvedDay, nowMin: number, events: readonly TimedLike[] = [], durationMin: number = DEFAULT_ESTIMATE): { start_min: number; end_min: number } | null {
  const need = Number.isFinite(durationMin) && durationMin > 0 ? Math.round(durationMin) : DEFAULT_ESTIMATE;
  for (const [s, e] of freeSpans(day, nowMin, events)) {
    const start = Math.ceil(s / SLOT_STEP) * SLOT_STEP;
    if (start + need <= e) return { start_min: start, end_min: start + need };
  }
  return null;
}

/** An open item's weight on the vessel, in minutes. */
export function itemMinutes(item: Pick<ItemData, "est_minutes" | "description">): number {
  return item.est_minutes ?? readEstimate(item.description) ?? DEFAULT_ESTIMATE;
}

export type VesselState = "calm" | "deep" | "over" | "rest";

/** Why a scheduled day has no work time to measure against (PO-3): then the vessel is a calm note, never an overflow alarm. */
export type VesselRest = "none-today" | "none-left" | "off";

export const REST_LABEL: Record<VesselRest, string> = {
  "none-today": "No work block today",
  "none-left": "No work block left today",
  off: "Off day",
};

export interface VesselSlice { id: number; title: string; amount: number; start: number }

export interface Vessel {
  /** minutes: a schedule drives it; units: the five-item fallback. */
  kind: "minutes" | "units";
  capacity: number;
  load: number;
  /** load / capacity (Infinity when nothing fits: an off day). */
  ratio: number;
  state: VesselState;
  /** How far past the ceiling (minutes or items); 0 when under, and 0 at rest. */
  over: number;
  /** Set when a scheduled day has no work time left to fill (weekend, after hours, an Off mode): state is "rest", nothing is over. */
  rest: VesselRest | null;
  slices: VesselSlice[];
}

export function vessel(open: readonly ItemData[], opts: { day: ResolvedDay | null; nowMin: number; mode?: string | null; events?: readonly { start_min: number | null; end_min: number | null; all_day: boolean }[] }): Vessel {
  const scheduled = !!opts.day && opts.day.blocks.length > 0;
  const kind = scheduled ? "minutes" : "units";
  const factor = MODE_FACTOR[opts.mode ?? "full"] ?? 1;
  // The mode shrinks both: minutes on a scheduled day, the five-item fallback without one (an off day holds nothing).
  const free = scheduled ? freeMinutes(opts.day!, opts.nowMin, opts.events) : UNIT_CAPACITY;
  const capacity = Math.round(free * factor);
  let at = 0;
  const slices = open.filter((i) => i.id !== null).map((i) => {
    const amount = kind === "minutes" ? itemMinutes(i) : 1;
    const slice = { id: i.id!, title: i.title, amount, start: at };
    at += amount;
    return slice;
  });
  const load = at;
  const ratio = capacity > 0 ? load / capacity : load > 0 ? Infinity : 0;
  // Nothing to overflow when no work time is left: an errand list on a weekend afternoon is not a crisis. A real block overflows.
  const rest: VesselRest | null = !scheduled || capacity > 0 ? null
    : free > 0 ? "off" : freeMinutes(opts.day!, 0) > 0 ? "none-left" : "none-today";
  if (rest) return { kind, capacity, load, ratio, state: "rest", over: 0, rest, slices };
  const state: VesselState = ratio > 1 ? "over" : ratio > CALM_MAX ? "deep" : "calm";
  return { kind, capacity, load, ratio, state, over: Math.max(0, load - capacity), rest: null, slices };
}

/** The open items to move off today to bring the vessel back under its ceiling: lightest weight first, then the longest. */
export function reliefCandidates(open: readonly ItemData[], v: Vessel): number[] {
  if (v.over <= 0) return [];
  const amount = (i: ItemData) => (v.kind === "minutes" ? itemMinutes(i) : 1);
  const order = open.filter((i) => i.id !== null).map((item, n) => ({ item, n }))
    .sort((a, b) => a.item.weight - b.item.weight || amount(b.item) - amount(a.item) || b.n - a.n);
  const out: number[] = [];
  let freed = 0;
  for (const { item } of order) {
    if (freed >= v.over) break;
    out.push(item.id!);
    freed += amount(item);
  }
  return out;
}

/** "1h 15m" / "45m" / "3 items". */
export function vesselAmount(n: number, kind: Vessel["kind"]): string {
  if (kind === "units") return `${n} item${n === 1 ? "" : "s"}`;
  const h = Math.floor(n / 60), m = Math.round(n % 60);
  return h ? `${h}h${m ? ` ${m}m` : ""}` : `${m}m`;
}
