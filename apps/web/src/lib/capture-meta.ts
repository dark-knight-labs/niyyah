/**
 * Pure formatting and safety helpers for Mac Niyyah Capture task metadata:
 * `link`, `deadline_at`, `tracked_seconds`, and `timer_started_at`.
 */

const MAX_LINK_LEN = 2048;

/**
 * Return a trimmed absolute http:// or https:// URL, or null for anything else
 * (rejects javascript:, data:, file:, relative paths, whitespace/control chars).
 */
export function safeHttpUrl(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > MAX_LINK_LEN) return null;
  if (!/^https?:\/\//i.test(trimmed)) return null;
  for (let i = 0; i < trimmed.length; i++) {
    const code = trimmed.charCodeAt(i);
    if (code < 33 || code === 127) return null;
  }
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
    if (!parsed.hostname) return null;
    return parsed.href;
  } catch {
    return null;
  }
}

/** Concise host label for a validated http(s) URL (e.g. "github.com"). */
export function linkHost(validUrl: string): string {
  try {
    return new URL(validUrl).hostname.replace(/^www\./i, "");
  } catch {
    return validUrl;
  }
}

/**
 * Total tracked seconds combining banked `tracked_seconds` with elapsed time from an active
 * `timer_started_at` ISO timestamp.
 */
export function liveTrackedSeconds(
  trackedSeconds: number | null | undefined,
  timerStartedAt: string | null | undefined,
  nowMs: number,
): { seconds: number; running: boolean } {
  const banked = Math.max(0, Math.floor(trackedSeconds ?? 0));
  if (!timerStartedAt) return { seconds: banked, running: false };
  const startedMs = Date.parse(timerStartedAt);
  if (Number.isNaN(startedMs)) return { seconds: banked, running: false };
  const elapsed = Math.max(0, Math.floor((nowMs - startedMs) / 1000));
  return { seconds: banked + elapsed, running: true };
}

/**
 * Tabular-mono duration text:
 * - Static (default): "45s", "42m", "1h 15m", "2h" ("" when 0).
 * - Live (withSeconds = true): "0m 12s", "42m 05s", "1h 15m 04s" so live ticks read cleanly.
 */
export function formatTrackedDuration(totalSeconds: number, withSeconds = false): string {
  const s = Math.max(0, Math.floor(totalSeconds));
  if (!withSeconds && s === 0) return "";
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  if (withSeconds) {
    if (h > 0) return `${h}h ${String(m).padStart(2, "0")}m ${String(sec).padStart(2, "0")}s`;
    return `${m}m ${String(sec).padStart(2, "0")}s`;
  }
  if (h > 0) return m > 0 ? `${h}h ${m}m` : `${h}h`;
  if (m > 0) return `${m}m`;
  return `${sec}s`;
}

export interface FormattedDeadline {
  /** Compact pill label, e.g. "Due 17:00", "Due Thu 17:00", or "Due 18 Dec 17:00". */
  label: string;
  /** Full readable timestamp for hover/title attribute. */
  title: string;
  /** True when the deadline instant is strictly before `nowMs`. */
  overdue: boolean;
}

/** Calendar day string "YYYY-MM-DD" in the given IANA timezone (or local zone if omitted). */
function ymdInZone(d: Date, tz?: string): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    ...(tz ? { timeZone: tz } : {}),
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(d);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "00";
  return `${get("year")}-${get("month")}-${get("day")}`;
}

/** Format an ISO `deadline_at` timestamp in `tz` relative to `nowMs`. Returns null if invalid/missing. */
export function formatDeadline(deadlineAt: string | null | undefined, nowMs: number, tz?: string): FormattedDeadline | null {
  if (!deadlineAt) return null;
  const ms = Date.parse(deadlineAt);
  if (Number.isNaN(ms)) return null;
  const due = new Date(ms);
  const now = new Date(nowMs);
  const zoneOpt = tz ? { timeZone: tz } : {};
  const timeText = new Intl.DateTimeFormat("en-GB", {
    ...zoneOpt,
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).format(due);
  const dueYmd = ymdInZone(due, tz);
  const nowYmd = ymdInZone(now, tz);
  const dayDiff = Math.round((Date.parse(`${dueYmd}T00:00:00Z`) - Date.parse(`${nowYmd}T00:00:00Z`)) / 86_400_000);

  let label: string;
  if (dayDiff === 0) {
    label = `Due ${timeText}`;
  } else if (Math.abs(dayDiff) <= 6) {
    const weekday = new Intl.DateTimeFormat("en-GB", { ...zoneOpt, weekday: "short" }).format(due);
    label = `Due ${weekday} ${timeText}`;
  } else {
    const datePart = new Intl.DateTimeFormat("en-GB", { ...zoneOpt, day: "numeric", month: "short" }).format(due);
    label = `Due ${datePart} ${timeText}`;
  }

  const title = new Intl.DateTimeFormat("en-GB", {
    ...zoneOpt,
    weekday: "short",
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).format(due);

  return { label, title, overdue: ms < nowMs };
}
