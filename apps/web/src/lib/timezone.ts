/** The one place that decides which time zone "today" is read in, so Overview, Plan and Progress agree. */

export const FALLBACK_TZ = "UTC";

/** True when `tz` is an IANA zone the runtime's Intl understands. */
export function isValidTz(tz: string | null | undefined): tz is string {
  if (!tz) return false;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

/** The schedule's zone (set in Settings) wins, then the account's zone, then UTC. */
export function resolveTz(scheduleTz?: string | null, userTz?: string | null): string {
  if (isValidTz(scheduleTz)) return scheduleTz;
  if (isValidTz(userTz)) return userTz;
  return FALLBACK_TZ;
}
