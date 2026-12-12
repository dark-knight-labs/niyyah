/** B-178 writes behind the assembly line: queue a quarter goal in Later, release a quarter slot, pull a queued goal back. */
import { asLines } from "./goal-ops";
import { goalProduct, productOf } from "./onething";
import { laterDescription, quarterSlot, type QueuedGoal } from "./plan-assembly";
import { vaultApi } from "./vault-api";
import type { ChecklistItemData, ChecklistLine, PipelineItemData, ProductData } from "./vault-types";

const newGoalId = () => crypto.randomUUID().replaceAll("-", "").slice(0, 12);

/** A quarter goal waiting in Later: a Someday task of the row's product that names its quarter (and keeps `id` for the pull). */
export function queueGoal(stream: string, quarter: string, text: string, product: string | null | undefined, id = newGoalId()) {
  return vaultApi.addItem({ stream, lane: "backlog", text, products: product ? [product] : [], description: laterDescription(quarter, id, text) });
}

/** The Someday tasks of one product row (where its queued goals live). */
export const rowSomeday = (items: PipelineItemData[], products: ProductData[], product: string | null) =>
  items.filter((i) => i.lane === "backlog" && !i.done && productOf(i, products) === product);

/**
 * Before the active goal of a slot is ticked, removed or moved: its legacy followers (open goals of the same slot not yet in Later)
 * get a Later task each, so the slot stays open for an explicit pull instead of promoting the next line. The checklist keeps their
 * ids, titles and nested work.
 */
export async function releaseSlot(stream: string, quarter: string, lines: ChecklistItemData[], goal: ChecklistItemData, products: ProductData[], items: PipelineItemData[]) {
  const slug = goalProduct(goal, products);
  const mine = lines.filter((g) => goalProduct(g, products) === slug);
  const { active, queue } = quarterSlot(mine, rowSomeday(items, products, slug), quarter);
  if (active?.id !== goal.id) return;
  for (const g of queue) if (!g.item) await queueGoal(stream, quarter, g.text, slug, g.id);
}

/** Tick (or reopen) a quarter goal; finishing the active one releases its slot first. */
export async function tickGoal(stream: string, quarter: string, current: string, lines: ChecklistItemData[], goal: ChecklistItemData, products: ProductData[], items: PipelineItemData[]) {
  if (!goal.done) await releaseSlot(stream, quarter, lines, goal, products, items);
  if (quarter === current) await vaultApi.tickStreamItem(stream, "goal", goal.id, !goal.done);
  else await vaultApi.setPlanGoals(stream, quarter, asLines(lines).map((l) => (l.id === goal.id ? { ...l, done: !goal.done } : l)));
}

/** Save a quarter's lines after removing or moving `goal` out of it, releasing its slot first. */
export async function saveWithout(stream: string, quarter: string, lines: ChecklistItemData[], goal: ChecklistItemData, next: ChecklistLine[], products: ProductData[], items: PipelineItemData[]) {
  await releaseSlot(stream, quarter, lines, goal, products, items);
  await vaultApi.setPlanGoals(stream, quarter, next);
}

/**
 * A new quarter goal: the slot's active goal when the slot is free, else queued in Later. Resolves "queued" or "active".
 */
export async function addQuarterGoal(stream: string, quarter: string, lines: ChecklistItemData[], text: string, product: string | null, products: ProductData[], items: PipelineItemData[]) {
  const mine = lines.filter((g) => goalProduct(g, products) === product);
  const { active } = quarterSlot(mine, rowSomeday(items, products, product), quarter);
  if (active) {
    await queueGoal(stream, quarter, text, product);
    return "queued" as const;
  }
  await vaultApi.setPlanGoals(stream, quarter, [...asLines(lines), { text, ...(product ? { product } : {}) }]);
  return "active" as const;
}

/** Pull a queued goal into its free quarter slot: a legacy line just leaves Later; a new one joins the quarter with its id. */
export async function pullGoal(stream: string, quarter: string, lines: ChecklistItemData[], g: QueuedGoal, product: string | null) {
  if (!g.item) return;
  if (!lines.some((line) => line.id === g.id)) {
    await vaultApi.setPlanGoals(stream, quarter, [...asLines(lines), { id: g.id, text: g.text, ...(product ? { product } : {}) }]);
  }
  await vaultApi.removePipelineItem(stream, g.item);
}

/** Move a task `steps` places up or down its lane. */
export async function shiftTask(stream: string, item: PipelineItemData, steps: number) {
  for (let n = 0; n < Math.abs(steps); n++) await vaultApi.reorderPipelineItem(stream, item, steps < 0 ? "up" : "down");
}
