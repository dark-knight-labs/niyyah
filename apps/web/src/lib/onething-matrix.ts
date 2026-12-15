/**
 * The ONE Thing Matrix (B-166 part C): pure helpers behind the default Plan view, so the page and the tests share them.
 * One row per stream (no products) or per product of the stream (plus Unassigned when stream-level work exists), read left to right:
 * Someday (quarter goals, this quarter and the next four) -> Next (month milestones) -> Now (work on this, the small domino first).
 */
import { ProductFilter, boardColumns, dominoFirst, goalProduct, matchesProduct, ordered, productOf, somedayNotes } from "@/lib/onething";
import { demotedGoalId, laterGoal, quarterSlot, splitStage } from "@/lib/plan-assembly";
import { type LabelFilter, columnOf, nestedCount } from "@/lib/plan-v2";
import { nextQuarter } from "@/lib/plan-v3";
import type { ChecklistItemData, NotebookEntryData, PipelineItemData, ProductData } from "@/lib/vault-types";

const MONTHS = ["JAN", "FEB", "MAR", "APR", "MAY", "JUN", "JUL", "AUG", "SEP", "OCT", "NOV", "DEC"];

/** "2026-Q4" -> "26'Q4" (the sketch's year-first tag). */
export const quarterTag = (q: string): string => `${q.slice(2, 4)}'${q.slice(5)}`;

/** "2026-12" -> "DEC". */
export const monthTag = (m: string): string => MONTHS[Number(m.slice(5, 7)) - 1] ?? m;

/** Concise quarter picker window: current quarter plus at most `ahead` (default 3) next quarters. */
export function quarterWindow(current: string, ahead = 3): string[] {
  const out = [current];
  for (let k = 0; k < ahead; k++) out.push(nextQuarter(out[out.length - 1]));
  return out;
}

/** The quarters of the Someday stack: the current one and the next three, plus any later quarter the API lists, in order. */
export function matrixQuarters(current: string, listed: string[] = [], ahead = 3): string[] {
  return [...new Set([...quarterWindow(current, ahead), ...listed.filter((q) => q >= current)])].sort();
}

/**
 * "DEC - Ship it" / "jan: plan" -> the month label ("YYYY-MM", the next time that month comes round from today, this month included)
 * and the text. No prefix: no month and the text as typed (trimmed).
 */
export function parseMonthPrefix(raw: string, today: string): { month: string | null; text: string } {
  const t = raw.trim();
  const m = /^([A-Za-z]{3})\s*[-:–—]\s*(.+)$/.exec(t);
  const k = m ? MONTHS.indexOf(m[1].toUpperCase()) : -1;
  if (!m || k < 0) return { month: null, text: t };
  const year = Number(today.slice(0, 4));
  const thisMonth = Number(today.slice(5, 7)) - 1;
  return { month: `${k >= thisMonth ? year : year + 1}-${String(k + 1).padStart(2, "0")}`, text: m[2].trim() };
}

/** The month an item is milestoned for: its month label, or its day label's month; null when it has neither. */
export const itemMonth = (i: Pick<PipelineItemData, "label_month" | "label_date">): string | null => i.label_month ?? i.label_date?.slice(0, 7) ?? null;

export interface MonthGroup { month: string | null; tag: string; items: PipelineItemData[] }

/** Next items by month milestone ("DEC - a b c"), months in order, then the ones with no month (Backlog). Lane order is kept inside. */
export function groupByMonth(items: PipelineItemData[]): MonthGroup[] {
  const byMonth = new Map<string, PipelineItemData[]>();
  const loose: PipelineItemData[] = [];
  for (const i of items) {
    const m = itemMonth(i);
    if (m) byMonth.set(m, [...(byMonth.get(m) ?? []), i]);
    else loose.push(i);
  }
  const groups: MonthGroup[] = [...byMonth.keys()].sort().map((m) => ({ month: m, tag: monthTag(m), items: byMonth.get(m)! }));
  if (loose.length) groups.push({ month: null, tag: "Backlog", items: loose });
  return groups;
}

/** One horizontal row of the matrix: a whole stream (slug null), one of its products, or its Unassigned work ("none"). */
export interface MatrixRow {
  slug: string | null;
  name: string | null;
  /** Goal lines per quarter, for this row's product (or the stream-level ones). */
  goals: Record<string, ChecklistItemData[]>;
  next: PipelineItemData[];
  now: PipelineItemData[];
  /** Loose Someday tasks: not a queued quarter goal (see `queued`), not nested under an active goal (its drawer holds them). */
  someday: PipelineItemData[];
  /** B-178: the row's queued quarter goals (Someday tasks naming a quarter of the stack), in lane order. */
  queued: PipelineItemData[];
  /** Stream-level notebook entries live on the row that holds stream-level work. */
  blockers: NotebookEntryData[];
  notes: NotebookEntryData[];
}

