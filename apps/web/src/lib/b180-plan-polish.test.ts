import { beforeEach, describe, expect, it, vi } from "vitest";
import { LATER, matrixRows, quarterTag, quarterWindow, reorderProductIds, somedayChoices } from "./onething-matrix";
import { demotedGoalDescription, demotedGoalId, laterDescription, laterGoal, shouldAutoExpandNested } from "./plan-assembly";
import { demoteGoalToLater, moveQuarterGoal, promoteLaterToQuarter, switchQueuedGoal } from "./plan-assembly-writes";
import { vaultApi } from "./vault-api";
import type { ChecklistItemData, PipelineItemData, ProductData } from "./vault-types";

const products: ProductData[] = [
  { id: 10, block: "body", slug: "sleep", name: "SLEEP", position: 0, tasks: 0, goals: 0 },
  { id: 20, block: "body", slug: "strength", name: "STRENGTH", position: 1, tasks: 0, goals: 0 },
  { id: 30, block: "body", slug: "cardio", name: "CARDIO", position: 2, tasks: 0, goals: 0 },
];

const item = (line: number, extra: Partial<PipelineItemData> = {}): PipelineItemData => ({
  line, hash: `h${line}`, text: `Task ${line}`, description: "", blocked_by: [], lane: "backlog", checkpoint: null, added: null,
  done_on: null, focus: null, products: [], done: false, age_days: 0, stale: false, goal_ref: null, ...extra,
});
const goal = (id: string, extra: Partial<ChecklistItemData> = {}): ChecklistItemData => ({
  id, text: `Goal ${id}`, done: false, ...extra,
});

describe("B-180 quarter/later picker window & product CRUD helpers", () => {
  it("quarterWindow caps options to current quarter + strictly 3 next quarters", () => {
    expect(quarterWindow("2026-Q4")).toEqual(["2026-Q4", "2027-Q1", "2027-Q2", "2027-Q3"]);
    expect(quarterWindow("2026-Q1")).toEqual(["2026-Q1", "2026-Q2", "2026-Q3", "2026-Q4"]);
    expect(quarterWindow("2026-Q4").map(quarterTag)).toEqual(["26'Q4", "27'Q1", "27'Q2", "27'Q3"]);
    expect(somedayChoices(quarterWindow("2026-Q4"))).toEqual(["2026-Q4", "2027-Q1", "2027-Q2", "2027-Q3", LATER]);
  });

  it("demotedGoalId round-trips without colliding with queued quarter goals", () => {
    const demoted = item(1, { description: demotedGoalDescription("g1234567") });
    expect(demotedGoalId(demoted)).toBe("g1234567");
    expect(laterGoal(demoted)).toBeNull();
    const queued = item(2, { description: laterDescription("2027-Q1", "g1234567", "Read books") });
    expect(laterGoal(queued)).toEqual({ quarter: "2027-Q1", id: "g1234567", text: "Read books" });
    expect(demotedGoalId(queued)).toBeNull();
    expect(demotedGoalId(item(3, { description: "plain notes" }))).toBeNull();
    expect(demotedGoalId({ ...demoted, lane: "next" })).toBeNull();
    expect(demotedGoalId({ ...demoted, goal_ref: "other111" })).toBeNull();
  });

  it("matrixRows keeps nested items of a demoted Later goal out of loose Someday", () => {
    const parent = item(1, { text: "Sohag Bhai Books", products: ["sleep"], description: demotedGoalDescription("gbooks01") });
    const child = item(2, { text: "Book 1", products: ["sleep"], goal_ref: "gbooks01" });
    const loose = item(3, { text: "Buy pillow", products: ["sleep"] });
    const rows = matrixRows({
      products: [products[0]], items: [parent, child, loose], entries: [], quarters: quarterWindow("2026-Q4"),
      linesOf: () => [], week: "2026-W50", today: "2026-12-13",
    });
    expect(rows[0].someday.map((i) => i.line)).toEqual([1, 3]);
  });

  it("shouldAutoExpandNested expands by default when open items exist and honors user toggles", () => {
    expect(shouldAutoExpandNested(0)).toBe(false);
    expect(shouldAutoExpandNested(3)).toBe(true);
    expect(shouldAutoExpandNested(3, false)).toBe(false);
    expect(shouldAutoExpandNested(0, true)).toBe(true);
  });

  it("reorderProductIds swaps neighbours in position order and stops at boundaries", () => {
    const shuffled = [products[2], products[0], products[1]];
    expect(reorderProductIds(shuffled, 20, "up")).toEqual([20, 10, 30]);
    expect(reorderProductIds(shuffled, 20, "down")).toEqual([10, 30, 20]);
    expect(reorderProductIds(shuffled, 10, "up")).toBeNull();
    expect(reorderProductIds(shuffled, 30, "down")).toBeNull();
    expect(reorderProductIds(shuffled, 999, "up")).toBeNull();
  });
});

