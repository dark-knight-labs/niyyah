/**
 * B-178: the WIP=1 assembly line of /plan, as pure helpers. Per (stream, product): one active quarter goal per quarter (the rest wait
 * in Later / Backlog), one active item per stage (Someday · Next · Now; the rest wait in a collapsed Pipeline), done work hidden until
 * asked for. No new fields: a queued quarter goal is a Someday task whose description names its quarter and goal id.
 */
import { productOf } from "./onething";
import { columnOf } from "./plan-v2";
import type { ChecklistItemData, PipelineItemData, ProductData } from "./vault-types";

/** One quarter slot: the first open goal not parked in Later is active; the other open goals wait; done goals hide. */
export function splitQuarterGoals(goals: ChecklistItemData[], parked: ReadonlySet<string> = new Set()) {
  const open = goals.filter((g) => !g.done);
  const active = open.find((g) => !parked.has(g.id)) ?? null;
  return { active, backlog: open.filter((g) => g !== active), done: goals.filter((g) => g.done) };
}

/** One stage of a row: the first open item is the active station, the rest is the Pipeline queue (lane order kept). */
export function splitStage<T extends Pick<PipelineItemData, "lane" | "done">>(items: T[]) {
  const open = items.filter((i) => columnOf(i) !== null);
  return { active: open[0] ?? null, pipeline: open.slice(1) };
}

/** A pull into Next (or Now) is open only while that stage of the row holds no open item. */
export const canPullToNext = (row: Pick<PipelineItemData, "lane" | "done">[]) => !row.some((i) => columnOf(i) === "next");
export const canPullToNow = (row: Pick<PipelineItemData, "lane" | "done">[]) => !row.some((i) => columnOf(i) === "now");

export const NEXT_BUSY = "Next slot occupied — finish or move it to Now first";
export const NOW_BUSY = "Now slot occupied — finish it first";

/** Why a pull into `dest` is closed for the row of `product` (null: stream-level), or undefined when it is open. */
export function pullHint(items: PipelineItemData[], products: ProductData[], product: string | null, dest: "next" | "now"): string | undefined {
  const row = items.filter((i) => productOf(i, products) === product);
  if (dest === "next" && !canPullToNext(row)) return NEXT_BUSY;
  if (dest === "now" && !canPullToNow(row)) return NOW_BUSY;
  return undefined;
}

const STAGE_ORDER = { now: 0, next: 1, someday: 2 } as const;

/** The work nested under a goal: open items (Now, then Next, then queued; lane order inside) and done ones. */
export function nestedBreakdown(items: PipelineItemData[], id: string) {
  const nested = items.filter((i) => i.goal_ref === id);
  const open = nested.filter((i) => columnOf(i) !== null);
  return {
    open: open.map((i, n) => ({ i, n })).sort((a, b) => STAGE_ORDER[columnOf(a.i)!] - STAGE_ORDER[columnOf(b.i)!] || a.n - b.n).map((x) => x.i),
    done: nested.filter((i) => columnOf(i) === null),
  };
}

// A goal queued in Later is a Someday task carrying its quarter and goal id, so the pull keeps the id (and any nested work).
const LATER_RE = /^Quarter goal · (\d{4}-Q[1-4]) · ([a-z0-9]{4,12})\n(.+)$/u;

export function laterDescription(quarter: string, id: string, title: string): string {
  return `Quarter goal · ${quarter} · ${id}\n${title}`;
}

/** The queued quarter goal a Someday task stands for, or null for an ordinary task. */
export function laterGoal(item: Pick<PipelineItemData, "lane" | "done" | "goal_ref" | "description">): { quarter: string; id: string; text: string } | null {
  if (columnOf(item) !== "someday" || item.goal_ref) return null;
  const match = LATER_RE.exec(item.description ?? "");
  return match ? { quarter: match[1], id: match[2], text: match[3] } : null;
}

/** The queued goals of one quarter, in lane order. */
export function quarterQueue(items: PipelineItemData[], quarter: string) {
  return items.flatMap((item) => {
    const goal = laterGoal(item);
    return goal?.quarter === quarter ? [{ ...goal, item }] : [];
  });
}

export interface QueuedGoal { id: string; text: string; item: PipelineItemData | null }

/**
 * A quarter slot of a row: the active goal, the queue (legacy followers in checklist order, then the Later tasks in lane order) and
 * the done goals. `queued` are the row's Someday tasks (only the quarter goal ones count).
 */
export function quarterSlot(goals: ChecklistItemData[], queued: PipelineItemData[], quarter: string) {
  const later = quarterQueue(queued, quarter);
  const parked = new Set(later.map((g) => g.id));
  const { active, backlog, done } = splitQuarterGoals(goals, parked);
  const queue: QueuedGoal[] = [
    ...backlog.filter((g) => !parked.has(g.id)).map((g) => ({ id: g.id, text: g.text, item: null })),
    ...later.map((g) => ({ id: g.id, text: goals.find((line) => line.id === g.id)?.text ?? g.text, item: g.item })),
  ];
  return { active, queue, done, parked };
}

/** A #jan … #dec tag typed in the text (the API turns it into the month label). */
export const hasMonthTag = (text: string): boolean => /(^|\s)#(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)\b/iu.test(text);

// A quarter goal demoted to Later carries its original goal id in its description, so nested goal_ref links survive a round-trip.
const DEMOTED_RE = /^Later goal · ([a-z0-9]{4,12})(?:\n|$)/u;

export function demotedGoalDescription(id: string): string {
  return `Later goal · ${id}`;
}

/** The preserved goal id of a quarter goal demoted to Later, or null for an ordinary task. */
export function demotedGoalId(item: Pick<PipelineItemData, "lane" | "done" | "goal_ref" | "description">): string | null {
  if (columnOf(item) !== "someday" || item.goal_ref) return null;
  return DEMOTED_RE.exec(item.description ?? "")?.[1] ?? null;
}

/** Nested items under a quarter goal expand by default when open items exist; an explicit toggle always wins. */
export const shouldAutoExpandNested = (openCount: number, override?: boolean): boolean =>
  override !== undefined ? override : openCount > 0;