export interface MatrixInput {
  products: ProductData[];
  items: PipelineItemData[];
  entries: NotebookEntryData[];
  quarters: string[];
  /** The goal lines of one quarter (all products). */
  linesOf: (quarter: string) => ChecklistItemData[];
  week: string;
  today: string;
  label?: LabelFilter;
  /** Show the Unassigned row of a stream with products even when it is empty (to add stream-level work). */
  keepUnassigned?: boolean;
}

/** The rows of one stream: a single row with no products; else one per product in order, then Unassigned when it holds anything. */
export function matrixRows(f: MatrixInput): MatrixRow[] {
  const { products, items, entries, quarters, linesOf, week, today, label = "all" } = f;
  const { blockers, notes } = somedayNotes(entries);
  const row = (slug: string | null, name: string | null, filter: ProductFilter, stream: boolean): MatrixRow => {
    const cols = boardColumns(items, { products, product: filter, goal: null, label, today });
    const goals: Record<string, ChecklistItemData[]> = {};
    for (const q of quarters) goals[q] = linesOf(q).filter((l) => matchesProduct(goalProduct(l, products), filter));
    // Items filtered by label must not hide a queued goal: those come from the unfiltered Someday of the row.
    const all = boardColumns(items, { products, product: filter, goal: null, label: "all", today }).someday;
    const queued = all.filter((i) => { const g = laterGoal(i); return !!g && quarters.includes(g.quarter); });
    const homes = new Set([
      ...quarters.flatMap((q) => quarterSlot(goals[q], queued, q).active?.id ?? []),
      ...queued.flatMap((i) => laterGoal(i)?.id ?? []),
      ...all.flatMap((i) => (!queued.includes(i) ? demotedGoalId(i) ?? [] : [])),
    ]);
    const someday = cols.someday.filter((i) => !queued.includes(i) && !(i.goal_ref && homes.has(i.goal_ref)));
    return { slug, name, goals, next: cols.next, now: dominoFirst(cols.now, week), someday, queued, blockers: stream ? blockers : [], notes: stream ? notes : [] };
  };
  if (!products.length) return [row(null, null, "all", true)];
  const rows = ordered(products).map((p) => row(p.slug, p.name, p.slug, false));
  const loose = row("none", "Unassigned", "none", true);
  const has = loose.next.length + loose.now.length + loose.someday.length + loose.queued.length + loose.blockers.length + loose.notes.length
    + quarters.reduce((n, q) => n + loose.goals[q].length, 0);
  return has || f.keepUnassigned ? [...rows, loose] : rows;
}

/** Quick counts on a product header: open goals over the stacked quarters (queued ones included, done ones not), open Next, open Now. */
export function rowCounts(r: Pick<MatrixRow, "goals" | "next" | "now"> & { queued?: PipelineItemData[] }): { goals: number; next: number; now: number } {
  const lines = Object.values(r.goals).flat();
  const extra = (r.queued ?? []).filter((i) => !lines.some((l) => l.id === laterGoal(i)?.id)).length;
  return { goals: lines.filter((g) => !g.done).length + extra, next: r.next.length, now: r.now.length };
}

/** The done goals of a row over the stacked quarters, each with its quarter (hidden behind Done (N) until asked for). */
export function doneGoals(r: Pick<MatrixRow, "goals">, quarters: string[]): { quarter: string; goal: ChecklistItemData }[] {
  return quarters.flatMap((q) => (r.goals[q] ?? []).filter((g) => g.done).map((goal) => ({ quarter: q, goal })));
}

/**
 * The quarters a row shows: all of them (Show empty quarters), or by default only those holding an open goal (active or queued in
 * Later), so a row never lists empty "27'Q2 — add goal" lines nor quarters whose goals are all done; its one "+" adds to any quarter.
 */
export function shownQuarters(r: Pick<MatrixRow, "goals"> & { queued?: PipelineItemData[] }, quarters: string[], all: boolean): string[] {
  if (all) return quarters;
  const queuedQ = new Set((r.queued ?? []).map((i) => laterGoal(i)?.quarter));
  return quarters.filter((q) => (r.goals[q] ?? []).some((g) => !g.done) || queuedQ.has(q));
}

