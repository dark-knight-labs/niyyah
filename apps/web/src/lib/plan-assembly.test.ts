import { describe, expect, it } from "vitest";
import { captureText } from "@/components/planner/capture-bar";
import { nestedTitles } from "@/components/planner/nested-work";
import {
  NEXT_BUSY, NOW_BUSY, canPullToNext, canPullToNow, hasMonthTag, laterDescription, laterGoal, nestedBreakdown, pullHint, quarterQueue, quarterSlot,
  splitQuarterGoals, splitStage,
} from "./plan-assembly";
import { doneGoals, matrixRows, rowCounts, shownQuarters } from "./onething-matrix";
import type { ChecklistItemData, PipelineItemData, ProductData } from "./vault-types";

const products: ProductData[] = [{ id: 1, block: "studio", slug: "books", name: "BOOKS", position: 0, tasks: 0, goals: 0 }];
const item = (line: number, extra: Partial<PipelineItemData> = {}): PipelineItemData => ({
  line, hash: "", text: "Task " + line, description: "", blocked_by: [], lane: "backlog", checkpoint: null, added: null, done_on: null,
  focus: null, products: [], done: false, age_days: 0, stale: false, goal_ref: null, ...extra,
});
const goal = (id: string, extra: Partial<ChecklistItemData> = {}): ChecklistItemData => ({ id, text: "Goal " + id, done: false, ...extra });
const queued = (line: number, quarter: string, id: string, text: string, extra: Partial<PipelineItemData> = {}) =>
  item(line, { text, description: laterDescription(quarter, id, text), ...extra });
const Q = ["2026-Q4", "2027-Q1", "2027-Q2", "2027-Q3", "2027-Q4"];

describe("quarter slot: one active goal per quarter and product (B-178)", () => {
  it("the first open goal is active; the rest wait; done goals hide", () => {
    const s = splitQuarterGoals([goal("a", { done: true }), goal("b"), goal("c"), goal("d")]);
    expect(s.active?.id).toBe("b");
    expect(s.backlog.map((g) => g.id)).toEqual(["c", "d"]);
    expect(s.done.map((g) => g.id)).toEqual(["a"]);
    expect(splitQuarterGoals([goal("a", { done: true })]).active).toBeNull();
  });

  it("a legacy quarter with three open goals keeps all of them (zero loss): one active, two in Later", () => {
    const { active, queue } = quarterSlot([goal("a"), goal("b"), goal("c")], [], "2026-Q4");
    expect(active?.id).toBe("a");
    expect(queue.map((g) => [g.id, g.item])).toEqual([["b", null], ["c", null]]);
  });

  it("a parked goal (a Later task names it) never becomes active by itself: the slot stays open for a pull", () => {
    const tasks = [queued(7, "2026-Q4", "bbbb", "Goal bbbb"), queued(8, "2026-Q4", "cccc", "Goal cccc"), queued(9, "2027-Q1", "zzzz", "Other quarter")];
    const after = quarterSlot([goal("aaaa", { done: true }), goal("bbbb"), goal("cccc")], tasks, "2026-Q4");
    expect(after.active).toBeNull();
    expect(after.queue.map((g) => [g.id, g.item?.line])).toEqual([["bbbb", 7], ["cccc", 8]]);
    expect(after.done.map((g) => g.id)).toEqual(["aaaa"]);
    // a new goal queued in Later (not in the checklist yet) is listed with the title from its task
    const fresh = quarterSlot([goal("aaaa")], [queued(5, "2026-Q4", "n1n1", "Sohag Bhai Books")], "2026-Q4");
    expect(fresh.active?.id).toBe("aaaa");
    expect(fresh.queue).toEqual([{ id: "n1n1", text: "Sohag Bhai Books", item: expect.objectContaining({ line: 5 }) }]);
  });

  it("a Later task round-trips its quarter, id and title; ordinary, nested or done tasks are not queued goals", () => {
    const t = queued(1, "2027-Q2", "abc123def456", "Distribution #books");
    expect(laterGoal(t)).toEqual({ quarter: "2027-Q2", id: "abc123def456", text: "Distribution #books" });
    expect(laterGoal(item(2, { description: "plain notes" }))).toBeNull();
    expect(laterGoal({ ...t, goal_ref: "x1y2" })).toBeNull();
    expect(laterGoal({ ...t, lane: "done", done: true })).toBeNull();
    expect(laterGoal({ ...t, lane: "next" })).toBeNull();
    expect(quarterQueue([t, item(3)], "2027-Q2").map((g) => g.item.line)).toEqual([1]);
    expect(quarterQueue([t], "2027-Q1")).toEqual([]);
  });
});

