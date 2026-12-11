/**
 * Pure geometry and layout rules for the full-page Calendar (Week Grid & Day Grid):
 * sleep-hour detection (with midnight wrap and 23:00-05:00 fallback), piecewise-linear
 * minute <-> pixel mapping with collapsible 26px sleep strips, zoom scale steps,
 * 15-minute slot snapping, and non-overlapping side-by-side event columns.
 *
 * Zero DOM dependencies, zero hardcoded colours.
 */

export const CAL_ZOOM_KEY = "niy-cal-zoom";
export const CAL_COLLAPSE_SLEEP_KEY = "niy-cal-collapse-sleep";

export const ZOOM_LEVELS = [
  { id: "compact", label: "Compact", pxPerHour: 32 },
  { id: "standard", label: "Standard", pxPerHour: 48 },
  { id: "roomy", label: "Roomy", pxPerHour: 68 },
  { id: "detail", label: "Detail", pxPerHour: 96 },
] as const;

export type ZoomId = (typeof ZOOM_LEVELS)[number]["id"];
export const ZOOM_STEPS = ZOOM_LEVELS.map((z) => z.pxPerHour) as readonly number[];
export const DEFAULT_ZOOM_PX = 48;

/** Fallback sleep window when a schedule configures no sleep block: 23:00-05:00 (wraps midnight). */
export const DEFAULT_SLEEP_START = 23 * 60;
export const DEFAULT_SLEEP_END = 5 * 60;
/** Height of one collapsed sleep strip in pixels. */
export const COLLAPSED_STRIP_PX = 26;
export const DEFAULT_SNAP_MIN = 15;

/** A contiguous sleep stretch inside [0, 1440]. */
export interface SleepSpan {
  start: number;
  end: number;
}

/** Minimal band shape read from schedule resolution. */
export interface ScheduleBandLike {
  block: string;
  from: number;
  to: number;
  sleep?: boolean;
}

/** One contiguous vertical piece of the 24-hour axis. */
export interface AxisSegment {
  kind: "active" | "collapsed";
  start: number;
  end: number;
  top: number;
  height: number;
}

export interface TimeAxis {
  pxPerHour: number;
  stripPx: number;
  segments: AxisSegment[];
  collapsedSpans: SleepSpan[];
  totalHeight: number;
  activeHeight: number;
  collapsedHeight: number;
  /** Fraction of total grid pixel height devoted to active (non-sleep) hours. */
  workRatio: number;
  /** Whole hours (0..23) whose hour mark sits in active (non-collapsed) space. */
  visibleHours: number[];
  /** Map any minute in [0, 1440] to a continuous pixel Y coordinate. */
  minuteToPx: (min: number) => number;
  /** Inverse of minuteToPx: map any pixel Y in [0, totalHeight] back to minutes in [0, 1440]. */
  pxToMinute: (y: number) => number;
  /** True when minute falls strictly inside a collapsed sleep strip. */
  isCollapsedMinute: (min: number) => boolean;
}

export function parseZoom(raw: string | null | undefined): number {
  if (!raw) return DEFAULT_ZOOM_PX;
  const trimmed = raw.trim().toLowerCase();
  const byId = ZOOM_LEVELS.find((z) => z.id === trimmed);
  if (byId) return byId.pxPerHour;
  const num = Number(trimmed);
  if (ZOOM_STEPS.includes(num)) return num;
  return DEFAULT_ZOOM_PX;
}

export function stepZoom(currentPx: number, delta: -1 | 1): number {
  const idx = ZOOM_STEPS.indexOf(currentPx);
  const base = idx >= 0 ? idx : ZOOM_STEPS.indexOf(DEFAULT_ZOOM_PX);
  const next = Math.max(0, Math.min(ZOOM_STEPS.length - 1, base + delta));
  return ZOOM_STEPS[next];
}

export function zoomLabel(pxPerHour: number): string {
  return ZOOM_LEVELS.find((z) => z.pxPerHour === pxPerHour)?.label ?? "Standard";
}

