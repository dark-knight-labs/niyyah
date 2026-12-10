import { expect, it } from "vitest";
import { attentionFlow } from "./attention-sankey";
import { sampleItem, sampleQuarter, sampleVisuals } from "./visual-test-data";

it("conserves every source and sink across drift, excess and Unicode names", () => {
  const data = {
    ...sampleVisuals,
    items: [
      sampleItem(1, { target_week: sampleVisuals.week, est_minutes: 60 }),
      sampleItem(2, { stream: "কাজ?", lane: "now" }),
    ],
    wins: [
      { stream: "কাজ!", day: sampleVisuals.today, tasks: 1, minutes: 44 },
      { stream: "কাজ?", day: sampleVisuals.today, tasks: 2, minutes: 65 },
      { stream: null, day: "2026-12-01", tasks: 4, minutes: 400 },
    ],
  };
  const f = attentionFlow(data, sampleQuarter, null);
  expect(f.total).toBe(125);
  for (const n of f.left) expect(f.ribbons.filter((r) => r.from === n.key).reduce((s, r) => s + r.minutes, 0)).toBe(n.minutes);
  for (const n of f.right) expect(f.ribbons.filter((r) => r.to === n.key).reduce((s, r) => s + r.minutes, 0)).toBe(n.minutes);
  expect(f.right.find((n) => n.key === "drift")?.minutes).toBe(16);
  expect(f.left.find((n) => n.key === "extra")?.minutes).toBe(35);
  expect(new Set(f.right.map((n) => n.key)).size).toBe(3);
});
it("resolves an overnight routine without coordinates, attributing check and vote without inventing minutes", () => {
  const data = {
    ...sampleVisuals,
    checks: [{ day: sampleVisuals.today, block: "work", stream: null }],
    votes: [{ day: sampleVisuals.today, block: "work", stars: 2 }],
  };
  const f = attentionFlow(data, sampleQuarter, {
    meta: { city: null, lat: null, lon: null, method: "", madhab: "", weekend_days: [], tz: "UTC" },
    errors: [],
    days: { weekday: [{ start: "23:45", end: "00:15", block: "work", stream: "কাজ!", what: "" }] },
  });
  expect(f.total).toBe(7 * 30);
  expect(f.right.find((n) => n.stream === "কাজ!")).toMatchObject({ minutes: 0, checks: 1, stars: 2 });
});
it("empty account has a zero total and no ribbons", () => {
  expect(attentionFlow(sampleVisuals, sampleQuarter, null)).toMatchObject({ total: 0, left: [], right: [], ribbons: [] });
});
