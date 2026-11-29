import { ItemCreate, ItemPatch, ProductData, WeeklyLogData, WeeklyLogEntry, WeeklyLogStream } from "@/lib/vault-types";
import { addDays } from "@/lib/week";

/** One day of the log with its entries grouped under the stream they belong to, in the order the week's streams are listed. */
export interface DayGroup { day: string; groups: { stream: WeeklyLogStream; entries: WeeklyLogEntry[] }[]; count: number; }

/** Group each day's entries by stream. A stream the totals do not list (cannot happen with the API's own answer) is kept under its slug. */
export function groupByDay(log: WeeklyLogData): DayGroup[] {
  const order = new Map(log.streams.map((s, i) => [s.stream, i] as const));
  return log.days.map(({ day, entries }) => {
    const by = new Map<string | null, WeeklyLogEntry[]>();
    for (const e of entries) by.set(e.stream, [...(by.get(e.stream) ?? []), e]);
    const groups = [...by.entries()]
      .sort(([a], [b]) => (order.get(a) ?? 1e9) - (order.get(b) ?? 1e9))
      .map(([slug, list]) => ({ stream: log.streams.find((s) => s.stream === slug) ?? { stream: slug, name: slug ?? "Unfiled", color: "slate", done: 0, total: 0 }, entries: list }));
    return { day, groups, count: entries.length };
  });
}

/** "3 of 5 done" for one stream's week. */
export const doneText = (s: Pick<WeeklyLogStream, "done" | "total">) => `${s.done} of ${s.total} done`;

// --- Editing -------------------------------------------------------------------------------------------------------

/** What the form of one entry holds. `stream` "" = Unfiled; `products` are slugs of that stream's products; `minutes` and `deadline` are the inputs' own text. */
export interface Draft { text: string; stream: string; products: string[]; link: string; deadline: string; minutes: string; day: string; }

/** The server refuses a task day more than 7 days back or 366 days ahead; the log hides what it would refuse instead of offering it. */
export const TASK_DAYS_BACK = 7;
export const TASK_DAYS_AHEAD = 366;
export function dayAllowed(day: string, today: string): boolean {
  return day >= addDays(today, -TASK_DAYS_BACK) && day <= addDays(today, TASK_DAYS_AHEAD);
}

export const emptyDraft = (day: string): Draft => ({ text: "", stream: "", products: [], link: "", deadline: "", minutes: "", day });

export function draftOf(entry: WeeklyLogEntry, day: string): Draft {
  return {
    text: entry.text, stream: entry.stream ?? "", products: [...(entry.products ?? [])], link: entry.link ?? "", deadline: toLocalInput(entry.deadline_at ?? null),
    minutes: entry.tracked_seconds ? String(Math.round(entry.tracked_seconds / 60)) : "", day,
  };
}

