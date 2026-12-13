/**
 * The ONE Thing Matrix (B-166 part C): pure helpers behind the default Plan view, so the page and the tests share them.
 * One row per stream (no products) or per product of the stream (plus Unassigned when stream-level work exists), read left to right:
 * Someday (quarter goals, this quarter and the next four) -> Next (month milestones) -> Now (work on this, the small domino first).
 */
import { ProductFilter, boardColumns, dominoFirst, goalProduct, matchesProduct, ordered, somedayNotes } from "@/lib/onething";
import { demotedGoalId, quarterSlot, laterGoal } from "@/lib/plan-assembly";
import { type LabelFilter } from "@/lib/plan-v2";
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