describe("stages: WIP=1 per (stream, product) (B-178)", () => {
  it("one active station per stage, the rest in the Pipeline in lane order; done items are not counted", () => {
    const s = splitStage([item(1, { lane: "next" }), item(2, { lane: "next" }), item(3, { lane: "done", done: true }), item(4, { lane: "next" })]);
    expect(s.active?.line).toBe(1);
    expect(s.pipeline.map((i) => i.line)).toEqual([2, 4]);
    expect(splitStage([])).toEqual({ active: null, pipeline: [] });
  });

  it("→ Next and → Now open only while the destination stage of the row is empty", () => {
    expect(canPullToNext([item(1), item(2, { lane: "now" })])).toBe(true);
    expect(canPullToNext([item(1, { lane: "next" })])).toBe(false);
    expect(canPullToNext([item(1, { lane: "next", done: true })])).toBe(true);
    expect(canPullToNow([item(1, { lane: "next" })])).toBe(true);
    expect(canPullToNow([item(1, { lane: "now" })])).toBe(false);
  });

  it("the gate is per product row: a busy Next in BOOKS does not close Next of the stream-level row", () => {
    const items = [item(1, { lane: "next", products: ["books"] }), item(2), item(3, { lane: "now" })];
    expect(pullHint(items, products, "books", "next")).toBe(NEXT_BUSY);
    expect(pullHint(items, products, null, "next")).toBeUndefined();
    expect(pullHint(items, products, null, "now")).toBe(NOW_BUSY);
    expect(pullHint(items, products, "books", "now")).toBeUndefined();
  });
});

describe("nested work under a quarter goal (B-178)", () => {
  it("12 books under one goal: open ones Now, Next, then queued (lane order kept); done ones apart", () => {
    const books = Array.from({ length: 12 }, (_, n) => item(n + 1, { text: `Book ${n + 1}`, goal_ref: "g1", products: ["books"] }));
    books[4] = { ...books[4], lane: "next" };
    books[7] = { ...books[7], lane: "now" };
    books[0] = { ...books[0], lane: "done", done: true };
    const { open, done } = nestedBreakdown([...books, item(99, { goal_ref: "other" })], "g1");
    expect(open.map((i) => i.line)).toEqual([8, 5, 2, 3, 4, 6, 7, 9, 10, 11, 12]);
    expect(done.map((i) => i.line)).toEqual([1]);
    expect(nestedTitles("Book A\n\n  Book B  \nBook C\n")).toEqual(["Book A", "Book B", "Book C"]);
  });

  it("queued nested items and queued goals stay out of the loose Someday list; other Someday tasks stay", () => {
    const items = [
      item(1, { goal_ref: "g1" }), item(2), queued(3, "2026-Q4", "g222", "Second goal"), item(4, { goal_ref: "gone" }),
      item(5, { goal_ref: "g1", lane: "next" }),
    ];
    const [row] = matrixRows({ products: [], items, entries: [], quarters: Q, linesOf: (q) => (q === "2026-Q4" ? [goal("g1")] : []), week: "2026-W50", today: "2026-12-13" });
    expect(row.someday.map((i) => i.line)).toEqual([2, 4]);   // a ref to a goal not shown keeps its task visible
    expect(row.queued.map((i) => i.line)).toEqual([3]);
    expect(row.next.map((i) => i.line)).toEqual([5]);
    expect(rowCounts(row)).toEqual({ goals: 2, next: 1, now: 0 });
  });
});

describe("no empty quarters, done hidden (B-178)", () => {
  it("a quarter shows only with an open goal (or a queued one); all-done quarters fold into Done", () => {
    const goals = { "2026-Q4": [goal("a", { done: true })], "2027-Q1": [goal("b")], "2027-Q2": [] };
    expect(shownQuarters({ goals }, Q, false)).toEqual(["2027-Q1"]);
    expect(shownQuarters({ goals, queued: [queued(1, "2027-Q3", "c111", "Later goal")] }, Q, false)).toEqual(["2027-Q1", "2027-Q3"]);
    expect(shownQuarters({ goals }, Q, true)).toEqual(Q);
    expect(doneGoals({ goals }, Q).map((d) => [d.quarter, d.goal.id])).toEqual([["2026-Q4", "a"]]);
    expect(rowCounts({ goals, next: [], now: [] }).goals).toBe(1);
  });
});

describe("Quick Capture text (B-178)", () => {
  it("adds the picked product as a #tag once, and this month in Next unless a month is typed", () => {
    expect(captureText("Read Atomic Habits", "now", "books", "2026-12-13")).toBe("Read Atomic Habits #books");
    expect(captureText("Read #Books later", "someday", "books", "2026-12-13")).toBe("Read #Books later");
    expect(captureText("Plan launch", "next", null, "2026-12-13")).toBe("Plan launch #dec");
    expect(captureText("Plan launch #jan", "next", "books", "2026-12-13")).toBe("Plan launch #jan #books");
    expect(captureText("Plan", "someday", null, "2026-12-13")).toBe("Plan");
    expect(hasMonthTag("x #Oct")).toBe(true);
    expect(hasMonthTag("x#oct and #october")).toBe(false);
  });
});