/** An ISO instant as the text of a datetime-local input (the browser's own zone), "" for none. */
export function toLocalInput(iso: string | null): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function fromLocalInput(text: string): string | null {
  if (!text) return null;
  const d = new Date(text);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

/** A draft that can be saved: text, an http(s) link when one is given, minutes a whole number. Returns the problem, or null. */
export function draftProblem(d: Draft): string | null {
  if (!d.text.trim()) return "Write what it is.";
  if (d.text.trim().length > 300) return "The text is limited to 300 characters.";
  if (d.link.trim() && !/^https?:\/\/\S+$/i.test(d.link.trim())) return "The link must start with http:// or https://.";
  if (d.minutes.trim() && !/^\d{1,5}$/.test(d.minutes.trim())) return "Time is a whole number of minutes.";
  if (d.deadline && fromLocalInput(d.deadline) === null) return "That deadline is not a date and time.";
  return null;
}

export function createBody(d: Draft): ItemCreate {
  const body: ItemCreate = { day: d.day, text: d.text.trim(), in_log: true };
  if (d.stream) body.stream = d.stream;
  if (d.stream && d.products.length) body.products = d.products;
  if (d.link.trim()) body.link = d.link.trim();
  const deadline = fromLocalInput(d.deadline);
  if (deadline) body.deadline_at = deadline;
  if (d.minutes.trim()) body.tracked_seconds = Number(d.minutes) * 60;
  return body;
}

/** The PATCH for an edit: only what changed. A finished entry moves with `done_on` (the day the log files it under), an open one with `day`. */
export function editBody(entry: WeeklyLogEntry, from: Draft, to: Draft): ItemPatch {
  const patch: ItemPatch = {};
  if (to.text.trim() !== from.text.trim()) patch.text = to.text.trim();
  if (to.stream !== from.stream) patch.stream = to.stream || null;
  if (to.products.join("\n") !== from.products.join("\n")) patch.products = to.products;
  if (to.link.trim() !== from.link.trim()) patch.link = to.link.trim() || null;
  if (to.deadline !== from.deadline) patch.deadline_at = fromLocalInput(to.deadline);
  if (to.minutes.trim() !== from.minutes.trim()) patch.tracked_seconds = to.minutes.trim() ? Number(to.minutes) * 60 : 0;
  if (to.day !== from.day) { if (entry.done) patch.done_on = to.day; else patch.day = to.day; }
  return patch;
}

/** The PATCH for the check box. Finishing keeps the entry on the day it is shown on (`done_on`), instead of jumping to today;
 *  reopening keeps it there too when the server's task-day window allows. */
export function tickBody(entry: WeeklyLogEntry, day: string, today: string): ItemPatch {
  if (!entry.done) return { status: "done", done_on: day };
  return dayAllowed(day, today) ? { status: "open", day } : { status: "open" };
}

export const isEmptyPatch = (p: object) => Object.keys(p).length === 0;

/** The log with one entry changed, moved or removed, for the optimistic view. Totals are recounted; the server's answer replaces all of it. */
export function applyPatch(log: WeeklyLogData, id: number, patch: ItemPatch): WeeklyLogData {
  let found: WeeklyLogEntry | null = null;
  let from = "";
  for (const d of log.days) for (const e of d.entries) if (e.id === id) { found = e; from = d.day; }
  if (!found) return log;
  const next: WeeklyLogEntry = { ...found };
  if (patch.text !== undefined) next.text = patch.text;
  if (patch.stream !== undefined) next.stream = patch.stream;
  if (patch.products !== undefined) next.products = patch.products;
  if (patch.link !== undefined) next.link = patch.link;
  if (patch.deadline_at !== undefined) next.deadline_at = patch.deadline_at;
  if (patch.tracked_seconds !== undefined) next.tracked_seconds = patch.tracked_seconds;
  if (patch.status !== undefined) { next.done = patch.status === "done"; next.on = next.done ? "done" : "captured"; }
  const to = patch.done_on ?? patch.day ?? from;
  const days = log.days.map((d) => {
    const rest = d.entries.filter((e) => e.id !== id);
    if (d.day === to) return { ...d, entries: d.day === from ? d.entries.map((e) => (e.id === id ? next : e)) : [...rest, next] };
    return d.day === from ? { ...d, entries: rest } : d;
  });
  return recount({ ...log, days });
}

export function applyAdd(log: WeeklyLogData, day: string, entry: WeeklyLogEntry): WeeklyLogData {
  return recount({ ...log, days: log.days.map((d) => (d.day === day ? { ...d, entries: [...d.entries, entry] } : d)) });
}

export function applyRemove(log: WeeklyLogData, id: number): WeeklyLogData {
  return recount({ ...log, days: log.days.map((d) => ({ ...d, entries: d.entries.filter((e) => e.id !== id) })) });
}

/** Per-stream done/total from the days, in the order the log already lists streams (a new stream before Unfiled); an emptied stream drops out. */
export function recount(log: WeeklyLogData, names: Record<string, string> = {}): WeeklyLogData {
  const counts = new Map<string | null, { done: number; total: number }>();
  for (const d of log.days) for (const e of d.entries) {
    const c = counts.get(e.stream) ?? { done: 0, total: 0 };
    counts.set(e.stream, { done: c.done + (e.done ? 1 : 0), total: c.total + 1 });
  }
  const known = new Map(log.streams.map((s) => [s.stream, s] as const));
  const kept = log.streams.filter((s) => counts.has(s.stream)).map((s) => ({ ...s, ...counts.get(s.stream)! }));
  const added = [...counts.keys()].filter((k) => !known.has(k)).map((k) => ({ stream: k, name: k ? (names[k] ?? k) : "Unfiled", color: "slate", ...counts.get(k)! }));
  const all = [...kept, ...added];
  return { ...log, streams: [...all.filter((s) => s.stream !== null), ...all.filter((s) => s.stream === null)] };
}

/** "12m" or "1h 05m" for banked time, "" for none. */
export function trackedText(seconds: number): string {
  const m = Math.round(seconds / 60);
  if (m <= 0) return "";
  return m < 60 ? `${m}m` : `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, "0")}m`;
}

// --- #product tags -------------------------------------------------------------------------------------------------
// The server decides (api/app/services/log_tags.py); this is the same rule, run while typing and for the optimistic view.

/** What the form needs to know of a product: the stream it belongs to, its slug and its name. */
export type ProductOption = Pick<ProductData, "block" | "slug" | "name">;

const MONTHS = "jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec";
/** `#dns`, `#home-lab`: a word after a space or at the start; month names are checkpoints, not tags (as the server's HASHTAG). */
const HASHTAG = new RegExp(`(?:^|(?<=\\s))#(?!(?:${MONTHS})\\b)([A-Za-z][\\p{L}\\p{N}_-]*)`, "gu");
export const MAX_TEXT = 300;

/** The product slug a tag stands for: 'Home Lab' -> 'home-lab' (the server's tag_slug). */
export const tagSlug = (tag: string) => tag.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 32).replace(/^-+|-+$/g, "");

/** The products of one stream, for its multi-select. */
export const productsOf = (stream: string, products: ProductOption[]) => products.filter((p) => p.block === stream);

