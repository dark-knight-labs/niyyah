/**
 * One-line quick capture: a pure, deterministic reader for "Ship DNS probe @burak #ops tmr !2 ~30m".
 *
 * Sigil tokens are read anywhere in the line: `@stream` (`@week` = This week), `#tag`, `!1`..`!3` / `!low` `!med` `!high` / `!focus`,
 * `HH:MM-HH:MM` or `HH:MM`, `~15m` / `~1h` / `~1h30m` (the item's estimate), and an ISO date `YYYY-MM-DD`. Plain words that name a day or a horizon
 * (`today`, `tmr`, `tomorrow`, `mon`..`sun`, `this week`, `next`, `someday`) are read only at the end of the line, after the last ordinary
 * word, so "Plan next sprint" keeps its "next" while "Plan sprint next" goes to Next. Everything read leaves the title. Nothing is
 * required: plain text is a task for today (or the page's day). `this week` / `@week` with no stream is a weekly item (`target_week`); with a
 * stream it goes to that stream's Now. An `@name` that matches no stream (or more than one) stays in the title
 * and is reported, never silently filed under the wrong stream.
 */

export type Horizon = "now" | "next" | "backlog";

export interface CaptureStream { id: string; label: string }

export type PillKind = "when" | "stream" | "tag" | "weight" | "time" | "estimate" | "warn";
export interface Pill { kind: PillKind; label: string }

export interface ParsedCapture {
  title: string;
  /** ISO day typed (today, tmr, a weekday, a date); null = none typed. */
  day: string | null;
  /** Horizon typed (`this week` / `@week` = now, `next`, `someday` = backlog); null = none. */
  lane: Horizon | null;
  /** The stream id an `@name` resolved to. */
  stream: string | null;
  tags: string[];
  /** 1-3 from `!1`..`!3` / `!low` `!med` `!high`; `!focus` is 3. */
  weight: number | null;
  /** `!focus`: also make it today's focus item. */
  focus: boolean;
  /** Minutes from midnight; both null = all day. */
  start: number | null;
  end: number | null;
  /** `~30m`: the time it should take, in minutes. */
  estimate: number | null;
  /** The time a typed horizon left out, kept so a manual day (When: Today) can put it back. */
  droppedTime: { start: number; end: number } | null;
  warnings: string[];
}

const NO_DAY = "A horizon has no day: the date was left out";
const NO_TIME = "A horizon has no time: the time was left out";

const WEEKDAYS: [RegExp, number][] = [
  [/^sun(day)?$/, 0], [/^mon(day)?$/, 1], [/^tue(s(day)?)?$/, 2], [/^wed(nesday)?$/, 3], [/^thu(r(s(day)?)?)?$/, 4], [/^fri(day)?$/, 5], [/^sat(urday)?$/, 6],
];
const ISO = /^(\d{4})-(\d{2})-(\d{2})$/;
const RANGE = /^(\d{1,2}):(\d{2})\s*[-–]\s*(\d{1,2}):(\d{2})$/;
const SINGLE = /^(\d{1,2}):(\d{2})$/;
const ESTIMATE = /^~(?:(\d{1,2})h)?(?:(\d{1,3})m)?$/i;
const TAG = /^#([A-Za-z][\w-]*)$/;
const STREAM = /^@([A-Za-z][\w-]*)$/;
const WEIGHTS: Record<string, number> = { "1": 1, low: 1, "2": 2, med: 2, medium: 2, "3": 3, high: 3 };