export function parseCollapseSleep(raw: string | null | undefined): boolean {
  if (raw === null || raw === undefined || raw === "") return true;
  const norm = raw.trim().toLowerCase();
  return norm !== "false" && norm !== "0" && norm !== "off";
}

/** Merge overlapping or touching spans within [0, 1440], sorted by start. */
export function mergeSpans(raw: readonly SleepSpan[]): SleepSpan[] {
  const valid = raw
    .map((s) => ({ start: Math.max(0, Math.min(1440, Math.round(s.start))), end: Math.max(0, Math.min(1440, Math.round(s.end))) }))
    .filter((s) => s.end > s.start)
    .sort((a, b) => a.start - b.start || a.end - b.end);
  const out: SleepSpan[] = [];
  for (const s of valid) {
    const prev = out[out.length - 1];
    if (prev && s.start <= prev.end) prev.end = Math.max(prev.end, s.end);
    else out.push({ ...s });
  }
  return out;
}

/**
 * Snap a sleep span inward to whole-hour boundaries so visible work/prayer hours
 * immediately bordering sleep keep clean full-hour lines and labels.
 * Spans shorter than 60 full minutes after inward snapping are omitted.
 */
function snapSleepInwardToHours(span: SleepSpan): SleepSpan | null {
  const start = span.start === 0 ? 0 : Math.ceil(span.start / 60) * 60;
  const end = span.end === 1440 ? 1440 : Math.floor(span.end / 60) * 60;
  return end - start >= 60 ? { start, end } : null;
}

/** Default fallback sleep spans: 00:00-05:00 and 23:00-24:00 (23:00-05:00 across midnight). */
export function fallbackSleepSpans(): SleepSpan[] {
  return [
    { start: 0, end: DEFAULT_SLEEP_END },
    { start: DEFAULT_SLEEP_START, end: 1440 },
  ];
}

/** True when a schedule band represents sleep. */
export function isSleepBand(band: Pick<ScheduleBandLike, "block" | "sleep">): boolean {
  return band.sleep === true || band.block.trim().toLowerCase() === "sleep";
}

/**
 * Convert a single sleep range (which may wrap midnight, e.g. start=1380, end=300 or end > 1440)
 * into 1 or 2 normalized spans inside [0, 1440].
 */
export function normalizeSleepRange(startMin: number, endMin: number): SleepSpan[] {
  const s = ((startMin % 1440) + 1440) % 1440;
  if (endMin > 1440) {
    const wrappedEnd = endMin - 1440;
    return mergeSpans([
      { start: 0, end: Math.min(1440, wrappedEnd) },
      { start: s, end: 1440 },
    ]);
  }
  const e = Math.max(0, Math.min(1440, endMin));
  if (e === s) return [];
  if (e < s) {
    return mergeSpans([
      { start: 0, end: e },
      { start: s, end: 1440 },
    ]);
  }
  return [{ start: s, end: e }];
}

/**
 * Detect collapsible whole-hour sleep spans for a single day's bands.
 * Falls back to 23:00-05:00 (00:00-05:00 & 23:00-24:00) when no sleep band is configured.
 */
export function detectDaySleepSpans(bands: readonly ScheduleBandLike[], useFallback = true): SleepSpan[] {
  const sleep = bands.filter(isSleepBand);
  if (!sleep.length) return useFallback ? fallbackSleepSpans() : [];
  const raw: SleepSpan[] = [];
  for (const b of sleep) {
    if (b.to > 1440 || b.to < b.from) raw.push(...normalizeSleepRange(b.from, b.to));
    else raw.push({ start: b.from, end: b.to });
  }
  const merged = mergeSpans(raw);
  const snapped = merged.map(snapSleepInwardToHours).filter((s): s is SleepSpan => s !== null);
  return snapped.length ? snapped : useFallback ? fallbackSleepSpans() : [];
}

/**
 * Detect collapsible whole-hour sleep spans shared across all days of a week (intersection),
 * so active morning/evening hours on any day (e.g. an earlier weekend Fajr) are never hidden.
 * Falls back to 23:00-05:00 when no day configures a sleep block.
 */