describe("B-180 Quarter ↔ Later write transitions (WIP=1 aware, zero data loss)", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it("moveQuarterGoal moves directly when target slot is free, and queues when occupied", async () => {
    const setGoals = vi.spyOn(vaultApi, "setPlanGoals").mockResolvedValue({ commit: "db", day: null });
    const addItem = vi.spyOn(vaultApi, "addItem").mockResolvedValue({ id: 99 } as never);
    const g1 = goal("g1111111", { text: "Sleep After Isha", product: "sleep" });
    const g2 = goal("g2222222", { text: "Wake Before Fajr", product: "sleep" });

    // Free target slot -> active
    const resFree = await moveQuarterGoal("body", "2026-Q4", "2027-Q1", [g1], [], g1, products, []);
    expect(resFree).toBe("active");
    expect(addItem).not.toHaveBeenCalled();
    expect(setGoals.mock.calls).toEqual([
      ["body", "2027-Q1", [{ id: "g1111111", text: "Sleep After Isha", done: false, product: "sleep" }]],
      ["body", "2026-Q4", []],
    ]);

    // Occupied target slot -> queued in Later / Backlog while preserving goal line id in target quarter
    setGoals.mockClear();
    const resBusy = await moveQuarterGoal("body", "2026-Q4", "2027-Q1", [g1], [g2], g1, products, []);
    expect(resBusy).toBe("queued");
    expect(addItem).toHaveBeenCalledWith(expect.objectContaining({
      stream: "body", lane: "backlog", text: "Sleep After Isha", products: ["sleep"],
      description: laterDescription("2027-Q1", "g1111111", "Sleep After Isha"),
    }));
    expect(setGoals.mock.calls).toEqual([
      ["body", "2027-Q1", [
        { id: "g2222222", text: "Wake Before Fajr", done: false, product: "sleep" },
        { id: "g1111111", text: "Sleep After Isha", done: false, product: "sleep" },
      ]],
      ["body", "2026-Q4", []],
    ]);
  });

  it("demoteGoalToLater creates a Later task preserving product & goal id, then removes from quarter", async () => {
    const setGoals = vi.spyOn(vaultApi, "setPlanGoals").mockResolvedValue({ commit: "db", day: null });
    const addItem = vi.spyOn(vaultApi, "addItem").mockResolvedValue({ id: 42 } as never);
    const g1 = goal("g1111111", { text: "Sleep After Isha", product: "sleep" });

    const madeId = await demoteGoalToLater("body", "2026-Q4", [g1], g1, products, []);
    expect(madeId).toBe(42);
    expect(addItem).toHaveBeenCalledWith({
      stream: "body", lane: "backlog", text: "Sleep After Isha", products: ["sleep"],
      description: demotedGoalDescription("g1111111"),
    });
    expect(setGoals).toHaveBeenCalledWith("body", "2026-Q4", []);
  });

  it("promoteLaterToQuarter promotes directly & removes loose task when free, or queues in-place when occupied", async () => {
    const setGoals = vi.spyOn(vaultApi, "setPlanGoals").mockResolvedValue({ commit: "db", day: null });
    const removeItem = vi.spyOn(vaultApi, "removePipelineItem").mockResolvedValue({ commit: "db", day: null });
    const describeItem = vi.spyOn(vaultApi, "describePipelineItem").mockResolvedValue({ commit: "db", day: null });

    const loose = item(7, { text: "Squat 1.5x BW", products: ["strength"], description: demotedGoalDescription("gstr1234") });
    const resActive = await promoteLaterToQuarter("body", "2027-Q1", [], loose, "strength", products, [loose]);
    expect(resActive).toBe("active");
    expect(setGoals).toHaveBeenCalledWith("body", "2027-Q1", [{ id: "gstr1234", text: "Squat 1.5x BW", product: "strength" }]);
    expect(removeItem).toHaveBeenCalledWith("body", loose);

    setGoals.mockClear();
    removeItem.mockClear();
    const existing = goal("gocc0001", { text: "Existing strength goal", product: "strength" });
    const resQueued = await promoteLaterToQuarter("body", "2027-Q1", [existing], loose, "strength", products, [loose]);
    expect(resQueued).toBe("queued");
    expect(describeItem).toHaveBeenCalledWith("body", loose, laterDescription("2027-Q1", "gstr1234", "Squat 1.5x BW"));
    expect(removeItem).not.toHaveBeenCalled();
  });

  it("switchQueuedGoal moves a queued goal to a free quarter or demotes it to plain Later", async () => {
    const setGoals = vi.spyOn(vaultApi, "setPlanGoals").mockResolvedValue({ commit: "db", day: null });
    const removeItem = vi.spyOn(vaultApi, "removePipelineItem").mockResolvedValue({ commit: "db", day: null });
    const describeItem = vi.spyOn(vaultApi, "describePipelineItem").mockResolvedValue({ commit: "db", day: null });
    const qTask = item(8, { text: "Queued goal", products: ["sleep"], description: laterDescription("2026-Q4", "gq000001", "Queued goal") });

    const toQ = await switchQueuedGoal("body", "2026-Q4", "2027-Q2", [], [], { id: "gq000001", text: "Queued goal", item: qTask }, "sleep", products, [qTask]);
    expect(toQ).toBe("active");
    expect(setGoals).toHaveBeenCalledWith("body", "2027-Q2", [{ id: "gq000001", text: "Queued goal", product: "sleep" }]);
    expect(removeItem).toHaveBeenCalledWith("body", qTask);

    const toLater = await switchQueuedGoal("body", "2026-Q4", LATER, [], [], { id: "gq000001", text: "Queued goal", item: qTask }, "sleep", products, [qTask]);
    expect(toLater).toBe("later");
    expect(describeItem).toHaveBeenCalledWith("body", qTask, demotedGoalDescription("gq000001"));
  });
});
