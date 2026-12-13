/**
 * The ONE Thing Plan (B-166 part B): pure helpers behind the focusing banner and the per-stream sections, so the page and the
 * tests share them. Super Objective (someday) -> this quarter's goals per stream and product -> this week's small domino.
 */
import { columnOf, matchesLabel, type LabelFilter } from "@/lib/plan-v2";
import { taskProducts } from "@/lib/plan-v3";
import type { ChecklistItemData, ItemCreate, NotebookEntryData, PipelineItemData, PipelineStreamData, PipelinesData, ProductData, QuarterStreamData } from "@/lib/vault-types";

export type Column = "now" | "next" | "someday";
export const COLUMNS: Column[] = ["now", "next", "someday"];
/** The lane a column writes to. */
export const LANE_OF: Record<Column, "now" | "next" | "backlog"> = { now: "now", next: "next", someday: "backlog" };

/** A product pill: every item, one product (its slug), or the items with none of the stream's products. */
export type ProductFilter = "all" | "none" | (string & {});
export type Layout = "flat" | "product";

/** The stream product an item belongs to (its first product tag the stream knows), or null. */
export function productOf(item: Pick<PipelineItemData, "products">, products: ProductData[]): string | null {
  return taskProducts(item.products, products)[0] ?? null;
}

/** The product a goal line belongs to, when that product still exists in the stream. */
export function goalProduct(goal: Pick<ChecklistItemData, "product">, products: ProductData[]): string | null {
  return goal.product && products.some((p) => p.slug === goal.product) ? goal.product : null;
}

export function matchesProduct(slug: string | null, filter: ProductFilter): boolean {
  return filter === "all" || (filter === "none" ? slug === null : slug === filter);
}

/** Goals reached / goal lines; pct is 0 with no lines. */
export function goalProgress(lines: Pick<ChecklistItemData, "done">[]): { done: number; total: number; pct: number } {
  const done = lines.filter((l) => l.done).length;
  return { done, total: lines.length, pct: lines.length ? Math.round((100 * done) / lines.length) : 0 };
}

/** Products in their order. */
export const ordered = (products: ProductData[]): ProductData[] => [...products].sort((a, b) => a.position - b.position || a.id - b.id);

/** Open items per product pill (All, each product, Unassigned), for the counts on the pills. */
export function productCounts(items: PipelineItemData[], products: ProductData[]): Record<string, number> {
  const out: Record<string, number> = { all: 0, none: 0 };
  for (const p of products) out[p.slug] = 0;
  for (const i of items) {
    if (columnOf(i) === null) continue;
    out.all++;
    out[productOf(i, products) ?? "none"]++;
  }
  return out;
}

export interface BoardFilter {
  products: ProductData[];
  product: ProductFilter;
  /** A focused goal id: only items nested under it. */
  goal: string | null;
  label: LabelFilter;
  today: string;
}

/** The open items of a stream split into Now, Next and Someday after the product, goal and label filters; lane order is kept. */
export function boardColumns(items: PipelineItemData[], f: BoardFilter): Record<Column, PipelineItemData[]> {
  const out: Record<Column, PipelineItemData[]> = { now: [], next: [], someday: [] };
  for (const i of items) {
    const col = columnOf(i);
    if (!col) continue;
    if (!matchesProduct(productOf(i, f.products), f.product)) continue;
    if (f.goal && i.goal_ref !== f.goal) continue;
    if (!matchesLabel(i, f.label, f.today)) continue;
    out[col].push(i);
  }
  return out;
}

/** The small domino of the week first in Now: the one thing whose doing makes the rest easier. */
export function dominoFirst(now: PipelineItemData[], week: string): PipelineItemData[] {
  return [...now.filter((i) => i.focus === week), ...now.filter((i) => i.focus !== week)];
}

export interface Domino { stream: string; item: PipelineItemData }