/** The products the stream has, from `slugs` (the menu-bar app's pickStream rule); none under no stream. */
export function keepProducts(slugs: string[], stream: string, products: ProductOption[]): string[] {
  const mine = new Set(productsOf(stream, products).map((p) => p.slug));
  return stream ? slugs.filter((s) => mine.has(tagSlug(s))) : [];
}

/** Change the stream of a draft: it keeps only the products the new stream has. */
export const pickStream = (d: Draft, stream: string, products: ProductOption[]): Draft => ({ ...d, stream, products: keepProducts(d.products, stream, products) });

/** Resolve the #tags of a draft's text against the user's products (live streams only, `live`). A tag that names a product of the draft's
 *  stream moves out of the text into `products`; with no stream, a tag whose slug belongs to exactly one live stream also sets the stream;
 *  anything else (unknown, another stream's, ambiguous, a text of only tags) stays in the text. */
export function applyTags(d: Draft, products: ProductOption[], live: Set<string>): Draft {
  const tokens = [...d.text.matchAll(HASHTAG)].map((m) => ({ at: m.index!, len: m[0].length, slug: tagSlug(m[1]) }));
  if (!tokens.length) return d;
  let stream = d.stream;
  if (!stream) {
    for (const t of tokens) {
      const homes = new Set(products.filter((p) => p.slug === t.slug && live.has(p.block)).map((p) => p.block));
      if (homes.size === 1) { stream = [...homes][0]; break; }
    }
  }
  if (!stream) return d;
  const mine = new Set(productsOf(stream, products).map((p) => p.slug));
  const found: string[] = [];
  let text = d.text;
  for (const t of [...tokens].reverse()) {
    if (!mine.has(t.slug)) continue;
    if (!found.includes(t.slug)) found.unshift(t.slug);
    text = text.slice(0, t.at) + text.slice(t.at + t.len);
  }
  text = text.split(/\s+/).filter(Boolean).join(" ");
  if (!text || text.length > MAX_TEXT) return d;
  const kept = stream === d.stream ? d.products : keepProducts(d.products, stream, products);
  return { ...d, text, stream, products: [...kept, ...found.filter((s) => !kept.some((k) => tagSlug(k) === s))] };
}

/** One short line for each #tag left in the text that is not one of the draft's products, saying why (for the hint under the field). */
export function tagHints(text: string, stream: string, products: ProductOption[], names: Record<string, string> = {}): string[] {
  const out: string[] = [];
  for (const m of text.matchAll(HASHTAG)) {
    const slug = tagSlug(m[1]);
    const owners = [...new Set(products.filter((p) => p.slug === slug).map((p) => p.block))];
    const tag = `#${m[1]}`;
    let hint: string;
    if (owners.length === 0) hint = `${tag} is not a product, so it stays in the text.`;
    else if (stream) hint = `${tag} is a product of ${owners.map((o) => names[o] ?? o).join(" and ")}, not of ${names[stream] ?? stream}.`;
    else if (owners.length > 1) hint = `${tag} is a product of ${owners.length} streams: pick the stream.`;
    else hint = `${tag} is a product of ${names[owners[0]] ?? owners[0]}: it cannot be used here.`;
    if (!out.includes(hint)) out.push(hint);
  }
  return out;
}

// --- Several entries at once ---------------------------------------------------------------------------------------

export const MAX_BULK_LINES = 50;

/** One entry per non-empty line, with a list marker ("-", "*", "•", "1." or "1)") trimmed. */
export function splitLines(text: string): string[] {
  return text.split(/\r?\n/).map((l) => l.replace(/^\s*(?:[-*•]|\d{1,3}[.)])\s+/, "").trim()).filter(Boolean);
}

/** The problem with a pasted list, or null: more than 50 lines is refused whole (nothing is sent). */
export function bulkProblem(lines: string[]): string | null {
  if (lines.length === 0) return "Write one entry per line.";
  if (lines.length > MAX_BULK_LINES) return `At most ${MAX_BULK_LINES} lines at a time: this has ${lines.length}. Split it and add the rest after.`;
  return null;
}

export interface BulkResult { added: string[]; failed: { line: string; error: string }[]; }

/** Send the lines one by one, in order (one create each, so a line the server refuses does not stop the others), and say which were
 *  added and which failed with why. A line over 300 characters fails without being sent. `onEach` runs after every line, for progress. */
export async function runBulk(lines: string[], send: (line: string) => Promise<unknown>, onEach?: (line: string, error: string | null) => void): Promise<BulkResult> {
  const result: BulkResult = { added: [], failed: [] };
  for (const line of lines) {
    let error: string | null = null;
    if (line.length > MAX_TEXT) error = `The text is limited to ${MAX_TEXT} characters (this has ${line.length}).`;
    else {
      try { await send(line); } catch (err) { error = err instanceof Error && err.message ? err.message : "That entry could not be saved."; }
    }
    if (error) result.failed.push({ line, error }); else result.added.push(line);
    onEach?.(line, error);
  }
  return result;
}

/** What stays in the box after a bulk add: the lines that failed, one per line (so the user can fix and send them again). */
export const remainingText = (r: BulkResult) => r.failed.map((f) => f.line).join("\n");
