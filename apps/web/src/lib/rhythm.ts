/**
 * The Mode-Normalized 14-Day Momentum Rhythm on /progress: the server's daily rolling consistency (rest days keep the rhythm) and the
 * daily intentional-alignment share, folded into the strip chart's columns (a column is a day, or a week past 90 days), plus the
 * SVG geometry of the 70-100% band and the rhythm line. Pure, so the chart and the tests share it.
 */
import type { Column } from "@/lib/progress";
import type { AlignmentPoint, RhythmPoint } from "@/lib/vault-types";

export const BAND_LOW = 0.7;
export const BAND_HIGH = 1;

/** Per column: the mean rhythm of its days that have one; null when none does. */
export function columnRhythm(cols: readonly Column[], byDate: ReadonlyMap<string, RhythmPoint>): (number | null)[] {
  return cols.map((c) => {
    const vals = c.dates.map((d) => byDate.get(d)?.value).filter((v): v is number => typeof v === "number");
    return vals.length ? vals.reduce((a, b) => a + b, 0) / vals.length : null;
  });
}

/** Per column: finished items linked to a stream / all finished items, over the column's days; null with none finished. */
export function columnAlignment(cols: readonly Column[], byDate: ReadonlyMap<string, AlignmentPoint>): (number | null)[] {
  return cols.map((c) => {
    let done = 0, aligned = 0;
    for (const d of c.dates) { const a = byDate.get(d); if (a) { done += a.completed; aligned += a.aligned; } }
    return done ? aligned / done : null;
  });
}

/** y for a 0-1 value in a box `h` high with `pad` top and bottom. */
export const rhythmY = (v: number, h: number, pad = 2) => pad + (1 - Math.max(0, Math.min(1, v))) * (h - 2 * pad);

/**
 * The rhythm line as an SVG path through column centres; a null column breaks the line (a new M). A value with no neighbour (a first
 * logged day, a one-day range) gets a short flat dash across its column, so it still shows (a lone M draws nothing).
 */
export function rhythmPath(values: readonly (number | null)[], col: number, h: number): string {
  let out = "";
  values.forEach((v, i) => {
    if (v === null) return;
    const x = i * col + col / 2, y = rhythmY(v, h).toFixed(1);
    const before = i > 0 && values[i - 1] !== null, after = i < values.length - 1 && values[i + 1] !== null;
    if (before) out += `L${x.toFixed(1)} ${y} `;
    else if (after) out += `M${x.toFixed(1)} ${y} `;
    else out += `M${(x - col * 0.3).toFixed(1)} ${y} L${(x + col * 0.3).toFixed(1)} ${y} `;
  });
  return out.trim();
}

/** The latest rhythm value up to and including `date`, for the header stat. */
export function latestRhythm(points: readonly RhythmPoint[], date: string): number | null {
  for (let i = points.length - 1; i >= 0; i--) if (points[i].date <= date && points[i].value !== null) return points[i].value;
  return null;
}

type Pt = { x: number; y: number };
const f1 = (n: number) => n.toFixed(1);

/** Runs of consecutive non-null columns as points (a null column breaks the curve). */
function runsOf(values: readonly (number | null)[], col: number, h: number): Pt[][] {
  const runs: Pt[][] = [];
  let run: Pt[] = [];
  values.forEach((v, i) => {
    if (v === null) {
      if (run.length) runs.push(run);
      run = [];
    } else run.push({ x: i * col + col / 2, y: rhythmY(v, h) });
  });
  if (run.length) runs.push(run);
  return runs;
}

/** One run as a cubic Bézier (Catmull-Rom, 1/6 tangents, control y kept inside the box); a lone point is a short dash. */
function curve(r: Pt[], col: number, h: number): string {
  if (r.length === 1) return `M${f1(r[0].x - col * 0.3)} ${f1(r[0].y)} L${f1(r[0].x + col * 0.3)} ${f1(r[0].y)}`;
  const lo = rhythmY(1, h), hi = rhythmY(0, h);
  const cy = (y: number) => Math.max(lo, Math.min(hi, y));
  let d = `M${f1(r[0].x)} ${f1(r[0].y)}`;
  for (let i = 0; i < r.length - 1; i++) {
    const p0 = r[i - 1] ?? r[i], p1 = r[i], p2 = r[i + 1], p3 = r[i + 2] ?? p2;
    d += ` C${f1(p1.x + (p2.x - p0.x) / 6)} ${f1(cy(p1.y + (p2.y - p0.y) / 6))} ${f1(p2.x - (p3.x - p1.x) / 6)} ${f1(cy(p2.y - (p3.y - p1.y) / 6))} ${f1(p2.x)} ${f1(p2.y)}`;
  }
  return d;
}

/** The rhythm as a smooth momentum curve through column centres; a null column breaks it. */
export function smoothPath(values: readonly (number | null)[], col: number, h: number): string {
  return runsOf(values, col, h).map((r) => curve(r, col, h)).join(" ");
}

/** The area under `smoothPath`, each run closed down to the 0% baseline (for a soft fill). */
export function smoothArea(values: readonly (number | null)[], col: number, h: number): string {
  const base = f1(rhythmY(0, h));
  return runsOf(values, col, h)
    .map((r) => {
      const x0 = r.length === 1 ? r[0].x - col * 0.3 : r[0].x, x1 = r.length === 1 ? r[0].x + col * 0.3 : r[r.length - 1].x;
      return `${curve(r, col, h)} L${f1(x1)} ${base} L${f1(x0)} ${base} Z`;
    })
    .join(" ");
}

/** Mean rhythm of the `days` ending at `date` against the `days` before them: { now, before, delta } (delta in points, null when either is empty). */
export function periodDelta(points: readonly RhythmPoint[], date: string, days = 14): { now: number | null; before: number | null; delta: number | null } {
  const upTo = points.filter((p) => p.date <= date && p.value !== null).sort((a, b) => (a.date < b.date ? -1 : 1));
  const end = Date.parse(date + "T00:00:00Z");
  const within = (p: RhythmPoint, from: number, to: number) => {
    const age = Math.round((end - Date.parse(p.date + "T00:00:00Z")) / 86_400_000);
    return age >= from && age < to;
  };
  const mean = (list: RhythmPoint[]) => (list.length ? list.reduce((a, p) => a + (p.value as number), 0) / list.length : null);
  const now = mean(upTo.filter((p) => within(p, 0, days)));
  const before = mean(upTo.filter((p) => within(p, days, 2 * days)));
  return { now, before, delta: now !== null && before !== null ? Math.round((now - before) * 100) : null };
}
