import { describe, expect, it } from "vitest";
import {
  boardColumns, dominoFirst, goalProduct, goalProgress, matchesProduct, productCounts, productOf, productSections, quickAdd, smallDominoes,
  somedayNotes,
} from "./onething";
import type { NotebookEntryData, PipelineItemData, ProductData } from "./vault-types";

const products: ProductData[] = [
  { id: 2, block: "kahf", slug: "firmware", name: "Firmware", position: 1, tasks: 0, goals: 0 },
  { id: 1, block: "kahf", slug: "router-app", name: "Router app", position: 0, tasks: 0, goals: 0 },
];
const item = (line: number, extra: Partial<PipelineItemData> = {}): PipelineItemData => ({
  line, hash: "", text: "Task " + line, description: "", blocked_by: [], lane: "now", checkpoint: null, added: null, done_on: null,
  focus: null, products: [], done: false, age_days: 0, stale: false, goal_ref: null, ...extra,
});
const all = { products, product: "all" as const, goal: null, label: "all", today: "2026-12-10" };

describe("ONE Thing Plan", () => {
  it("files an item under its first known product tag (case and spacing folded), else unassigned", () => {
    expect(productOf(item(1, { products: ["misc", "Router App"] }), products)).toBe("router-app");
    expect(productOf(item(2, { products: ["misc"] }), products)).toBeNull();
    expect(matchesProduct(null, "none")).toBe(true);
    expect(matchesProduct("firmware", "none")).toBe(false);
    expect(matchesProduct("firmware", "all")).toBe(true);
  });

  it("splits a stream into Now, Next and Someday after the product and goal filters, Done left out", () => {
    const items = [
      item(1, { lane: "now", products: ["firmware"], goal_ref: "g1" }),
      item(2, { lane: "next", products: ["router-app"] }),
      item(3, { lane: "backlog" }),
      item(4, { lane: "done", done: true, products: ["firmware"] }),
      item(5, { lane: "next", products: ["firmware"] }),
    ];
    const cols = boardColumns(items, all);
    expect([cols.now, cols.next, cols.someday].map((c) => c.map((i) => i.line))).toEqual([[1], [2, 5], [3]]);
    const firm = boardColumns(items, { ...all, product: "firmware" });
    expect([firm.now, firm.next, firm.someday].map((c) => c.map((i) => i.line))).toEqual([[1], [5], []]);
    expect(boardColumns(items, { ...all, product: "none" }).someday.map((i) => i.line)).toEqual([3]);
    expect(boardColumns(items, { ...all, goal: "g1" }).now.map((i) => i.line)).toEqual([1]);
    expect(productCounts(items, products)).toEqual({ all: 4, none: 1, firmware: 2, "router-app": 1 });
  });

  it("puts this week's small domino first in Now and lists every stream's domino, open ones first", () => {
    const now = [item(1), item(2, { focus: "2026-W50" }), item(3, { focus: "2026-W49" })];
    expect(dominoFirst(now, "2026-W50").map((i) => i.line)).toEqual([2, 1, 3]);
    const pipelines = {
      week: "2026-W50",
      streams: [
        { stream: "a", items: [item(10, { focus: "2026-W50", done: true, lane: "done" })] },
        { stream: "b", items: [item(20, { focus: "2026-W50" }), item(21)] },
        { stream: "hidden", items: [item(30, { focus: "2026-W50" })] },
      ],
    } as Parameters<typeof smallDominoes>[0];
    expect(smallDominoes(pipelines, ["a", "b"]).map((d) => [d.stream, d.item.line])).toEqual([["b", 20], ["a", 10]]);
  });

  it("counts goal progress and drops a goal's product that no longer exists", () => {
    expect(goalProgress([{ done: true }, { done: false }, { done: true }])).toEqual({ done: 2, total: 3, pct: 67 });
    expect(goalProgress([])).toEqual({ done: 0, total: 0, pct: 0 });
    expect(goalProduct({ product: "firmware" }, products)).toBe("firmware");
    expect(goalProduct({ product: "gone" }, products)).toBeNull();
  });

  it("an inline add writes the column's lane in the stream with the picked product, never All or Unassigned", () => {
    expect(quickAdd("kahf", "someday", "firmware", "  Flash dev  ", products)).toEqual({ text: "Flash dev", lane: "backlog", stream: "kahf", products: ["firmware"] });
    expect(quickAdd("kahf", "now", "all", "x", products)).toEqual({ text: "x", lane: "now", stream: "kahf" });
    expect(quickAdd("kahf", "next", "none", "x", products)).toEqual({ text: "x", lane: "next", stream: "kahf" });
    expect(quickAdd("kahf", "next", "ghost", "x", products)).toEqual({ text: "x", lane: "next", stream: "kahf" });
  });

  it("orders product sections by position and ends with Unassigned; blockers stay above the notes", () => {
    expect(productSections(products).map((p) => p.slug)).toEqual(["router-app", "firmware", "none"]);
    const e = (kind: NotebookEntryData["kind"], open: boolean | null, title: string): NotebookEntryData =>
      ({ line: 0, id: title, hash: "", kind, title, date: null, body: "", open, url: null });
    const { blockers, notes } = somedayNotes([e("idea", null, "i"), e("blocker", true, "b1"), e("blocker", false, "b2")]);
    expect(blockers.map((x) => x.title)).toEqual(["b1"]);
    expect(notes.map((x) => x.title)).toEqual(["i", "b2"]);
  });
});