export function detectWeekSleepSpans(weekBands: readonly (readonly ScheduleBandLike[])[]): SleepSpan[] {
  if (!weekBands.length) return fallbackSleepSpans();
  const anySleep = weekBands.some((day) => day.some(isSleepBand));
  if (!anySleep) return fallbackSleepSpans();

  // An hour h (h*60 .. (h+1)*60) is sleep-collapsible iff every day covers it completely with sleep.
  const sleepHours = Array.from({ length: 24 }, (_, h) =>
    weekBands.every((day) => {
      const merged = mergeSpans(
        day.filter(isSleepBand).flatMap((b) =>
          b.to > 1440 || b.to < b.from ? normalizeSleepRange(b.from, b.to) : [{ start: b.from, end: b.to }],
        ),
      );
      return merged.some((s) => s.start <= h * 60 && s.end >= (h + 1) * 60);
    }),
  );

  const spans: SleepSpan[] = [];
  let runStart: number | null = null;
  for (let h = 0; h < 24; h++) {
    if (sleepHours[h]) {
      if (runStart === null) runStart = h * 60;
    } else if (runStart !== null) {
      spans.push({ start: runStart, end: h * 60 });
      runStart = null;
    }
  }
  if (runStart !== null) spans.push({ start: runStart, end: 1440 });
  return spans;
}

/**
 * Build a piecewise-linear time axis mapping [0, 1440] minutes to pixels.
 * When `collapsedSpans` is empty (24h expanded), every hour takes `pxPerHour` pixels.
 * When `collapsedSpans` is non-empty, each span compresses into a `stripPx` (26px) strip.
 */
export function createTimeAxis(opts: {
  pxPerHour: number;
  collapsedSpans: readonly SleepSpan[];
  stripPx?: number;
}): TimeAxis {
  const pxPerHour = Math.max(16, opts.pxPerHour);
  const stripPx = opts.stripPx ?? COLLAPSED_STRIP_PX;
  const collapsedSpans = mergeSpans(opts.collapsedSpans);

  const segments: AxisSegment[] = [];
  let cursor = 0;
  let y = 0;

  for (const span of collapsedSpans) {
    if (span.start > cursor) {
      const height = ((span.start - cursor) / 60) * pxPerHour;
      segments.push({ kind: "active", start: cursor, end: span.start, top: y, height });
      y += height;
    }
    segments.push({ kind: "collapsed", start: span.start, end: span.end, top: y, height: stripPx });
    y += stripPx;
    cursor = span.end;
  }
  if (cursor < 1440) {
    const height = ((1440 - cursor) / 60) * pxPerHour;
    segments.push({ kind: "active", start: cursor, end: 1440, top: y, height });
    y += height;
  }

  const totalHeight = y;
  const activeHeight = segments.filter((s) => s.kind === "active").reduce((sum, s) => sum + s.height, 0);
  const collapsedHeight = totalHeight - activeHeight;
  const workRatio = totalHeight > 0 ? activeHeight / totalHeight : 1;

  const isCollapsedMinute = (min: number) => collapsedSpans.some((s) => min > s.start && min < s.end);

  const visibleHours = Array.from({ length: 24 }, (_, h) => h).filter((h) => {
    const m = h * 60;
    // Include hour boundary if it starts an active segment or sits inside an active segment.
    return segments.some((seg) => seg.kind === "active" && m >= seg.start && m < seg.end);
  });

  const minuteToPx = (min: number): number => {
    const clamped = Math.max(0, Math.min(1440, min));
    if (clamped === 1440) return totalHeight;
    for (const seg of segments) {
      if (clamped >= seg.start && clamped < seg.end) {
        const span = seg.end - seg.start;
        return seg.top + ((clamped - seg.start) / span) * seg.height;
      }
    }
    return totalHeight;
  };

  const pxToMinute = (px: number): number => {
    const clamped = Math.max(0, Math.min(totalHeight, px));
    if (clamped >= totalHeight) return 1440;
    for (const seg of segments) {
      if (clamped >= seg.top && clamped < seg.top + seg.height) {
        const span = seg.end - seg.start;
        return seg.start + ((clamped - seg.top) / seg.height) * span;
      }
    }
    return 1440;
  };

  return {
    pxPerHour,
    stripPx,
    segments,
    collapsedSpans,
    totalHeight,
    activeHeight,
    collapsedHeight,
    workRatio,
    visibleHours,
    minuteToPx,
    pxToMinute,
    isCollapsedMinute,
  };
}

