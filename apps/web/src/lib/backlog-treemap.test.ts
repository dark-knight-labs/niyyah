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
it("PO-7: buckets a product tag case-insensitively: #router and #Router make one tile, labelled with the first casing", () => {
  const rows = [
    sampleItem(1, { products: ["router"], est_minutes: 30 }),
    sampleItem(2, { products: ["Router"], est_minutes: 45 }),
    sampleItem(3, { products: ["ROUTER", "dns"], est_minutes: 15 }),
    sampleItem(4, { products: ["dns"], est_minutes: 10 }),
  ];
  const stream = backlogTree(rows, sampleQuarter, today).children[0];
  expect(stream.children.map((t) => t.label)).toEqual(["#router", "#dns"]);
  const router = stream.children[0];
  expect(router.value).toBe(90);
  expect(router.children.map((t) => t.key)).toEqual(["task:1", "task:2", "task:3"]);
  // Another stream's #Router stays its own tile: case folds, streams do not.
  const other = backlogTree([...rows, sampleItem(5, { stream: null, products: ["Router"] })], sampleQuarter, today);
  expect(other.children[1].children.map((t) => t.label)).toEqual(["#Router"]);
});
it("flags 14d or older (as Plan does) or two rollovers and tolerates unknown age", () => {
  expect(staleBadge(sampleItem(1, { added_on: "2026-11-27" }), today)).toBeNull();
  expect(staleBadge(sampleItem(1, { added_on: "2026-11-26" }), today)).toBe("stale 14d");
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

const tiles = (values: number[]) =>
  values.map((value, i) => ({ key: "t" + i, label: "t" + i, value, stale: 0, color: "", items: [], children: [] }));
it("lays out nothing for no tiles and the whole plate for one", () => {
  expect(squarify([], 300, 200)).toEqual([]);
  expect(squarify(tiles([5]), 300, 200)).toMatchObject([{ x: 0, y: 0, w: 300, h: 200 }]);
});
it.each([
  [[1e16, 1, 1]],
  [[1e300, 1e-300, 1]],
  [[Number.MAX_VALUE / 4, 1, 1, 1]],
])("keeps every rect finite, non-negative and on the plate for %j", (values) => {
  for (const [w, h] of [
    [640, 355],
    [300, 640],
  ])
    for (const r of squarify(tiles(values), w, h)) {
      for (const n of [r.x, r.y, r.w, r.h]) expect(Number.isFinite(n) && n >= 0).toBe(true);
      expect(r.x + r.w).toBeLessThanOrEqual(w + 1e-7);
      expect(r.y + r.h).toBeLessThanOrEqual(h + 1e-7);
    }
});
