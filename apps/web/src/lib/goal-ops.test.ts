import { describe, expect, it } from "vitest";
import { asLines, goalMonths, goalQuarters, moveGoal, patchGoal, removeGoal, reorderGoal, selKey, swapGoals } from "@/lib/goal-ops";

const A = { id: "a1", text: "Ship DNS", done: false, product: "router" };
const B = { id: "b2", text: "Launch store", done: true };
const C = { id: "c3", text: "Publish 12 episodes", done: false };

describe("goal-ops", () => {
  it("asLines keeps id, text, done and only a real product", () => {
    expect(asLines([{ ...A }, { ...B, product: null }])).toEqual([A, B]);
  });

  it("reorderGoal swaps with the neighbour and stops at the ends", () => {
    expect(reorderGoal([A, B, C], "b2", "up")!.map((l) => l.id)).toEqual(["b2", "a1", "c3"]);
    expect(reorderGoal([A, B, C], "b2", "down")!.map((l) => l.id)).toEqual(["a1", "c3", "b2"]);
    expect(reorderGoal([A, B, C], "a1", "up")).toBeNull();
    expect(reorderGoal([A, B, C], "c3", "down")).toBeNull();
    expect(reorderGoal([A, B, C], "zz", "up")).toBeNull();
  });

  it("swapGoals trades two goals that need not be adjacent", () => {
    expect(swapGoals([A, B, C], "a1", "c3")!.map((l) => l.id)).toEqual(["c3", "b2", "a1"]);
    expect(swapGoals([A, B, C], "a1", "a1")).toBeNull();
    expect(swapGoals([A, B, C], "a1", "zz")).toBeNull();
  });

  it("patchGoal edits one line; a null product makes it stream-level", () => {
    expect(patchGoal([A, B], "a1", { text: "Ship DNS v2", done: true })).toEqual([{ ...A, text: "Ship DNS v2", done: true }, B]);
    expect(patchGoal([A, B], "a1", { product: null })).toEqual([{ id: "a1", text: "Ship DNS", done: false }, B]);
    expect(patchGoal([A, B], "b2", { product: "shop" })).toEqual([A, { ...B, product: "shop" }]);
  });

  it("removeGoal drops only that id", () => {
    expect(removeGoal([A, B, C], "b2")).toEqual([A, C]);
  });

  it("moveGoal carries the same line (id, text, done, product) to the end of the target", () => {
    const moved = moveGoal([A, B], [C], "a1")!;
    expect(moved.from).toEqual([B]);
    expect(moved.to).toEqual([C, A]);
    expect(moveGoal([A], [C], "zz")).toBeNull();
    const same = [A, B];
    expect(moveGoal(same, same, "a1")).toBeNull();
    expect(moveGoal([A], [A, C], "a1")!.to).toEqual([C, A]);   // never two copies in the target
  });

  it("goalQuarters lists this quarter and the next four, plus later ones in use", () => {
    expect(goalQuarters("2026-Q4")).toEqual(["2026-Q4", "2027-Q1", "2027-Q2", "2027-Q3", "2027-Q4"]);
    expect(goalQuarters("2026-Q4", ["2026-Q3", "2028-Q2"])).toEqual(["2026-Q4", "2027-Q1", "2027-Q2", "2027-Q3", "2027-Q4", "2028-Q2"]);
  });

  it("goalMonths: from this month on, the goal's quarter included, ordered", () => {
    const now = goalMonths("2026-12", "2026-Q4");
    expect(now[0]).toBe("2026-12");
    expect(now).toHaveLength(12);
    expect(now.at(-1)).toBe("2027-11");
    const later = goalMonths("2026-12", "2028-Q1");
    expect(later.slice(-3)).toEqual(["2028-01", "2028-02", "2028-03"]);
  });

  it("selKey differs per kind, stream, quarter and id", () => {
    const keys = [
      selKey({ kind: "goal", stream: "studio", quarter: "2026-Q4", id: "a1" }),
      selKey({ kind: "goal", stream: "studio", quarter: "2027-Q1", id: "a1" }),
      selKey({ kind: "goal", stream: "studio", quarter: "2026-Q4", id: "b2" }),
      selKey({ kind: "goal", stream: "shop", quarter: "2026-Q4", id: "a1" }),
      selKey({ kind: "item", stream: "studio", line: 1 }),
      selKey({ kind: "note", stream: "studio", key: "1" }),
      selKey(null),
    ];
    expect(new Set(keys).size).toBe(keys.length);
  });
});