/** True when a timed interval [startMin, endMin) overlaps a collapsed sleep span. */
export function touchesSleepSpan(startMin: number, endMin: number, span: SleepSpan): boolean {
  return startMin < span.end && endMin > span.start;
}

/** True when a timed interval lies completely inside a collapsed sleep span (hidden under the strip). */
export function hiddenBySleepSpan(startMin: number, endMin: number, spans: readonly SleepSpan[]): boolean {
  return spans.some((s) => startMin >= s.start && endMin <= s.end);
}

/** Count how many timed items overlap or fall inside `span`. */
export function countItemsInSpan(items: readonly { start_min: number | null; end_min: number | null }[], span: SleepSpan): number {
  let n = 0;
  for (const i of items) {
    if (i.start_min !== null && i.end_min !== null && touchesSleepSpan(i.start_min, i.end_min, span)) n++;
  }
  return n;
}

/** Format a sleep span cleanly for the collapsed strip label, e.g. "00:00–05:00" or "23:00–24:00". */
export function formatSpanLabel(span: SleepSpan): string {
  const fmt = (m: number) => {
    const h = Math.floor(m / 60);
    const r = m % 60;
    return `${String(h).padStart(2, "0")}:${String(r).padStart(2, "0")}`;
  };
  return `${fmt(span.start)}–${fmt(span.end)}`;
}

/** Snap a minute coordinate to the nearest `step` (default 15 min) inside [0, 1440]. */
export function snapMinutes(min: number, step = DEFAULT_SNAP_MIN): number {
  const clamped = Math.max(0, Math.min(1440, min));
  return Math.max(0, Math.min(1440, Math.round(clamped / step) * step));
}

/** Compute a clean [start, end] slot from a click/drag selection, defaulting a click to `defaultDuration` (60m). */
export function normalizeSlotRange(fromMin: number, toMin: number, step = DEFAULT_SNAP_MIN, defaultDuration = 60): { start: number; end: number } {
  const a = snapMinutes(Math.min(fromMin, toMin), step);
  let b = snapMinutes(Math.max(fromMin, toMin), step);
  if (b - a < step) b = a + defaultDuration;
  if (b > 1440) {
    b = 1440;
    return { start: Math.max(0, Math.min(a, 1440 - step)), end: b };
  }
  return { start: a, end: b };
}

export interface ColumnPlacement<T> {
  item: T;
  col: number;
  cols: number;
}

/**
 * Assign side-by-side non-overlapping columns for timed items so overlapping events share width evenly.
 */
export function computeOverlapColumns<T extends { start_min: number; end_min: number }>(items: readonly T[]): ColumnPlacement<T>[] {
  const sorted = [...items].sort((a, b) => a.start_min - b.start_min || (b.end_min - b.start_min) - (a.end_min - a.start_min));
  const out: ColumnPlacement<T>[] = [];
  let group: { item: T; col: number }[] = [];
  let groupEnd = -1;

  const flush = () => {
    if (!group.length) return;
    const cols = Math.max(0, ...group.map((g) => g.col)) + 1;
    for (const g of group) out.push({ item: g.item, col: g.col, cols });
    group = [];
  };

  for (const item of sorted) {
    if (group.length && item.start_min >= groupEnd) {
      flush();
      groupEnd = -1;
    }
    const taken = new Set(group.filter((g) => g.item.end_min > item.start_min).map((g) => g.col));
    let col = 0;
    while (taken.has(col)) col++;
    group.push({ item, col });
    groupEnd = Math.max(groupEnd, item.end_min);
  }
  flush();
  return out;
}

