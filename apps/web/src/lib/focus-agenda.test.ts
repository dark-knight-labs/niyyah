import { describe, expect, it } from "vitest";
import { focusAgenda } from "./focus-agenda";
import type { ItemData, PipelinesData, QuarterStreamData } from "./vault-types";

const today = "2026-12-11", week = "2026-W50";
const days = ["2026-12-10", today, "2026-12-12"];
const streams = ["studio", "home"].map(stream => ({ stream, name: stream, color: "slate", status: "active" } as QuarterStreamData));
const pipelines = { streams: [{ stream: "studio", items: [{ line: 2, focus: week }], products: [
  { slug: "desk", name: "Desk", position: 1 }, { slug: "mobile-app", name: "Mobile App", position: 0 },
] }] } as PipelinesData;

function task(id: number, fields: Partial<ItemData> = {}): ItemData {
  return { kind: "task", id, key: null, day: today, scheduled_on: today, title: String(id), status: "open", done: false, weight: 0,
    stream: "studio", products: [], description: "", checklist: [], all_day: true, start_min: null, end_min: null, ...fields };
}
const group = (items: ItemData[]) => focusAgenda(items, streams, pipelines, today, week, days, new Set());

describe("Focus weekly agenda", () => {
  it("keeps stream and product order, files each task once, and retains secondary tags", () => {
    const groups = group([task(4, { stream: null }), task(3, { stream: "home" }), task(2, { products: ["notes"] }),
      task(1, { products: ["Desk", "Mobile App", "notes"] }), task(5, { products: ["Mobile App"] }), task(1, { products: ["Desk", "Mobile App", "notes"] })]);
    expect(groups.map(s => s.id)).toEqual(["studio", "home", null]);
    expect(groups[0].products.map(p => [p.name, p.entries.map(e => e.item.id)])).toEqual([["Mobile App", [5]], ["Desk", [1]], ["Unassigned", [2]]]);
    expect(groups[0].products[1].entries[0].item.products).toEqual(["Desk", "Mobile App", "notes"]);
  });

  it("includes today, weekly buckets, scheduled days and Now, with the current Small Domino first", () => {
    const loose = { day: null, scheduled_on: null };
    const groups = group([task(1), task(2, { ...loose, lane: "now" }), task(3, { ...loose, target_week: week }),
      task(4, { day: days[2], scheduled_on: days[2] }), task(5, { ...loose, target_week: "2026-W49" }),
      task(6, { ...loose, lane: "backlog" }), task(7, { archived_at: today }), task(8, { kind: "event" })]);
    const entries = groups[0].products[0].entries;
    expect(entries.map(e => e.item.id)).toEqual([2, 1, 3, 4]);
    expect(entries.filter(e => e.domino).map(e => e.item.id)).toEqual([2]);
  });

  it("preserves overdue and due-today markers, with none on a finished task", () => {
    const groups = group([task(1, { due_on: days[0] }), task(2, { due_on: today }), task(3, { due_on: days[0], done: true, status: "done" })]);
    const entries = groups[0].products[0].entries;
    expect(entries.find(e => e.item.id === 1)?.due?.overdue).toBe(true);
    expect(entries.find(e => e.item.id === 2)?.due?.label).toBe("Due today");
    expect(entries.find(e => e.item.id === 3)?.due).toBeNull();
  });
});