/** The product a new item of a row carries: the row's product, none for a stream or the Unassigned row. */
export const rowProducts = (r: Pick<MatrixRow, "slug">, products: ProductData[]): string[] =>
  r.slug && r.slug !== "none" && products.some((p) => p.slug === r.slug) ? [r.slug] : [];

/** The Someday input's "no quarter" choice: a backlog item instead of a quarter goal. */
export const LATER = "later";

/** What the Someday input can write to: each quarter of the stack (current first), then Later (backlog). */
export const somedayChoices = (quarters: string[]): string[] => [...quarters, LATER];

/** Move a product one place up or down in its block's order, returning the full id list for PUT /vault/products/reorder. */
export function reorderProductIds(products: readonly ProductData[], id: number, direction: "up" | "down"): number[] | null {
  const list = ordered([...products]).map((p) => p.id);
  const at = list.indexOf(id);
  const to = direction === "up" ? at - 1 : at + 1;
  if (at < 0 || to < 0 || to >= list.length) return null;
  [list[at], list[to]] = [list[to], list[at]];
  return list;
}

/** B-190: persisted density preference for the /plan Matrix ("compact" 1-line default vs "full" expanded classic table). */
export const MATRIX_DENSITY_KEY = "niy-plan-matrix-density-v1";
export type MatrixDensity = "compact" | "full";

/** Parse stored matrix density safely; any missing or unknown value falls back to "compact". */
export function parseMatrixDensity(raw: string | null | undefined): MatrixDensity {
  return raw === "full" ? "full" : "compact";
}

/** B-190: persisted layout variant for the compact /plan Matrix ("accordion" Variant A default vs "stream-groups" Variant D). */
export const MATRIX_VARIANT_KEY = "niy-plan-matrix-variant-v1";
export const MATRIX_VARIANTS = ["accordion", "stream-groups"] as const;
export type MatrixVariant = (typeof MATRIX_VARIANTS)[number];
export const DEFAULT_MATRIX_VARIANT: MatrixVariant = "accordion";

export const MATRIX_VARIANT_OPTIONS: readonly { id: MatrixVariant; label: string; hint: string }[] = [
  { id: "accordion", label: "Row accordion", hint: "6-column grid with stream rail and aligned inline drawer" },
  { id: "stream-groups", label: "Stream groups", hint: "Horizontal stream headers with tabbed quarter workspace" },
];

/** Parse a stored or raw matrix layout variant; supports short aliases ("a", "d") and falls back to "accordion". */
export function parseMatrixVariant(raw: string | null | undefined): MatrixVariant {
  const v = raw?.trim().toLowerCase();
  if (v === "stream-groups" || v === "d") return "stream-groups";
  if (v === "accordion" || v === "a") return "accordion";
  return DEFAULT_MATRIX_VARIANT;
}

/** Resolve effective matrix variant: explicit valid URL `?variant=a|d|accordion|stream-groups` overrides stored preference read-only. */
export function resolveMatrixVariant(stored: MatrixVariant, urlParam: string | null | undefined): MatrixVariant {
  const v = urlParam?.trim().toLowerCase();
  if (v === "stream-groups" || v === "d") return "stream-groups";
  if (v === "accordion" || v === "a") return "accordion";
  return stored;
}

/** Stable key identifying a single row within the Matrix (product slug, "none" for stream-level, or "stream" for productless). */
export const matrixRowKey = (streamId: string, slug: string | null): string => `${streamId}:${slug ?? "stream"}`;

export interface PrimaryRowGoal {
  quarter: string | null;
  goal: ChecklistItemData | null;
  /** True when the current quarter has no active goal and we fall back to the earliest future active goal. */
  isFallback: boolean;
}

/**
 * The single headline goal shown on a collapsed 1-line product row:
 * 1. The active goal of `current` quarter, if one exists.
 * 2. Otherwise the earliest non-empty future quarter's active goal (marked `isFallback: true`).
 * 3. Otherwise empty (`goal: null`).
 */
export function primaryRowGoal(row: Pick<MatrixRow, "goals" | "queued">, quarters: string[], current: string): PrimaryRowGoal {
  const cur = quarterSlot(row.goals[current] ?? [], row.queued, current).active;
  if (cur) return { quarter: current, goal: cur, isFallback: false };
  for (const q of quarters) {
    if (q === current) continue;
    const active = quarterSlot(row.goals[q] ?? [], row.queued, q).active;
    if (active) return { quarter: q, goal: active, isFallback: true };
  }
  return { quarter: null, goal: null, isFallback: false };
}

