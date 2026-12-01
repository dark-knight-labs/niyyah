import { describe, expect, it, vi } from "vitest";
import { overviewStreams, tickOutcome } from "@/lib/this-week";
import type { PipelineItemData, PipelinesData, QuarterStreamData } from "@/lib/vault-types";

const stream = (id: string, over: Partial<QuarterStreamData> = {}): QuarterStreamData => ({
  stream: id, name: id, color: "violet", icon: "server", slot: "", weekly: true, status: "committed", goal: "", goal_checklist: [], checkpoints: [], ...over,
} as QuarterStreamData);
const item = (lane: PipelineItemData["lane"], over: Partial<PipelineItemData> = {}): PipelineItemData => ({
  line: 1, hash: "h", text: "Task", description: "", blocked_by: [], lane, checkpoint: null, added: null, done_on: null, focus: null,
  done: false, age_days: 0, stale: false, ...over,
});
const pipelines = (items: Record<string, PipelineItemData[]>): PipelinesData => ({
  week: "2026-W49", now_limit: 3, stale_days: 14,
  streams: Object.entries(items).map(([id, rows]) => ({ ...stream(id), items: rows })) as PipelinesData["streams"],
});

describe("Overview streams", () => {
  it("lists a non-weekly stream with no quarter goal when it has an open undated Now item", () => {
    const quiet = stream("study", { weekly: false });
    expect(overviewStreams([quiet], new Set(), pipelines({ study: [item("now")] }))).toEqual([quiet]);
  });
  it("still hides a stream with no goal, no weekly goal and nothing open in Now", () => {
    const quiet = stream("study", { weekly: false });
    const none = pipelines({ study: [item("next"), item("now", { done: true }), item("backlog")] });
    expect(overviewStreams([quiet], new Set(), none)).toEqual([]);
    expect(overviewStreams([quiet], new Set(), null)).toEqual([]);
  });
  it("keeps the streams with a quarter goal or a weekly goal, and never an archived one", () => {
    const goal = stream("work", { goal: "Ship" });
    const weekly = stream("business");
    const archived = stream("old", { status: "archived", goal: "Done" });
    expect(overviewStreams([goal, weekly, archived], new Set(["business"]), null)).toEqual([goal, weekly]);
    expect(overviewStreams([archived], new Set(), pipelines({ old: [item("now")] }))).toEqual([]);
  });
});

describe("Overview Done tick", () => {
  it("returns no error and refreshes when the write succeeds", async () => {
    const refresh = vi.fn();
    expect(await tickOutcome(async () => undefined, refresh)).toBeNull();
    expect(refresh).toHaveBeenCalledTimes(1);
  });
  it("shows the server's message and still refreshes when the item is gone (deleted in another tab)", async () => {
    const refresh = vi.fn();
    expect(await tickOutcome(() => Promise.reject(new Error("Item not found")), refresh)).toBe("Item not found");
    expect(refresh).toHaveBeenCalledTimes(1);
  });
  it("falls back to a plain message for a rejection that carries none", async () => {
    expect(await tickOutcome(() => Promise.reject("boom"), () => {})).toBe("Could not mark it done");
  });
});
