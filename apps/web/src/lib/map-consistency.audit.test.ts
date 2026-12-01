// Audit 2026-12-01: the Map (lib/map/life-tree.ts) should show what Plan shows. EXPECTED TO FAIL on core e1dba56.
// Expected failures become CI failures as each Map feature lands.
import { describe, expect, it } from "vitest";
import { emptyData } from "@/lib/map/state";
import { deriveLifeTree, type PlanInput } from "@/lib/map/life-tree";

const stored = emptyData();
const item = { line: 1, hash: "", text: "Wire the router", description: "", blocked_by: [], lane: "now", checkpoint: null, added: null,
  done_on: null, focus: null, product: null, products: [], done: false, age_days: 0, goal_ref: "g1", label_month: "2026-12", label_date: null };
const plan = {
  quarter: { quarter: "2026-Q4", objective: "SO", streams: [{ stream: "studio", name: "Studio", color: "violet", status: "committed", goal: "Ship DNS",
    goal_checklist: [{ id: "g1", text: "DNS cutover done", done: false }], checkpoints: [] }] },
  pipelines: { week: "2026-W49", streams: [{ stream: "studio", name: "Studio", color: "violet", status: "committed", items: [item], products: [], quarter_goals: [], ended_goals: [] }] },
  objectives: { week: "2026-W49", period: "2026-11-29/2026-12-05", items: [] },
} as unknown as PlanInput;

describe("Map mirrors Plan", () => {
  const view = deriveLifeTree(plan, stored, { showDone: false });
  const texts = [...view.data.nodes.values()].map((n) => n.text);
  it.fails("shows the block's quarter goal lines (Plan v2 'goals' column)", () => {
    expect(texts).toContain("DNS cutover done");
  });
  it.fails("nests a task under its goal (goal_ref), as Plan does", () => {
    const goalNode = [...view.data.nodes.values()].find((n) => n.text === "DNS cutover done");
    const task = [...view.data.nodes.values()].find((n) => n.text === "Wire the router");
    expect(task?.parent_id).toBe(goalNode?.id);
  });
  it.fails("labels a task with its month label (label_month), not the retired checkpoint", () => {
    const info = [...view.info.values()].find((i) => i.type === "task");
    expect(info?.tag).toBe("DEC");
  });
});
