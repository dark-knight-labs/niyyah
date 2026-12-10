/**
 * The 7-Day Weekly Domino & Bridge Matrix: one row per live stream (plus "General" for items with no stream) across the seven days of
 * the week. A cell holds the finished items of that stream on that day (■), its open scheduled items (□) and whether the stream owns a
 * routine block on that day (·). Items in the week's bucket with no day are counted at the row's end. Pure, shared by the desk and Plan.
 */
import type { VaultScheduleData } from "@/lib/routine";
import type { ItemData } from "@/lib/vault-types";

export const GENERAL = "__general";
const WEEKDAY_KEYS = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];

export interface MatrixStream { id: string; label: string; color: string; domino?: { text: string; done: boolean } | null }

export interface MatrixCell { day: string; done: number; open: number; routine: boolean; today: boolean; titles: string[] }

export interface MatrixRow { id: string; label: string; color: string | null; domino: { text: string; done: boolean } | null; cells: MatrixCell[]; bucket: number }

/** The day an item sits on in the matrix: the day it was finished, else its scheduled day; null for a bucket item with no day. */
export function matrixDay(item: ItemData): string | null {
  if (item.done) return item.done_on ?? item.scheduled_on ?? item.day ?? null;
  return item.scheduled_on ?? item.day ?? null;
}

/** Streams owning a routine block on each date (weekday or weekend schedule, as the schedule's weekend days say). */
export function routineOwners(schedule: VaultScheduleData | null, dates: readonly string[]): Map<string, Set<string>> {
  const out = new Map<string, Set<string>>();
  for (const d of dates) {
    const key = WEEKDAY_KEYS[new Date(`${d}T00:00:00Z`).getUTCDay()];
    const type = schedule?.meta.weekend_days?.includes(key) ? "weekend" : "weekday";
    out.set(d, new Set((schedule?.days[type] ?? []).map((b) => b.stream).filter((s): s is string => !!s)));
  }
  return out;
}

export function buildMatrix(dates: readonly string[], items: readonly ItemData[], streams: readonly MatrixStream[], schedule: VaultScheduleData | null, today: string): MatrixRow[] {
  const owners = routineOwners(schedule, dates);
  const known = new Set(streams.map((s) => s.id));
  const own = items.filter((i) => i.kind === "task" && i.id !== null && i.status !== "skipped");
  const rowOf = (i: ItemData) => (i.stream && known.has(i.stream) ? i.stream : GENERAL);
  const defs: MatrixStream[] = [...streams, { id: GENERAL, label: "General", color: "" }];
  return defs.map((s) => {
    const mine = own.filter((i) => rowOf(i) === s.id);
    const cells = dates.map((day) => {
      const here = mine.filter((i) => matrixDay(i) === day);
      return {
        day, today: day === today, routine: s.id !== GENERAL && !!owners.get(day)?.has(s.id),
        done: here.filter((i) => i.done).length, open: here.filter((i) => !i.done).length, titles: here.map((i) => i.title),
      };
    });
    return { id: s.id, label: s.label, color: s.id === GENERAL ? null : s.color, domino: s.domino ?? null, cells, bucket: mine.filter((i) => !i.done && matrixDay(i) === null).length };
  }).filter((r) => r.id !== GENERAL || r.cells.some((c) => c.done || c.open) || r.bucket > 0);
}

/** The capture line a cell click starts with: "@stream <weekday>" (or just the weekday for General), ready for the task text. */
export function cellCapture(row: Pick<MatrixRow, "id">, day: string, today: string): string {
  const when = day === today ? "today" : WEEKDAY_KEYS[new Date(`${day}T00:00:00Z`).getUTCDay()];
  return row.id === GENERAL ? when : `@${row.id} ${when}`;
}
