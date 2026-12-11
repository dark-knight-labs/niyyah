import { describe, expect, it } from "vitest";

import { freeMinutes, freeSpans, nextFreeSlot } from "@/lib/capacity";
import { timeboxPatch } from "@/lib/desk";
import type { ResolvedDay } from "@/lib/routine";
import type { ItemData } from "@/lib/vault-types";

const day = (blocks: [number, number, string?][], prayers: Partial<Record<"fajr" | "dhuhr" | "asr" | "maghrib" | "isha", number>> = {}): ResolvedDay => ({
  dayType: "weekday", sunrise: 360, warnings: [],
  prayers: { fajr: 300, dhuhr: 720, asr: 930, maghrib: 1050, isha: 1140, ...prayers },
  blocks: blocks.map(([startMin, endMin, block = "work"]) => ({ block, startMin, endMin, what: "", stream: null })),
});
const ev = (start_min: number | null, end_min: number | null, all_day = false) => ({ start_min, end_min, all_day });

describe("PO-6 nextFreeSlot", () => {
  const work = day([[540, 1020]]);   // 09:00-17:00, Dhuhr 12:00, Asr 15:30

  it("starts now when the block is free, for the default 30 minutes", () => {
    expect(nextFreeSlot(work, 600, [])).toEqual({ start_min: 600, end_min: 630 });
    expect(nextFreeSlot(work, 600)).toEqual({ start_min: 600, end_min: 630 });
  });

  it("rounds the start up to the 5-minute grid and still needs the whole duration", () => {
    expect(nextFreeSlot(work, 607, [], 30)).toEqual({ start_min: 610, end_min: 640 });
    // 11:37 → 11:40; 20 minutes before Dhuhr: a 25-minute task goes after the prayer gap (12:20).
    expect(nextFreeSlot(work, 697, [], 20)).toEqual({ start_min: 700, end_min: 720 });
    expect(nextFreeSlot(work, 697, [], 25)).toEqual({ start_min: 740, end_min: 765 });
  });

  it("skips prayer gaps", () => {
    // Asr 15:30 takes 15:30-15:50: a 60-minute task at 15:00 waits until 15:50.
    expect(nextFreeSlot(work, 900, [], 60)).toEqual({ start_min: 950, end_min: 1010 });
  });

  it("skips timed events and timed tasks, ignores all-day and malformed ones", () => {
    const busy = [ev(600, 660), ev(660, 700), ev(null, null, true), ev(800, 790)];
    expect(nextFreeSlot(work, 600, busy, 15)).toEqual({ start_min: 700, end_min: 715 });
    expect(nextFreeSlot(work, 600, busy, 30)).toEqual({ start_min: 740, end_min: 770 });   // 11:40-12:00 is 20 min, then Dhuhr
  });

  it("uses a custom duration and falls back to 30 for a missing or bad one", () => {
    expect(nextFreeSlot(work, 600, [], 90)).toEqual({ start_min: 600, end_min: 690 });
    expect(nextFreeSlot(work, 600, [], 0)).toEqual({ start_min: 600, end_min: 630 });
    expect(nextFreeSlot(work, 600, [], Number.NaN)).toEqual({ start_min: 600, end_min: 630 });
    expect(nextFreeSlot(work, 600, [], 44.6)).toEqual({ start_min: 600, end_min: 645 });
  });

  it("returns null when nothing long enough is left today", () => {
    expect(nextFreeSlot(work, 1020, [])).toBeNull();                   // the block has ended
    expect(nextFreeSlot(work, 1000, [], 30)).toBeNull();               // 16:40-17:00: 20 minutes left
    expect(nextFreeSlot(work, 600, [], 600)).toBeNull();               // longer than any free stretch
    expect(nextFreeSlot(work, 600, [ev(540, 1020)])).toBeNull();       // one event fills the block
    expect(nextFreeSlot(day([[0, 360, "sleep"], [1320, 1440, "rest"]]), 0)).toBeNull();   // sleep and rest are not free time
    expect(nextFreeSlot(day([]), 600)).toBeNull();
  });

  it("never runs past midnight", () => {
    const late = day([[1380, 1500]], { isha: 1140 });
    expect(nextFreeSlot(late, 1400, [], 30)).toEqual({ start_min: 1400, end_min: 1430 });
    expect(nextFreeSlot(late, 1420, [], 30)).toBeNull();
  });

  it("agrees with freeMinutes: the spans it reads add up to the free time", () => {
    const busy = [ev(600, 660)];
    const spans = freeSpans(work, 570, busy);
    expect(spans).toEqual([[570, 600], [660, 720], [740, 930], [950, 1020]]);
    expect(spans.reduce((n, [s, e]) => n + e - s, 0)).toBe(freeMinutes(work, 570, busy));
  });
});

describe("PO-6 timeboxPatch", () => {
  const base = { status: "open", scheduled_on: "2026-12-11", day: "2026-12-11", lane: null, target_week: null, start_min: null, end_min: null, all_day: false } as Pick<ItemData, "status" | "scheduled_on" | "day" | "lane" | "target_week" | "start_min" | "end_min" | "all_day">;
  const slot = { start_min: 780, end_min: 810 };

  it("times a today item and undoes back to no time on the same day", () => {
    expect(timeboxPatch(base, slot, "2026-12-11")).toEqual({
      patch: { day: "2026-12-11", start_min: 780, end_min: 810 },
      undo: { day: "2026-12-11", start_min: null, end_min: null },
    });
  });

  it("brings an overdue item onto today, and back to its old day on undo", () => {
    expect(timeboxPatch({ ...base, scheduled_on: "2026-12-08", day: "2026-12-08" }, slot, "2026-12-11")?.undo).toEqual({ day: "2026-12-08", start_min: null, end_min: null });
  });

  it("puts an undated lane item back in its lane, a bucketed one back in its week", () => {
    expect(timeboxPatch({ ...base, scheduled_on: null, day: null, lane: "now" }, slot, "2026-12-11")?.undo).toEqual({ lane: "now" });
    expect(timeboxPatch({ ...base, scheduled_on: null, day: null, target_week: "2026-W50" }, slot, "2026-12-11")?.undo).toEqual({ target_week: "2026-W50" });
  });

  it("does nothing for a done or already timed item", () => {
    expect(timeboxPatch({ ...base, status: "done" }, slot, "2026-12-11")).toBeNull();
    expect(timeboxPatch({ ...base, start_min: 600, end_min: 630 }, slot, "2026-12-11")).toBeNull();
  });
});
