import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { attentionFlow, elapsedDays } from "./attention-sankey";
import { buildOrbit, massRadius, placeLabel, streamMass, trailPoint } from "./orbit-3d";
import { periodDelta, rhythmY, smoothArea, smoothPath } from "./rhythm";
import { sampleItem, sampleQuarter, sampleVisuals } from "./visual-test-data";

const schedule = {
  meta: { city: null, lat: null, lon: null, method: "", madhab: "", weekend_days: [], tz: "UTC" },
  errors: [],
  days: { weekday: [{ start: "09:00", end: "11:00", block: "work", stream: "কাজ!", what: "" }] },
};

describe("Attention Flow modes", () => {
  it("counts the elapsed days of the week, today included", () => {
    expect(elapsedDays("2026-12-06", "2026-12-06")).toBe(1);
    expect(elapsedDays("2026-12-06", "2026-12-10")).toBe(5);
    expect(elapsedDays("2026-12-06", "2026-12-20")).toBe(7);
  });

  it("Elapsed plan keeps only the routine of the days so far; Full week keeps all seven", () => {
    const data = { ...sampleVisuals, wins: [{ stream: "কাজ!", day: sampleVisuals.today, tasks: 2, minutes: 60 }] };
    expect(attentionFlow(data, sampleQuarter, schedule, "full").total).toBe(7 * 120);
    const elapsed = attentionFlow(data, sampleQuarter, schedule, "elapsed");
    expect(elapsed.total).toBe(5 * 120);
    expect(elapsed).toMatchObject({ mode: "elapsed", elapsed: 5 });
    const block = elapsed.left.find((n) => n.key === JSON.stringify(["block", "work"]))!;
    expect(elapsed.utilization[block.key]).toBeCloseTo(60 / 600);
  });

  it("Actual mix rescales the plan to the output total and prefers tracked minutes over estimates", () => {
    const data = {
      ...sampleVisuals,
      items: [sampleItem(1, { lane: "now", est_minutes: 300 }), sampleItem(2, { stream: "কাজ?", lane: "now", est_minutes: 100 })],
      wins: [
        { stream: "কাজ!", day: sampleVisuals.today, tasks: 1, minutes: 30, actual_minutes: 90 },
        { stream: "কাজ?", day: sampleVisuals.today, tasks: 1, minutes: 10 },
      ],
    };
    const f = attentionFlow(data, sampleQuarter, null, "actual");
    expect(f.right.find((n) => n.stream === "কাজ!")?.minutes).toBe(90);
    // Planned 400m rescaled to the 100m output (75 + 25); the 15m kaj! made beyond its share is unplanned output.
    expect(f.total - (f.left.find((n) => n.key === "extra")?.minutes ?? 0)).toBe(100);
    expect(f.left.find((n) => n.key === "extra")?.minutes).toBe(15);
    for (const n of f.left) expect(f.ribbons.filter((r) => r.from === n.key).reduce((s, r) => s + r.minutes, 0)).toBe(n.minutes);
    // Commitments (no routine): the elapsed plan is the share of the week gone.
    expect(attentionFlow(data, sampleQuarter, null, "elapsed").total).toBe(Math.round((400 * 5) / 7));
  });
});

describe("Orbit mass, live pulse and trails", () => {
  it("feeds tracked time into stream mass and marks live timers on satellites and streams", () => {
    const data = {
      ...sampleVisuals,
      items: [sampleItem(1, { lane: "now", tracked_seconds: 7200, timer_started_at: "2026-12-10T08:00:00Z" })],
      wins: [{ stream: "কাজ!", day: sampleVisuals.today, tasks: 1, minutes: 30, actual_minutes: 60 }],
    };
    expect(streamMass(data.items, data.wins, "কাজ!")).toBe(3);
    const nodes = buildOrbit(data, sampleQuarter);
    const star = nodes.find((n) => n.kind === "stream" && n.stream?.stream === "কাজ!")!;
    expect(star).toMatchObject({ live: true, mass: 3 });
    expect(nodes.find((n) => n.id === "task:1")?.live).toBe(true);
    expect(massRadius(7, 0)).toBe(7);
    expect(massRadius(7, 10_000)).toBe(13);
  });

  it("bows trails sideways between their ends and keeps labels clear of each other", () => {
    const a = { x: 0, y: 0 }, b = { x: 100, y: 0 };
    expect(trailPoint(a, b, 0)).toMatchObject({ x: 0, y: 0 });
    expect(trailPoint(a, b, 1)).toMatchObject({ x: 100, y: 0 });
    expect(Math.abs(trailPoint(a, b, 0.5).y)).toBeGreaterThan(5);
    const first = placeLabel(100, 100, 6, 40, [], 400);
    const second = placeLabel(104, 100, 6, 40, [{ ...first, w: 40 }], 400);
    expect(second.y).not.toBe(first.y);
  });
});

describe("Momentum curve", () => {
  it("draws cubic segments through the column centres, breaks at gaps and closes the area to 0%", () => {
    const d = smoothPath([0.5, 1, null, 0.2], 10, 56);
    expect(d.startsWith(`M5.0 ${rhythmY(0.5, 56).toFixed(1)} C`)).toBe(true);
    expect(d.match(/M/g)).toHaveLength(2);
    expect(smoothPath([], 10, 56)).toBe("");
    expect(smoothArea([0.5, 1], 10, 56)).toMatch(/L15\.0 54\.0 L5\.0 54\.0 Z$/);
  });

  it("compares the last 14 days of rhythm with the 14 before, in points", () => {
    const day = (n: number) => new Date(Date.UTC(2026, 11, 10 - n)).toISOString().slice(0, 10);
    const points = Array.from({ length: 28 }, (_, n) => ({ date: day(n), value: n < 14 ? 0.8 : 0.7, rest: false }));
    expect(periodDelta(points, "2026-12-10")).toMatchObject({ delta: 10 });
    expect(periodDelta(points.slice(0, 5), "2026-12-10").delta).toBeNull();
  });
});

describe("Token discipline", () => {
  it("new and edited B-166 part B components carry no hex, rgb or hsl colour literals", () => {
    const files = [
      "components/planner/one-thing-banner.tsx", "components/planner/plan-board.tsx", "components/planner/lane-board.tsx",
      "components/planner/stream-goals.tsx", "components/visuals/item-inspector.tsx", "components/visuals/niyyah-orbit.tsx",
      "components/visuals/attention-sankey.tsx", "components/visuals/backlog-treemap.tsx", "components/progress/strip-chart.tsx",
      "lib/orbit-canvas.ts", "lib/orbit-3d.ts", "lib/onething.ts", "lib/rhythm.ts", "lib/attention-sankey.ts", "lib/backlog-treemap.ts",
    ];
    for (const f of files) {
      const src = readFileSync(join(__dirname, "..", f), "utf8");
      expect(src, f).not.toMatch(/#[0-9a-fA-F]{3,8}\b(?![\w-])|\brgba?\(|\bhsla?\(/);
    }
  });
});
