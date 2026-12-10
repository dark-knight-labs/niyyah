/** Week labels as the API names them ("2026-W50"): the ISO week of the configured week's Tuesday (rules.week_for). */
import { addDays, startOfWeek } from "@/lib/week";

function isoWeek(iso: string): { year: number; week: number } {
  const d = new Date(`${iso}T00:00:00Z`);
  const day = (d.getUTCDay() + 6) % 7;              // Monday = 0
  const thursday = new Date(d.getTime() + (3 - day) * 86_400_000);
  const year = thursday.getUTCFullYear();
  const jan4 = new Date(Date.UTC(year, 0, 4));
  const firstThursday = new Date(jan4.getTime() + (3 - ((jan4.getUTCDay() + 6) % 7)) * 86_400_000);
  return { year, week: 1 + Math.round((thursday.getTime() - firstThursday.getTime()) / (7 * 86_400_000)) };
}

/** The label of the week holding `iso` under `weekStart` (Monday = 0 ... Sunday = 6). */
export function weekLabel(iso: string, weekStart: number): string {
  const start = startOfWeek(iso, weekStart);
  const tuesday = addDays(start, (1 - weekStart + 7) % 7);
  const { year, week } = isoWeek(tuesday);
  return `${year}-W${String(week).padStart(2, "0")}`;
}

/** The seven ISO dates of the week holding `iso`, first day first. */
export function weekDates(iso: string, weekStart: number): string[] {
  const start = startOfWeek(iso, weekStart);
  return Array.from({ length: 7 }, (_, i) => addDays(start, i));
}
