/** B-178 & B-180 writes behind the assembly line: queue/move/demote/promote quarter goals and reorder tasks. */
import { asLines, moveGoal, removeGoal } from "./goal-ops";
import { goalProduct, productOf } from "./onething";
import { demotedGoalDescription, demotedGoalId, laterDescription, quarterSlot, type QueuedGoal } from "./plan-assembly";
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

/**
 * Move an active quarter goal from `fromQ` to `toQ`, preserving id, text, done, product and nested `goal_ref` links.
 * Respects WIP=1: if `toQ` already has an active goal for `(stream, product)`, parks this goal in `toQ`'s Later / Backlog
 * while still moving its goal line to `toQ` so nested links remain valid.
 */
export async function moveQuarterGoal(
  stream: string,
  fromQ: string,
  toQ: string,
  fromLines: ChecklistItemData[],
  toLines: ChecklistItemData[],
  goal: ChecklistItemData,
  products: ProductData[],
  items: PipelineItemData[],
): Promise<"active" | "queued" | "noop"> {
  if (fromQ === toQ) return "noop";
  const moved = moveGoal(asLines(fromLines), asLines(toLines), goal.id);
  if (!moved) return "noop";
  const slug = goalProduct(goal, products);
  const targetMine = toLines.filter((l) => goalProduct(l, products) === slug);
  const { active: targetActive } = quarterSlot(targetMine, rowSomeday(items, products, slug), toQ);
  await releaseSlot(stream, fromQ, fromLines, goal, products, items);
  const queued = !!targetActive && targetActive.id !== goal.id;
  if (queued) await queueGoal(stream, toQ, goal.text, slug, goal.id);
  // Target quarter written first: a failed second write leaves a copy, never a loss.
  await vaultApi.setPlanGoals(stream, toQ, moved.to);
  await vaultApi.setPlanGoals(stream, fromQ, moved.from);
  return queued ? "queued" : "active";
}

/**
 * Demote a quarter goal out of `fromQ` into plain `Later` (Someday backlog), keeping its product and original goal id
 * (so any nested `goal_ref` tasks remain intact and re-attach if promoted back to a quarter). Returns the new task id.
 */
export async function demoteGoalToLater(
  stream: string,
  fromQ: string,
  fromLines: ChecklistItemData[],
  goal: ChecklistItemData,
  products: ProductData[],
  items: PipelineItemData[],
): Promise<number | null> {
  const slug = goalProduct(goal, products);
  await releaseSlot(stream, fromQ, fromLines, goal, products, items);
  const made = await vaultApi.addItem({
    stream,
    lane: "backlog",
    text: goal.text,
    products: slug ? [slug] : [],
    description: demotedGoalDescription(goal.id),
  });
  await vaultApi.setPlanGoals(stream, fromQ, removeGoal(asLines(fromLines), goal.id));
  return made.id;
}

/**
 * Promote a loose `LATER` Someday task into `targetQ` as a goal (WIP=1 aware):
 * - If the target quarter slot for `(stream, product)` is free: adds the goal to `targetQ` (restoring any preserved id)
 *   and removes the loose task so there is no duplicate.
 * - If occupied: converts the loose task in place into a queued goal in `targetQ`'s Later / Backlog.
 */
export async function promoteLaterToQuarter(
  stream: string,
  targetQ: string,
  targetLines: ChecklistItemData[],
  item: PipelineItemData,
  product: string | null,
  products: ProductData[],
  items: PipelineItemData[],
): Promise<"active" | "queued"> {
  const preservedId = demotedGoalId(item);
  const targetMine = targetLines.filter((l) => goalProduct(l, products) === product);
  const { active: targetActive } = quarterSlot(targetMine, rowSomeday(items, products, product), targetQ);
  if (targetActive) {
    const id = preservedId ?? newGoalId();
    await vaultApi.describePipelineItem(stream, item, laterDescription(targetQ, id, item.text));
    if (preservedId && items.some((i) => i.goal_ref === preservedId) && !targetLines.some((l) => l.id === preservedId)) {
      await vaultApi.setPlanGoals(stream, targetQ, [...asLines(targetLines), { id: preservedId, text: item.text, ...(product ? { product } : {}) }]);
    }
    return "queued";
  }
  const line: ChecklistLine = { ...(preservedId ? { id: preservedId } : {}), text: item.text, ...(product ? { product } : {}) };
  await vaultApi.setPlanGoals(stream, targetQ, [...asLines(targetLines), line]);
  await vaultApi.removePipelineItem(stream, item);
  return "active";
}

/**
 * Move a queued goal from `fromQ`'s Later / Backlog to another quarter (`targetQ`) or demote it to plain `Later`.
 */
export async function switchQueuedGoal(
  stream: string,
  fromQ: string,
  target: string,
  fromLines: ChecklistItemData[],
  toLines: ChecklistItemData[],
  g: QueuedGoal,
  product: string | null,
  products: ProductData[],
  items: PipelineItemData[],
): Promise<"active" | "queued" | "later" | "noop"> {
  if (target === fromQ) return "noop";
  const inFrom = fromLines.some((l) => l.id === g.id);
  if (target === "later") {
    if (g.item) {
      await vaultApi.describePipelineItem(stream, g.item, demotedGoalDescription(g.id));
    } else {
      await vaultApi.addItem({ stream, lane: "backlog", text: g.text, products: product ? [product] : [], description: demotedGoalDescription(g.id) });
    }
    if (inFrom) await vaultApi.setPlanGoals(stream, fromQ, removeGoal(asLines(fromLines), g.id));
    return "later";
  }
  const targetMine = toLines.filter((l) => goalProduct(l, products) === product);
  const { active: targetActive } = quarterSlot(targetMine, rowSomeday(items, products, product), target);
  if (targetActive) {
    if (g.item) await vaultApi.describePipelineItem(stream, g.item, laterDescription(target, g.id, g.text));
    else await queueGoal(stream, target, g.text, product, g.id);
    if (inFrom) {
      const moved = moveGoal(asLines(fromLines), asLines(toLines), g.id);
      if (moved) {
        await vaultApi.setPlanGoals(stream, target, moved.to);
        await vaultApi.setPlanGoals(stream, fromQ, moved.from);
      }
    }
    return "queued";
  }
  if (inFrom) {
    const moved = moveGoal(asLines(fromLines), asLines(toLines), g.id);
    if (moved) {
      await vaultApi.setPlanGoals(stream, target, moved.to);
      await vaultApi.setPlanGoals(stream, fromQ, moved.from);
    }
  } else {
    await vaultApi.setPlanGoals(stream, target, [...asLines(toLines), { id: g.id, text: g.text, ...(product ? { product } : {}) }]);
  }
  if (g.item) await vaultApi.removePipelineItem(stream, g.item);
  return "active";
}