/** Every distinct goal id attached to a row (active, queued, done, or demoted into Someday). */
export function rowGoalIds(row: Pick<MatrixRow, "goals" | "queued" | "someday">, quarters: string[]): Set<string> {
  const ids = new Set<string>();
  for (const q of quarters) {
    for (const g of row.goals[q] ?? []) ids.add(g.id);
    for (const qg of quarterSlot(row.goals[q] ?? [], row.queued, q).queue) ids.add(qg.id);
  }
  for (const i of row.someday) {
    const id = demotedGoalId(i);
    if (id) ids.add(id);
  }
  return ids;
}

/** Total nested items across all goals belonging to a row (all lanes, open and done). */
export function rowTotalNested(
  row: Pick<MatrixRow, "goals" | "queued" | "someday">,
  quarters: string[],
  items: Pick<PipelineItemData, "goal_ref" | "lane" | "done">[],
): number {
  const ids = rowGoalIds(row, quarters);
  if (!ids.size) return 0;
  let total = 0;
  for (const i of items) if (i.goal_ref && ids.has(i.goal_ref)) total++;
  return total;
}

export interface RowDepthBreakdown {
  otherActiveGoals: number;
  queuedGoals: number;
  nested: number;
  blockers: number;
  notes: number;
  someday: number;
  doneGoals: number;
  queuedNext: number;
  queuedNow: number;
  total: number;
}

/**
 * Count every item tucked inside a collapsed row's workspace drawer without double-counting items already shown on the 1-line row
 * or counted in another bucket (nested items currently in Next/Now are already accounted for in active Next/Now or queuedNext/Now).
 */
export function rowHiddenDepth(
  row: MatrixRow,
  quarters: string[],
  current: string,
  items: PipelineItemData[],
): RowDepthBreakdown {
  const primary = primaryRowGoal(row, quarters, current);
  let otherActiveGoals = 0;
  let queuedGoals = 0;
  for (const q of quarters) {
    const slot = quarterSlot(row.goals[q] ?? [], row.queued, q);
    if (slot.active && slot.active.id !== primary.goal?.id) otherActiveGoals++;
    queuedGoals += slot.queue.length;
  }
  const ids = rowGoalIds(row, quarters);
  const inNextOrNow = new Set([...row.next.map((i) => i.line), ...row.now.map((i) => i.line)]);
  let nested = 0;
  if (ids.size) {
    for (const i of items) {
      if (i.goal_ref && ids.has(i.goal_ref) && !inNextOrNow.has(i.line)) nested++;
    }
  }
  const blockers = row.blockers.length;
  const notes = row.notes.length;
  const someday = row.someday.length;
  const done = doneGoals(row, quarters).length;
  const queuedNext = splitStage(row.next).pipeline.length;
  const queuedNow = splitStage(row.now).pipeline.length;
  const total = otherActiveGoals + queuedGoals + nested + blockers + notes + someday + done + queuedNext + queuedNow;
  return { otherActiveGoals, queuedGoals, nested, blockers, notes, someday, doneGoals: done, queuedNext, queuedNow, total };
}

export type QuarterRailTab =
  | {
      kind: "quarter";
      id: string;
      quarter: string;
      label: string;
      countText: string;
      isCurrent: boolean;
      hasActive: boolean;
      nestedDone: number;
      nestedTotal: number;
      queuedCount: number;
    }
  | {
      kind: "queued";
      id: "queued";
      label: "Queued";
      countText: string;
      count: number;
    }
  | {
      kind: "done";
      id: "done";
      label: "Done";
      countText: string;
      count: number;
    };

/**
 * Build the horizontal Quarter Timeline Rail tabs for a row's expanded workspace:
 * one tab per shown quarter (honoring `showEmptyQuarters`, always keeping `current` if no quarters have open goals),
 * plus a `Queued (N)` tab whenever queued goals exist across quarters, and a `Done (N)` tab when completed goals exist.
 */
