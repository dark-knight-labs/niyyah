import { resolveTz } from "@/lib/timezone";
import { DEFAULT_WEEK_START } from "@/lib/week";

/** The zone and week start every page counts days and weeks in.
 * The saved schedule wins; without one, the account's zone and Sunday (until Phase 2): the same fallback chain as the API's `_calendar`
 * (apps/api/app/api/v1/vault.py), so a page and the route it writes to never disagree about "today". */
export interface CalendarPrefs { tz: string; weekStart: number; }

export function calendarPrefs(schedule: { meta: { tz?: string | null; week_start?: number | null } } | null | undefined, accountTz?: string | null): CalendarPrefs {
  const start = schedule?.meta.week_start;
  return { tz: resolveTz(schedule?.meta.tz, accountTz), weekStart: Number.isInteger(start) && start! >= 0 && start! <= 6 ? start! : DEFAULT_WEEK_START };
}
