import { expect, it } from "vitest";
import { backlogTree, squarify, staleBadge } from "./backlog-treemap";
import { sampleItem, sampleQuarter, sampleVisuals } from "./visual-test-data";
const today = sampleVisuals.today;
it("counts each open task once through stream, product/lane and task levels", () => {
  const rows = [
    sampleItem(1, { products: ["বাংলা!", "More"], est_minutes: 55 }),
    sampleItem(2, { stream: null, target_week: sampleVisuals.week }),
    sampleItem(3, { archived_at: today }),
    sampleItem(4, { done: true }),
    sampleItem(5, { status: "skipped" }),
  ];
  const root = backlogTree(rows, sampleQuarter, today);
  expect(root.value).toBe(85);
  expect(root.children).toHaveLength(2);
  const product = root.children[0].children[0];
  expect(product.label).toBe("#বাংলা!");
  expect(product.children[0].items).toEqual([rows[0]]);
  expect(root.children[1].label).toBe("General");
  expect(root.children[1].children[0].label).toBe("This Week");
});
it("flags older than 14d or two rollovers and tolerates unknown age", () => {
  expect(staleBadge(sampleItem(1, { added_on: "2026-11-26" }), today)).toBeNull();
  expect(staleBadge(sampleItem(1, { added_on: "2026-11-22" }), today)).toBe("stale 18d");
  expect(staleBadge(sampleItem(1, { rollover_count: 3 }), today)).toBe("rolled 3×");
  expect(staleBadge(sampleItem(1), today)).toBeNull();
});
it.each([
  [320, 570],
  [900, 240],
  [40, 40],
])("tiles cover %i × %i proportionately without overlap", (w, h) => {
  const rows = Array.from({ length: 84 }, (_, i) => sampleItem(i, { est_minutes: i % 9 === 0 ? 1440 : i + 1 }));
  const leaves = backlogTree(rows, sampleQuarter, today).children[0].children[0];
  const rects = squarify(leaves.children, w, h);
  for (const [i, a] of rects.entries()) {
    expect((a.w * a.h) / (w * h)).toBeCloseTo(a.tile.value / leaves.value, 8);
    expect(a.x + a.w).toBeLessThanOrEqual(w + 1e-7);
    expect(a.y + a.h).toBeLessThanOrEqual(h + 1e-7);
    for (const b of rects.slice(i + 1))
      expect(
        Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x) < 1e-7 ||
          Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y) < 1e-7,
      ).toBe(true);
  }
});