export function addDays(iso: string, n: number): string {
  return new Date(Date.parse(`${iso}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
}

function weekdayOf(iso: string): number {
  return new Date(`${iso}T00:00:00Z`).getUTCDay();
}

/** A plain day word as an ISO date (today, tmr, tomorrow, a weekday = its next occurrence, today included); null when it is none. */
export function dayWord(word: string, today: string): string | null {
  const w = word.toLowerCase();
  if (w === "today" || w === "tod") return today;
  if (w === "tmr" || w === "tmrw" || w === "tomorrow") return addDays(today, 1);
  const wd = WEEKDAYS.find(([re]) => re.test(w));
  if (wd) return addDays(today, (wd[1] - weekdayOf(today) + 7) % 7);
  return null;
}

function validIso(m: RegExpMatchArray): string | null {
  const iso = `${m[1]}-${m[2]}-${m[3]}`;
  const d = new Date(`${iso}T00:00:00Z`);
  return Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== iso ? null : iso;
}

const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");

/** Match `@name` against the streams: exact id, label or slug first, then a unique prefix; case does not matter. */
export function matchStream(name: string, streams: readonly CaptureStream[]): { id: string | null; candidates: string[] } {
  const n = name.toLowerCase();
  const keys = (s: CaptureStream) => [s.id.toLowerCase(), s.label.toLowerCase(), slug(s.label), slug(s.label).replace(/-/g, "")];
  const exact = streams.filter((s) => keys(s).includes(n));
  if (exact.length === 1) return { id: exact[0].id, candidates: [] };
  const pre = streams.filter((s) => keys(s).some((k) => k.startsWith(n)));
  if (pre.length === 1) return { id: pre[0].id, candidates: [] };
  return { id: null, candidates: (exact.length ? exact : pre).map((s) => s.id) };
}

/** Read a capture line. `today` is the user's ISO today; `streams` the live streams `@name` may name. */
export function parseCapture(text: string, ctx: { today: string; streams: readonly CaptureStream[] }): ParsedCapture {
  const out: ParsedCapture = { title: "", day: null, lane: null, stream: null, tags: [], weight: null, focus: false, start: null, end: null, estimate: null, droppedTime: null, warnings: [] };
  const tokens = text.trim().split(/\s+/).filter(Boolean);
  const used = new Array<boolean>(tokens.length).fill(false);
  let single: number | null = null;
  let streamTyped = false;

  // Sigil tokens, anywhere.
  tokens.forEach((tok, i) => {
    let m: RegExpMatchArray | null;
    const low = tok.toLowerCase();
    if (low === "@week") { out.lane = out.lane ?? "now"; used[i] = true; return; }
    if ((m = tok.match(STREAM))) {
      if (streamTyped) return;                       // only the first @name counts; later ones stay text
      streamTyped = true;
      const hit = matchStream(m[1], ctx.streams);
      if (hit.id) { out.stream = hit.id; used[i] = true; }
      else out.warnings.push(hit.candidates.length > 1 ? `@${m[1]} matches ${hit.candidates.join(", ")}: type more` : `No stream @${m[1]}: kept in the title`);
      return;
    }
    if ((m = tok.match(TAG))) { const t = m[1].toLowerCase(); if (!out.tags.includes(t)) out.tags.push(t); used[i] = true; return; }
    if (low.startsWith("!") && low.length > 1) {
      const key = low.slice(1);
      if (key === "focus") { out.focus = true; out.weight = 3; used[i] = true; return; }
      if (key in WEIGHTS) { out.weight = out.focus ? 3 : WEIGHTS[key]; used[i] = true; return; }
      return;
    }
    if ((m = tok.match(ESTIMATE)) && (m[1] || m[2])) {
      const min = (Number(m[1] ?? 0) * 60) + Number(m[2] ?? 0);
      if (min > 0 && min <= 24 * 60) { out.estimate = min; used[i] = true; }
      return;
    }
    if ((m = tok.match(RANGE))) {
      used[i] = true;
      const s = +m[1] * 60 + +m[2], e = +m[3] * 60 + +m[4];
      if (+m[2] < 60 && +m[4] < 60 && s < 1440 && e > s && e <= 1440) { out.start = s; out.end = e; }
      else out.warnings.push(`${tok} is not a time range: added all day`);
      return;
    }
    if ((m = tok.match(SINGLE))) {
      used[i] = true;
      if (+m[2] < 60 && +m[1] * 60 + +m[2] < 1440) single = +m[1] * 60 + +m[2];
      else out.warnings.push(`${tok} is not a time: added all day`);
      return;
    }
    if ((m = tok.match(ISO))) {
      const iso = validIso(m);
      if (iso && !out.day) { out.day = iso; used[i] = true; }
      else if (!iso) out.warnings.push(`${tok} is not a date`);
    }
  });

  // Plain day / horizon words, only in the trailing run (after the last ordinary word).
  for (let i = tokens.length - 1; i >= 0; i--) {
    if (used[i]) continue;
    const w = tokens[i].toLowerCase();
    if (w === "week" && i > 0 && !used[i - 1] && tokens[i - 1].toLowerCase() === "this") {
      out.lane = out.lane ?? "now"; used[i] = used[i - 1] = true; i--; continue;
    }
    if (w === "next") { out.lane = out.lane ?? "next"; used[i] = true; continue; }
    if (w === "someday") { out.lane = out.lane ?? "backlog"; used[i] = true; continue; }
    const day = dayWord(w, ctx.today);
    if (day) { if (!out.day) out.day = day; used[i] = true; continue; }
    break;
  }

  if (single !== null) { out.start = single; out.end = Math.min(1440, single + (out.estimate ?? 30)); }
  if (out.lane && out.day) { out.warnings.push(NO_DAY); out.day = null; }
  if (out.lane && out.start !== null && out.end !== null) { out.warnings.push(NO_TIME); out.droppedTime = { start: out.start, end: out.end }; out.start = out.end = null; }
  out.title = tokens.filter((_, i) => !used[i]).join(" ");
  return out;
}

/** Choices made with the controls next to the line. They win over typed tokens and stay until the line is saved or cleared. */
export interface ManualOverrides {
  /** A day (ISO) or a horizon. */
  when?: { day: string } | { lane: Horizon };
  /** A stream id, or null for none. */
  stream?: string | null;
  /** 0-3. */
  weight?: number;
}

export interface ResolvedCapture {
  title: string;
  day: string | null;
  lane: Horizon | null;
  stream: string | null;
  tags: string[];
  weight: number;
  focus: boolean;
  start: number | null;
  end: number | null;
  estimate: number | null;
  /** This week with no stream: a weekly item (`target_week`), no day and no lane. */
  week: boolean;
  /** Why it cannot be saved yet; null = ready. */
  error: string | null;
  warnings: string[];
}

export const HORIZON_LABEL: Record<Horizon, string> = { now: "This week", next: "Next", backlog: "Someday" };

/** The parsed line with the manual choices on top; `defaultDay` is where a line with no day or horizon goes (today, or the page's day). */
export function resolveCapture(p: ParsedCapture, manual: ManualOverrides, defaultDay: string): ResolvedCapture {
  const picked = manual.when ? ("lane" in manual.when ? manual.when.lane : null) : p.lane;
  const stream = manual.stream !== undefined ? manual.stream : p.stream;
  // This week needs no stream: without one it is a weekly item (its own bucket), with one it goes to that stream's Now.
  const week = picked === "now" && !stream;
  const lane = week ? null : picked;
  const day = picked ? null : manual.when && "day" in manual.when ? manual.when.day : p.day ?? defaultDay;
  const weight = manual.weight ?? p.weight ?? 0;
  // A manual day beat a typed horizon: the time the horizon left out comes back and its warnings go.
  const unhorizoned = !picked && p.lane !== null;
  const time = unhorizoned ? p.droppedTime : p.start !== null && p.end !== null ? { start: p.start, end: p.end } : null;
  let warnings = unhorizoned ? p.warnings.filter((w) => w !== NO_DAY && w !== NO_TIME) : p.warnings;
  if (picked && !p.lane && time) warnings = [...warnings, NO_TIME];   // a manual horizon leaves a typed time out, and says so
  const timed = !picked && time !== null;
  // !focus pins the item as the day's focus: not when the weight was picked lower by hand, nor for an undated horizon (no day to pin).
  const focus = p.focus && (manual.weight === undefined || manual.weight === 3) && !picked;
  let error: string | null = null;
  if (!p.title.trim()) error = "Type what to do";
  else if (lane && !stream) error = `${HORIZON_LABEL[lane]} needs a stream: type @stream or pick one`;
  return {
    title: p.title.trim(), day, lane, stream, tags: p.tags, weight, focus, start: timed ? time.start : null, end: timed ? time.end : null,
    estimate: p.estimate, week, error, warnings,
  };
}

/** How long, short: 45m, 1h, 1h30m. */
export function formatEstimate(min: number): string {
  const h = Math.floor(min / 60), m = min % 60;
  return h ? `${h}h${m ? `${m}m` : ""}` : `${m}m`;
}

const ESTIMATE_NOTE = /(?:^|\n)~(\d+h)?(\d+m)? estimate(?=\n|$)/;

/** The estimate line older captures kept in an item's notes ("~30m estimate"); new ones write `est_minutes`. Still read as a fallback. */
export function estimateNote(min: number): string {
  return `~${formatEstimate(min)} estimate`;
}

/** The estimate an item's notes carry, in minutes; null for none. */
export function readEstimate(description: string | null | undefined): number | null {
  const m = (description ?? "").match(ESTIMATE_NOTE);
  if (!m || (!m[1] && !m[2])) return null;
  return (m[1] ? parseInt(m[1], 10) * 60 : 0) + (m[2] ? parseInt(m[2], 10) : 0);
}

export function hhmm(min: number): string {
  return `${String(Math.floor(min / 60)).padStart(2, "0")}:${String(min % 60).padStart(2, "0")}`;
}

/** A short day label relative to today: Today, Tomorrow, Yesterday, or "Fri 12 Dec". */
export function dayLabel(iso: string, today: string): string {
  if (iso === today) return "Today";
  if (iso === addDays(today, 1)) return "Tomorrow";
  if (iso === addDays(today, -1)) return "Yesterday";
  return new Intl.DateTimeFormat("en-GB", { timeZone: "UTC", weekday: "short", day: "numeric", month: "short" }).format(new Date(`${iso}T00:00:00Z`));
}

/** The pills the live preview shows, in reading order. */
export function pills(r: ResolvedCapture, ctx: { today: string; streams: readonly CaptureStream[] }): Pill[] {
  const out: Pill[] = [];
  out.push({ kind: "when", label: r.week ? HORIZON_LABEL.now : r.lane ? HORIZON_LABEL[r.lane] : r.day ? dayLabel(r.day, ctx.today) : "Today" });
  if (r.stream) out.push({ kind: "stream", label: `@${ctx.streams.find((s) => s.id === r.stream)?.label ?? r.stream}` });
  for (const t of r.tags) out.push({ kind: "tag", label: `#${t}` });
  if (r.focus) out.push({ kind: "weight", label: "Focus" });
  else if (r.weight) out.push({ kind: "weight", label: `!${r.weight}` });
  if (r.start !== null && r.end !== null) out.push({ kind: "time", label: `${hhmm(r.start)}–${hhmm(r.end)}` });
  if (r.estimate) out.push({ kind: "estimate", label: `~${formatEstimate(r.estimate)}` });
  for (const w of r.warnings) out.push({ kind: "warn", label: w });
  return out;
}

/** The POST /vault/items body for a ready capture; `week` is this week's label ("2026-W50"), used by a weekly item. */
export function toItemCreate(r: ResolvedCapture, week = ""): {
  text: string; day?: string; lane?: Horizon; target_week?: string; stream?: string; products?: string[]; weight?: number; start_min?: number; end_min?: number;
  est_minutes?: number;
} {
  return {
    text: r.title,
    ...(r.week ? { target_week: week } : r.lane ? { lane: r.lane } : { day: r.day! }),
    ...(r.stream ? { stream: r.stream } : {}),
    ...(r.tags.length ? { products: r.tags } : {}),
    ...(r.weight ? { weight: r.weight } : {}),
    ...(r.start !== null && r.end !== null ? { start_min: r.start, end_min: r.end } : {}),
    ...(r.estimate ? { est_minutes: r.estimate } : {}),
  };
}
