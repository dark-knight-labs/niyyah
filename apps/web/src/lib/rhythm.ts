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