/** This week's small dominoes across the streams, in stream order (open ones before done ones). */
export function smallDominoes(pipelines: Pick<PipelinesData, "week" | "streams">, streamIds: string[]): Domino[] {
  const found: Domino[] = [];
  for (const id of streamIds) {
    const s = pipelines.streams.find((x) => x.stream === id);
    for (const item of s?.items ?? []) if (item.focus === pipelines.week) found.push({ stream: id, item });
  }
  return [...found.filter((d) => !d.item.done && d.item.lane !== "done"), ...found.filter((d) => d.item.done || d.item.lane === "done")];
}

/** Notebook entries for Someday: open blockers first (they never hide), then the other notes. */
export function somedayNotes(entries: NotebookEntryData[]): { blockers: NotebookEntryData[]; notes: NotebookEntryData[] } {
  const open = (e: NotebookEntryData) => e.kind === "blocker" && !!e.open;
  return { blockers: entries.filter(open), notes: entries.filter((e) => !open(e)) };
}

/** The new item an inline "+ Add" writes: the column's lane in the stream, tagged with the picked product. */
export function quickAdd(stream: string, column: Column, product: ProductFilter, text: string, products: ProductData[]): ItemCreate {
  const slug = product !== "all" && product !== "none" && products.some((p) => p.slug === product) ? product : null;
  return { text: text.trim(), lane: LANE_OF[column], stream, ...(slug ? { products: [slug] } : {}) };
}

/** Product sections for the By product layout: the stream's products in order, then Unassigned. */
export function productSections(products: ProductData[]): { slug: ProductFilter; name: string }[] {
  return [...ordered(products).map((p) => ({ slug: p.slug, name: p.name })), { slug: "none", name: "Unassigned" }];
}

/** Theme-safe stream accent keys (each <= 7 chars to fit `personas.color`, resolving strictly via CSS custom properties). */
export const IDENTITY_COLORS = ["teal", "emerald", "amber", "violet", "cyan", "rose", "indigo", "orange", "sky", "slate"] as const;
export type IdentityColorKey = (typeof IDENTITY_COLORS)[number];

export function isIdentityColor(value: string | null | undefined): value is IdentityColorKey {
  return typeof value === "string" && (IDENTITY_COLORS as readonly string[]).includes(value);
}

/** Resolve an identity's accent colour strictly to a CSS variable (explicit token -> linked stream token -> theme accent). */
export function roleAccentColor(roleColor: string | null | undefined, linkedStreamColor: string | null | undefined): string {
  if (isIdentityColor(roleColor)) return `var(--stream-${roleColor})`;
  if (linkedStreamColor) return linkedStreamColor;
  return "var(--accent)";
}

/** Swap an id with its neighbour in an ordered list; returns null if the id is absent or already at the edge. */
export function reorderIds(ids: readonly number[], id: number, direction: "up" | "down"): number[] | null {
  const index = ids.indexOf(id);
  if (index < 0) return null;
  const target = direction === "up" ? index - 1 : index + 1;
  if (target < 0 || target >= ids.length) return null;
  const next = [...ids];
  [next[index], next[target]] = [next[target], next[index]];
  return next;
}

export interface StreamTelemetry {
  goalsDone: number;
  goalsTotal: number;
  goalsPct: number;
  nowCount: number;
  nextCount: number;
  openCount: number;
}

/** Live quarter-goal progress and active Now/Next counts for a stream linked to an identity. */
export function streamTelemetry(
  streamId: string | null | undefined,
  quarter: { streams: Pick<QuarterStreamData, "stream" | "status" | "goal_checklist">[] },
  pipelines: { streams: Pick<PipelineStreamData, "stream" | "items">[] },
): StreamTelemetry | null {
  if (!streamId) return null;
  const qs = quarter.streams.find((s) => s.stream === streamId && s.status !== "archived");
  const ps = pipelines.streams.find((s) => s.stream === streamId);
  if (!qs && !ps) return null;
  const goals = goalProgress(qs?.goal_checklist ?? []);
  let nowCount = 0;
  let nextCount = 0;
  let openCount = 0;
  for (const item of ps?.items ?? []) {
    const col = columnOf(item);
    if (!col) continue;
    openCount++;
    if (col === "now") nowCount++;
    else if (col === "next") nextCount++;
  }
  return { goalsDone: goals.done, goalsTotal: goals.total, goalsPct: goals.pct, nowCount, nextCount, openCount };
}
