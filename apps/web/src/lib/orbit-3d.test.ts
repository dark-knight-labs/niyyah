import { describe, expect, it } from "vitest";
import { angleAt, buildOrbit, frameMode, HOME, project, spring } from "./orbit-3d";
import { sampleItem, sampleQuarter, sampleVisuals } from "./visual-test-data";

describe("Niyyah Orbit", () => {
  it("anchors stream angles independently of wins or task count, preserving Unicode identity", () => {
    expect(angleAt(1, 4)).toBe(Math.PI / 2);
    const data = { ...sampleVisuals, wins: [{ stream: "কাজ!", day: "2026-12-09", tasks: 3, minutes: 90 }] };
    const nodes = buildOrbit(data, sampleQuarter);
    expect(buildOrbit(data, sampleQuarter)).toEqual(nodes);
    const [warm, cold] = nodes.slice(1);
    expect(Math.hypot(warm.x, warm.z)).toBeLessThan(Math.hypot(cold.x, cold.z));
    expect(warm).toMatchObject({ cold: false, wins: 3 });
    expect(cold.cold).toBe(true);
    expect(warm.id).not.toBe(cold.id);
    expect(Math.atan2(cold.z, cold.x)).toBeCloseTo(Math.PI);
  });
  it("ten days since the last win is cold even when the mass ring remembers it", () => {
    const nodes = buildOrbit(
      { ...sampleVisuals, wins: [{ stream: "কাজ!", day: "2026-11-30", tasks: 1, minutes: 30 }] },
      sampleQuarter,
    );
    expect(nodes[1]).toMatchObject({ wins: 1, cold: true });
  });
  it("bounds a busy quarter, gives the second stream a satellite and prioritizes the domino", () => {
    const items = Array.from({ length: 500 }, (_, i) => sampleItem(i, { lane: "now" }));
    items.push(sampleItem(502, { stream: "কাজ?", focus_week: sampleVisuals.week, done: true, status: "done" }));
    const nodes = buildOrbit({ ...sampleVisuals, items }, sampleQuarter);
    expect(nodes).toHaveLength(35);
    expect(nodes.some((n) => n.kind === "domino" && n.item?.id === 502)).toBe(true);
  });
  it("clips behind the near plane and centers the sun", () => {
    const cam = { ...HOME, yaw: 0, tilt: 0 };
    expect(project({ x: 1, y: 0, z: 3.9 }, cam, 600, 300)).toBeNull();
    expect(project({ x: 0, y: 0, z: 0 }, cam, 600, 300)).toMatchObject({ x: 300, y: 150 });
  });
  it("spring converges without overshoot at variable dt including tab suspension", () => {
    let value = 0,
      velocity = 0;
    for (const dt of [0.016, 0.008, 0.1, 0.03, 0.016, 3]) {
      const next = spring(value, velocity, 1, dt);
      expect(next.value).toBeGreaterThanOrEqual(value);
      expect(next.value).toBeLessThanOrEqual(1);
      ({ value, velocity } = next);
    }
    expect(value).toBeCloseTo(1, 8);
  });
  it("requires zero animation frames under reduced motion, while hidden, or without dimensions", () => {
    expect(frameMode(true, 300, 200, true, true)).toBe("draw");
    expect(frameMode(false, 300, 200, false, true)).toBe("pause");
    expect(frameMode(true, 0, 200, false, true)).toBe("pause");
    expect(frameMode(true, 300, 200, false, false)).toBe("draw");
    expect(frameMode(true, 300, 200, false, true)).toBe("animate");
  });
});
