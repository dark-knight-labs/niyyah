import { describe, expect, it } from "vitest";
import { groupByMonth, matrixQuarters, matrixRows, monthTag, parseMonthPrefix, quarterTag, rowCounts, rowProducts, shownQuarters } from "./onething-matrix";
import type { ChecklistItemData, NotebookEntryData, PipelineItemData, ProductData } from "./vault-types";

const products: ProductData[] = [
  { id: 2, block: "kahf", slug: "router", name: "ROUTER", position: 1, tasks: 0, goals: 0 },
  { id: 1, block: "kahf", slug: "internet", name: "INTERNET", position: 0, tasks: 0, goals: 0 },
];
const item = (line: number, extra: Partial<PipelineItemData> = {}): PipelineItemData => ({
  line, hash: "", text: "Task " + line, description: "", blocked_by: [], lane: "next", checkpoint: null, added: null, done_on: null,
  focus: null, products: [], done: false, age_days: 0, stale: false, goal_ref: null, ...extra,
});
const note = (line: number, extra: Partial<NotebookEntryData> = {}): NotebookEntryData => ({
  line, id: `n${line}`, hash: "", kind: "idea", title: "Note " + line, date: null, body: "", open: null, url: null, ...extra,
});
const goal = (id: string, product?: string): ChecklistItemData => ({ id, text: "Goal " + id, done: false, ...(product ? { product } : {}) });
const Q = ["2026-Q4", "2027-Q1", "2027-Q2", "2027-Q3", "2027-Q4"];

describe("ONE Thing Matrix", () => {
  it("stacks the current quarter and the next four (26'Q4 -> 27'Q4), plus any later listed quarter", () => {
    expect(matrixQuarters("2026-Q4")).toEqual(Q);
    expect(matrixQuarters("2026-Q4", ["2026-Q3", "2028-Q2", "2027-Q1"])).toEqual([...Q, "2028-Q2"]);
    expect(Q.map(quarterTag)).toEqual(["26'Q4", "27'Q1", "27'Q2", "27'Q3", "27'Q4"]);
    expect(monthTag("2026-12")).toBe("DEC");
  });

  it("parses an optional 'MON - text' prefix into the next such month, this month included", () => {
    expect(parseMonthPrefix("DEC - a b c", "2026-12-10")).toEqual({ month: "2026-12", text: "a b c" });
    expect(parseMonthPrefix("jan: plan Q1 ", "2026-12-10")).toEqual({ month: "2027-01", text: "plan Q1" });
    expect(parseMonthPrefix("Nov — late recap", "2026-12-10")).toEqual({ month: "2027-11", text: "late recap" });
    expect(parseMonthPrefix("Mar-ship", "2026-02-01")).toEqual({ month: "2026-03", text: "ship" });
    expect(parseMonthPrefix("  plain next step ", "2026-12-10")).toEqual({ month: null, text: "plain next step" });
    expect(parseMonthPrefix("Fix - the bug", "2026-12-10")).toEqual({ month: null, text: "Fix - the bug" });   // not a month
  });

  it("groups Next by month milestone in order, then Backlog, keeping lane order", () => {
    const g = groupByMonth([item(1, { label_month: "2027-01" }), item(2), item(3, { label_month: "2026-12" }), item(4, { label_date: "2026-12-24" })]);
    expect(g.map((x) => x.tag)).toEqual(["DEC", "JAN", "Backlog"]);
    expect(g[0].items.map((i) => i.line)).toEqual([3, 4]);
  });

  it("a stream with no products is one row holding everything, blockers included", () => {
    const rows = matrixRows({
      products: [], items: [item(1), item(2, { lane: "now" }), item(3, { lane: "backlog" }), item(4, { lane: "done" })],
      entries: [note(1, { kind: "blocker", open: true }), note(2)], quarters: Q, linesOf: (q) => (q === "2027-Q1" ? [goal("a")] : []), week: "2026-W50", today: "2026-12-10",
    });
    expect(rows).toHaveLength(1);
    expect(rows[0].slug).toBeNull();
    expect([rows[0].next.length, rows[0].now.length, rows[0].someday.length, rows[0].blockers.length, rows[0].notes.length]).toEqual([1, 1, 1, 1, 1]);
    expect(rows[0].goals["2027-Q1"].map((g) => g.id)).toEqual(["a"]);
    expect(shownQuarters(rows[0], Q, false)).toEqual(["2027-Q1"]); // B-167: empty quarters are hidden by default, the current one too
    expect(shownQuarters(rows[0], Q, true)).toEqual(Q);
  });

  it("a stream with products is one aligned row per product in order, Unassigned only when stream-level work exists", () => {
    const base = {
      products, entries: [] as NotebookEntryData[], quarters: Q, week: "2026-W50", today: "2026-12-10",
      linesOf: (q: string) => (q === "2026-Q4" ? [goal("i", "internet"), goal("r", "router")] : q === "2027-Q2" ? [goal("i2", "internet")] : []),
    };
    const items = [item(1, { products: ["internet"] }), item(2, { lane: "now", products: ["Router"] }), item(3, { lane: "now", products: ["router"], focus: "2026-W50" })];
    const rows = matrixRows({ ...base, items });
    expect(rows.map((r) => r.name)).toEqual(["INTERNET", "ROUTER"]);
    expect(rowCounts(rows[0])).toEqual({ goals: 2, next: 1, now: 0 });
    expect(rows[1].now.map((i) => i.line)).toEqual([3, 2]);   // the small domino leads Now
    expect(rowProducts(rows[1], products)).toEqual(["router"]);
    // stream-level work (a loose item, a goal with no product, a note) brings the Unassigned row
    const loose = matrixRows({ ...base, items: [...items, item(9)] });
    expect(loose.map((r) => r.slug)).toEqual(["internet", "router", "none"]);
    expect(loose[2].next.map((i) => i.line)).toEqual([9]);
    expect(rowProducts(loose[2], products)).toEqual([]);
    expect(matrixRows({ ...base, items, entries: [note(5)] }).map((r) => r.slug)).toEqual(["internet", "router", "none"]);
    expect(matrixRows({ ...base, items, keepUnassigned: true }).map((r) => r.slug)).toEqual(["internet", "router", "none"]);
  });
});