export function rowQuarterTabs(
  row: Pick<MatrixRow, "goals" | "queued">,
  quarters: string[],
  current: string,
  items: Pick<PipelineItemData, "goal_ref" | "lane" | "done">[],
  showEmptyQuarters: boolean,
): QuarterRailTab[] {
  const visible = shownQuarters(row, quarters, showEmptyQuarters);
  const tabQuarters = visible.length ? visible : [current];
  const tabs: QuarterRailTab[] = tabQuarters.map((q) => {
    const slot = quarterSlot(row.goals[q] ?? [], row.queued, q);
    const isCurrent = q === current;
    const n = slot.active ? nestedCount(items, slot.active.id) : { done: 0, total: 0 };
    const queuedCount = slot.queue.length;
    let countText: string;
    if (slot.active) {
      countText = n.total > 0 ? `${n.done}/${n.total}` : "0";
      if (!isCurrent && queuedCount > 0) countText += ` · +${queuedCount}`;
    } else if (queuedCount > 0) {
      countText = `+${queuedCount}`;
    } else {
      countText = "empty";
    }
    const tag = quarterTag(q);
    return {
      kind: "quarter",
      id: q,
      quarter: q,
      label: isCurrent && slot.active ? `${tag} · Active` : tag,
      countText,
      isCurrent,
      hasActive: !!slot.active,
      nestedDone: n.done,
      nestedTotal: n.total,
      queuedCount,
    };
  });
  const totalQueued = quarters.reduce((sum, q) => sum + quarterSlot(row.goals[q] ?? [], row.queued, q).queue.length, 0);
  if (totalQueued > 0) {
    tabs.push({ kind: "queued", id: "queued", label: "Queued", countText: String(totalQueued), count: totalQueued });
  }
  const doneCount = doneGoals(row, quarters).length;
  if (doneCount > 0) {
    tabs.push({ kind: "done", id: "done", label: "Done", countText: String(doneCount), count: doneCount });
  }
  return tabs;
}

/** Pick the active tab id for a row's quarter rail: explicit selection if still valid, else primary goal's quarter, else first tab. */
export function defaultRailTab(
  tabs: readonly QuarterRailTab[],
  primaryQuarter: string | null,
  current: string,
  preferred?: string | null,
): string {
  if (preferred && tabs.some((t) => t.id === preferred)) return preferred;
  if (primaryQuarter && tabs.some((t) => t.id === primaryQuarter)) return primaryQuarter;
  if (tabs.some((t) => t.id === current)) return current;
  return tabs[0]?.id ?? current;
}

export interface StreamMatrixSummary {
  productCount: number;
  rowCount: number;
  openGoals: number;
  openBlockers: number;
  totalNested: number;
}

/** Aggregate summary counts for a stream group header (and overall ledger stats strip). */
export function streamMatrixSummary(
  rows: readonly MatrixRow[],
  products: readonly ProductData[],
  quarters: string[],
  items: Pick<PipelineItemData, "goal_ref" | "lane" | "done">[],
): StreamMatrixSummary {
  let openGoals = 0;
  let openBlockers = 0;
  let totalNested = 0;
  for (const r of rows) {
    openGoals += rowCounts(r).goals;
    openBlockers += r.blockers.length;
    totalNested += rowTotalNested(r, quarters, items);
  }
  return { productCount: products.length, rowCount: rows.length, openGoals, openBlockers, totalNested };
}

/**
 * Determine which compact row should auto-open when CaptureBar reveals a newly added item:
 * opens only when the item lands inside the workspace drawer (Someday/notes, or behind WIP=1 in Next/Now).
 */
export function revealRowKey(
  streamId: string,
  column: "now" | "next" | "someday",
  product: string | null | undefined,
  rows: readonly MatrixRow[],
): string | null {
  const hiddenIn = (r: MatrixRow) => {
    if (column === "someday") return r.someday.length > 0 || r.blockers.length > 0 || r.notes.length > 0;
    if (column === "next") return r.next.length > 1;
    return r.now.length > 1;
  };
  const direct = product
    ? rows.find((r) => r.slug === product)
    : rows.find((r) => r.slug === "none" || r.slug === null);
  if (direct && hiddenIn(direct)) return matrixRowKey(streamId, direct.slug);
  if (!product) {
    const any = rows.find(hiddenIn);
    if (any) return matrixRowKey(streamId, any.slug);
  }
  return null;
}

/**
 * Determine which compact row should auto-open when a domino/item is picked (e.g. from the top banner):
 * returns its row key if the picked item is hidden inside the collapsed row's drawer (not the active Next or Now station).
 */
export function pickRowKey(
  streamId: string,
  line: number,
  products: ProductData[],
  items: PipelineItemData[],
  rows: readonly MatrixRow[],
): string | null {
  const found = items.find((i) => i.line === line);
  if (!found || columnOf(found) === null) return null;
  const slug = products.length ? (productOf(found, products) ?? "none") : null;
  const row = rows.find((r) => r.slug === slug);
  if (!row) return null;
  const activeNext = splitStage(row.next).active;
  const activeNow = splitStage(row.now).active;
  if (activeNext?.line === line || activeNow?.line === line) return null;
  return matrixRowKey(streamId, row.slug);
}