/** Compute an ideal initial scrollTop (px) to open onto the user's active day (current time, or first active hour). */
export function initialScrollTop(axis: TimeAxis, targetMin: number, viewportHeight = 720): number {
  const pad = Math.min(180, Math.max(60, Math.round(viewportHeight * 0.22)));
  return Math.max(0, Math.round(axis.minuteToPx(targetMin) - pad));
}

/* ---------- PO-5: prayer chips that never sit on an hour label, the smart first scroll, the one-row all-day strip ---------- */

/** A prayer chip's height in the day grid's gutter (two 12px lines and a 1px border), and an hour label's half height. */
export const PRAYER_CHIP_H = 26;
export const HOUR_LABEL_HALF = 7;

/**
 * Where each prayer chip goes in the gutter: as near its prayer line as it can (centred on it), but never over an hour label or
 * another chip. A chip may move up to `maxShift` px; the line and the diamond in the day column still mark the exact minute. When no
 * spot that close is free (the Compact zoom has no room between labels), the chip stays on its line and the labels it covers are
 * returned in `hidden`, so the two never draw over each other.
 */
export function placePrayerChips(
  chips: readonly { key: string; at: number }[],
  labels: readonly { key: number; top: number }[],
  { chipH = PRAYER_CHIP_H, half = HOUR_LABEL_HALF, gap = 2, maxShift = 30, floor = 0 } = {},
): { tops: Record<string, number>; hidden: Set<number> } {
  const tops: Record<string, number> = {};
  const hidden = new Set<number>();
  const taken: [number, number][] = [];
  const blocks = labels.map((l) => [l.top - half - gap, l.top + half + gap] as [number, number]);
  const clear = (t: number) => [...blocks, ...taken].every(([a, b]) => t + chipH <= a || t >= b);
  for (const c of [...chips].sort((a, b) => a.at - b.at)) {
    const want = Math.max(floor, c.at - chipH / 2);
    const options = [want, ...[...blocks, ...taken].flatMap(([a, b]) => [b, a - chipH])]
      .filter((t) => t >= floor && Math.abs(t - want) <= maxShift && clear(t))
      .sort((a, b) => Math.abs(a - want) - Math.abs(b - want) || a - b);
    const top = options[0] ?? want;
    if (options.length === 0) {
      for (const l of labels) if (top < l.top + half + gap && l.top - half - gap < top + chipH) hidden.add(l.key);
    }
    tops[c.key] = top;
    taken.push([top - gap, top + chipH + gap]);
  }
  return { tops, hidden };
}

/**
 * The first scroll of a time grid (PO-5): open at the earlier of an hour before now and the first timed item, so the day's first
 * item is in view, but never so early that the now line falls below the fold. With neither (another day, nothing timed) it opens
 * on `fallbackMin` as before. Minutes inside a collapsed sleep span are ignored.
 */
export function smartScrollTop(axis: TimeAxis, t: { nowMin: number | null; firstMin: number | null; fallbackMin: number }, viewportHeight = 720): number {
  const seen = (m: number | null) => (m !== null && !axis.isCollapsedMinute(m) ? m : null);
  const now = seen(t.nowMin);
  const first = seen(t.firstMin);
  const wants = [now !== null ? Math.max(0, now - 60) : null, first].filter((m): m is number => m !== null);
  if (!wants.length) return initialScrollTop(axis, t.fallbackMin, viewportHeight);
  let top = axis.minuteToPx(Math.min(...wants)) - 16;
  if (now !== null) top = Math.max(top, axis.minuteToPx(now) - viewportHeight + 48);
  return Math.max(0, Math.round(top));
}

/** How many items wrapped past the first row, from each item's offsetTop (the all-day strip shows one row and a "+N" toggle). */
export function hiddenAfterFirstRow(tops: readonly number[], tolerance = 2): number {
  if (!tops.length) return 0;
  const first = Math.min(...tops);
  return tops.filter((t) => t > first + tolerance).length;
}
