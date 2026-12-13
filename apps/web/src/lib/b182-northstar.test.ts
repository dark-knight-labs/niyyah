import { describe, expect, it } from "vitest";
import { IDENTITY_COLORS, isIdentityColor, reorderIds, roleAccentColor, streamTelemetry } from "./onething";
import type { PipelineItemData, QuarterStreamData } from "./vault-types";

const item = (line: number, lane: PipelineItemData["lane"], done = false): PipelineItemData => ({
  line, hash: `h${line}`, text: `Task ${line}`, description: "", blocked_by: [], lane, checkpoint: null, added: null,
  done_on: null, focus: null, products: [], done, age_days: 0, stale: false, goal_ref: null,
});

const qStream = (stream: string, goals: boolean[], status = "active"): QuarterStreamData => ({
  stream, name: stream, color: "emerald", icon: "moon", slot: "", weekly: true, status, goal: "",
  goal_checklist: goals.map((done, i) => ({ id: `g${i}`, text: `Goal ${i}`, done })),
  checkpoints: [],
});

describe("B-182 North Star & Identity Cascade helpers", () => {
  it("recognizes every theme-safe identity color token and fits Persona.color String(7)", () => {
    for (const key of IDENTITY_COLORS) {
      expect(key.length).toBeLessThanOrEqual(7);
      expect(isIdentityColor(key)).toBe(true);
    }
    expect(isIdentityColor("auto")).toBe(false);
    expect(isIdentityColor("#e11d48")).toBe(false);
    expect(isIdentityColor(null)).toBe(false);
  });

  it("roleAccentColor resolves strictly to CSS variables with explicit > linked stream > theme accent priority", () => {
    expect(roleAccentColor("amber", "var(--stream-emerald)")).toBe("var(--stream-amber)");
    expect(roleAccentColor("auto", "var(--stream-emerald)")).toBe("var(--stream-emerald)");
    expect(roleAccentColor("#e11d48", "var(--stream-cyan)")).toBe("var(--stream-cyan)");
    expect(roleAccentColor("#e11d48", undefined)).toBe("var(--accent)");
    expect(roleAccentColor(null, null)).toBe("var(--accent)");
  });

  it("reorderIds swaps neighbors and returns null at boundaries or missing ids", () => {
    expect(reorderIds([10, 20, 30], 20, "up")).toEqual([20, 10, 30]);
    expect(reorderIds([10, 20, 30], 20, "down")).toEqual([10, 30, 20]);
    expect(reorderIds([10, 20, 30], 10, "up")).toBeNull();
    expect(reorderIds([10, 20, 30], 30, "down")).toBeNull();
    expect(reorderIds([10, 20, 30], 99, "up")).toBeNull();
  });

  it("streamTelemetry aggregates live quarter goals and active Now/Next counts for a linked stream", () => {
    const quarter = { streams: [qStream("soul", [true, true, false, false]), qStream("old", [true], "archived")] };
    const pipelines = {
      streams: [
        {
          stream: "soul", products: [], quarter_goals: [],
          items: [item(1, "now"), item(2, "next"), item(3, "next"), item(4, "backlog"), item(5, "done", true)],
        },
      ],
    };
    expect(streamTelemetry("soul", quarter, pipelines)).toEqual({
      goalsDone: 2, goalsTotal: 4, goalsPct: 50, nowCount: 1, nextCount: 2, openCount: 4,
    });
    expect(streamTelemetry("old", quarter, pipelines)).toBeNull();
    expect(streamTelemetry(null, quarter, pipelines)).toBeNull();
  });
});
