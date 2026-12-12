import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { freeMinutes, itemMinutes, reliefCandidates, vessel, vesselAmount } from "@/lib/capacity";
import { buildMatrix, cellCapture, GENERAL, matrixDay, routineOwners } from "@/lib/domino-matrix";
import { columns } from "@/lib/progress";
import { columnAlignment, columnRhythm, latestRhythm, rhythmPath, rhythmY } from "@/lib/rhythm";
import type { ResolvedDay, VaultScheduleData } from "@/lib/routine";
import type { AlignmentPoint, ItemData, RhythmPoint } from "@/lib/vault-types";
import { weekDates, weekLabel } from "@/lib/weekly";

let id = 1;
function task(over: Partial<ItemData> = {}): ItemData {
  return {
    kind: "task", id: id++, key: null, day: "2026-12-10", title: "t", status: "open", done: false, weight: 0, stream: null, products: [], description: "",
    checklist: [], all_day: true, start_min: null, end_min: null, scheduled_on: "2026-12-10", lane: null, ...over,
  };
}

const day = (blocks: [number, number, string?][], prayers: Partial<Record<"fajr" | "dhuhr" | "asr" | "maghrib" | "isha", number>> = {}): ResolvedDay => ({
  dayType: "weekday", sunrise: 360, warnings: [],
  prayers: { fajr: 300, dhuhr: 720, asr: 930, maghrib: 1050, isha: 1140, ...prayers },
  blocks: blocks.map(([startMin, endMin, block = "work"]) => ({ block, startMin, endMin, what: "", stream: null })),
});

describe("week labels (rules.week_for)", () => {
  it("names a Sunday-start week by the ISO week of its Tuesday", () => {
    // Thu 10 Dec 2026: the Sunday week runs 6-12 Dec, its Tuesday is 8 Dec = ISO W50.
    expect(weekLabel("2026-12-10", 6)).toBe("2026-W50");
    expect(weekDates("2026-12-10", 6)).toEqual(["2026-12-06", "2026-12-07", "2026-12-08", "2026-12-09", "2026-12-10", "2026-12-11", "2026-12-12"]);
    expect(weekDates("2026-12-10", 0)[0]).toBe("2026-12-07");
  });

  it("crosses the year like the API: Sat 2 Jan 2027 sits in the week of Tue 29 Dec 2026 (W53)", () => {
    expect(weekLabel("2027-01-02", 6)).toBe("2026-W53");
    expect(weekLabel("2027-01-04", 0)).toBe("2027-W01");
  });
});

describe("capacity vessel", () => {
  it("free time is the blocks after now minus prayer gaps and timed events, rest blocks left out", () => {
    const d = day([[540, 720], [780, 900], [0, 300, "sleep"]], { dhuhr: 720 });
    expect(freeMinutes(d, 600)).toBe(120 + 120);              // 10:00-12:00 and 13:00-15:00
    expect(freeMinutes(d, 600, [{ start_min: 660, end_min: 690, all_day: false }, { start_min: null, end_min: null, all_day: true }])).toBe(210);
    expect(freeMinutes(day([[700, 760]], { dhuhr: 720 }), 0)).toBe(40);   // a 20-minute prayer gap inside a block
    expect(freeMinutes(d, 600, [{ start_min: 690, end_min: 660, all_day: false }])).toBe(240);   // an inverted event cuts nothing
  });

  it("weighs items by est_minutes, then the legacy note, then 30", () => {
    expect(itemMinutes(task({ est_minutes: 45 }))).toBe(45);
    expect(itemMinutes(task({ description: "~1h30m estimate" }))).toBe(90);
    expect(itemMinutes(task())).toBe(30);
  });

  it("scales by mode and reads calm / deep / over at 85% and 100%", () => {
    const d = day([[600, 720]]);                               // 120 min free from 10:00
    const items = [task({ est_minutes: 60 }), task({ est_minutes: 30 })];
    expect(vessel(items, { day: d, nowMin: 600 })).toMatchObject({ kind: "minutes", capacity: 120, load: 90, state: "calm", over: 0 });
    expect(vessel(items, { day: d, nowMin: 600, mode: "compressed" })).toMatchObject({ capacity: 72, state: "over", over: 18 });
    expect(vessel([task({ est_minutes: 105 })], { day: d, nowMin: 600 }).state).toBe("deep");
    const off = vessel(items, { day: d, nowMin: 600, mode: "off" });
    expect(off.capacity).toBe(0);
    expect(off.ratio).toBe(Infinity);
  });

  it("PO-3: rests (calm, nothing over, no relief) when a scheduled day has no work time left, and still overflows inside a block", () => {
    const items = [task({ est_minutes: 120 }), task({ est_minutes: 120 })];      // 4h planned
    // Weekend afternoon: the only work block (09:00-10:30) is over.
    const left = vessel(items, { day: day([[540, 630], [0, 300, "sleep"]]), nowMin: 13 * 60 });
    expect(left).toMatchObject({ kind: "minutes", capacity: 0, load: 240, state: "rest", rest: "none-left", over: 0 });
    expect(reliefCandidates(items, left)).toEqual([]);
    // A template with no work block at all, and an Off mode on a day that still has blocks.
    expect(vessel(items, { day: day([[0, 300, "sleep"]]), nowMin: 600 })).toMatchObject({ state: "rest", rest: "none-today", over: 0 });
    expect(vessel(items, { day: day([[600, 720]]), nowMin: 600, mode: "off" })).toMatchObject({ state: "rest", rest: "off", over: 0 });
    // Partial: one hour of block left against 4h is a real overflow, red as before.
    expect(vessel(items, { day: day([[540, 840]]), nowMin: 780 })).toMatchObject({ capacity: 60, state: "over", over: 180, rest: null });
    // Nothing planned and no block left: rest with nothing in it.
    expect(vessel([], { day: day([[540, 630]]), nowMin: 700 })).toMatchObject({ state: "rest", load: 0, over: 0 });
  });

  it("falls back to a five-item unit vessel without a schedule", () => {
    const v = vessel(Array.from({ length: 6 }, () => task()), { day: null, nowMin: 600 });
    expect(v).toMatchObject({ kind: "units", capacity: 5, load: 6, state: "over", over: 1 });
    expect(v.slices.map((s) => s.start)).toEqual([0, 1, 2, 3, 4, 5]);
    expect(vesselAmount(1, "units")).toBe("1 item");
    expect(vesselAmount(75, "minutes")).toBe("1h 15m");
    expect(vessel([task()], { day: null, nowMin: 600, mode: "minimal" }).capacity).toBe(2);   // the mode shrinks the fallback too
    expect(vessel([task()], { day: null, nowMin: 600, mode: "off" })).toMatchObject({ capacity: 0, state: "over" });
  });

  it("relief triage picks the lightest-weight, longest items until the overflow is covered", () => {
    const heavy = task({ weight: 3, est_minutes: 60 }), light = task({ weight: 0, est_minutes: 20 }), lightLong = task({ weight: 0, est_minutes: 50 }), mid = task({ weight: 1, est_minutes: 30 });
    const items = [heavy, light, lightLong, mid];
    const v = vessel(items, { day: day([[600, 720]]), nowMin: 600 });     // 160 against 120: 40 over
    expect(v.over).toBe(40);
    expect(reliefCandidates(items, v)).toEqual([lightLong.id]);
    const v2 = vessel([...items, task({ weight: 2, est_minutes: 60 })], { day: day([[600, 720]]), nowMin: 600 });   // 100 over
    expect(reliefCandidates([...items], { ...v2 })).toEqual([lightLong.id, light.id, mid.id]);
    expect(reliefCandidates(items, vessel([], { day: day([[600, 720]]), nowMin: 600 }))).toEqual([]);
  });
});

describe("7-day domino matrix", () => {
  const dates = weekDates("2026-12-10", 6);
  const schedule = {
    meta: { weekend_days: ["fri", "sat"] }, errors: [],
    days: { weekday: [{ block: "ot", start: "08:00", end: "16:00", what: "", stream: "studio" }], weekend: [{ block: "x", start: "09:00", end: "10:00", what: "", stream: "shop" }] },
  } as unknown as VaultScheduleData;
  const streams = [{ id: "studio", label: "Studio", color: "violet", domino: { text: "Wire the router", done: false } }, { id: "shop", label: "Shop", color: "fuchsia" }];

  it("places done items on their done day, open ones on their scheduled day, bucket items at the row end", () => {
    expect(matrixDay(task({ done: true, status: "done", done_on: "2026-12-09", scheduled_on: "2026-12-07" }))).toBe("2026-12-09");
    expect(matrixDay(task({ scheduled_on: null, day: null, target_week: "2026-W50" }))).toBeNull();
    const items = [
      task({ stream: "studio", done: true, status: "done", done_on: "2026-12-08" }),
      task({ stream: "studio", scheduled_on: "2026-12-10" }),
      task({ stream: "studio", scheduled_on: "2026-12-10" }),
      task({ stream: null, scheduled_on: null, day: null, target_week: "2026-W50" }),
      task({ stream: "gone", scheduled_on: "2026-12-11" }),
      task({ stream: "studio", status: "skipped", scheduled_on: "2026-12-10" }),
    ];
    const rows = buildMatrix(dates, items, streams, schedule, "2026-12-10");
    expect(rows.map((r) => r.id)).toEqual(["studio", "shop", GENERAL]);
    const studio = rows[0];
    expect(studio.domino?.text).toBe("Wire the router");
    expect(studio.cells.find((c) => c.day === "2026-12-08")).toMatchObject({ done: 1, open: 0, routine: true });
    expect(studio.cells.find((c) => c.day === "2026-12-10")).toMatchObject({ done: 0, open: 2, today: true });
    expect(studio.cells.find((c) => c.day === "2026-12-11")?.routine).toBe(false);   // Friday: the weekend schedule
    expect(rows[1].cells.find((c) => c.day === "2026-12-11")?.routine).toBe(true);
    const general = rows[2];
    expect(general.bucket).toBe(1);
    expect(general.cells.find((c) => c.day === "2026-12-11")?.open).toBe(1);   // an unknown stream falls into General
  });

  it("hides an empty General row and names the cell's capture", () => {
    expect(buildMatrix(dates, [], streams, null, "2026-12-10").map((r) => r.id)).toEqual(["studio", "shop"]);
    expect(routineOwners(null, dates).get(dates[0])?.size).toBe(0);
    expect(cellCapture({ id: "studio" }, "2026-12-10", "2026-12-10")).toBe("@studio today");
    expect(cellCapture({ id: "studio" }, "2026-12-11", "2026-12-10")).toBe("@studio fri");
    expect(cellCapture({ id: GENERAL }, "2026-12-12", "2026-12-10")).toBe("sat");
  });
});

describe("14-day rhythm strip", () => {
  const dates = Array.from({ length: 4 }, (_, i) => `2026-12-0${i + 1}`);
  const cols = columns(dates);
  const r = (date: string, value: number | null, rest = false): RhythmPoint => ({ date, value, rest });

  it("folds daily rhythm and alignment into columns", () => {
    const rhythm = new Map([r(dates[0], null), r(dates[1], 0.5), r(dates[2], 1, true), r(dates[3], 0.8)].map((p) => [p.date, p]));
    expect(columnRhythm(cols, rhythm)).toEqual([null, 0.5, 1, 0.8]);
    const a = (date: string, completed: number, aligned: number): AlignmentPoint => ({ date, completed, aligned, share: aligned / completed });
    const align = new Map([a(dates[1], 4, 3), a(dates[3], 2, 0)].map((p) => [p.date, p]));
    expect(columnAlignment(cols, align)).toEqual([null, 0.75, null, 0]);
    const week = [{ dates, label: "w", end: dates[3] }];
    expect(columnRhythm(week, rhythm)[0]).toBeCloseTo((0.5 + 1 + 0.8) / 3);
    expect(columnAlignment(week, align)[0]).toBeCloseTo(3 / 6);
  });

  it("draws the band and a line that breaks on a gap", () => {
    expect(rhythmY(1, 28)).toBe(2);
    expect(rhythmY(0, 28)).toBe(26);
    expect(rhythmY(2, 28)).toBe(2);                           // clamped
    expect(rhythmPath([null, 0.5, 1, null, 0], 10, 28)).toBe("M15.0 14.0 L25.0 2.0 M42.0 26.0 L48.0 26.0");   // a lone value: a short dash
    expect(rhythmPath([0.5], 10, 28)).toBe("M2.0 14.0 L8.0 14.0");
    expect(rhythmPath([], 10, 28)).toBe("");
    expect(latestRhythm([r(dates[0], 0.4), r(dates[1], null), r(dates[2], 0.9)], dates[1])).toBe(0.4);
  });
});

describe("Damex tokens only in the B-165 iteration 2 visuals", () => {
  const files = ["components/desk/capacity-vessel.tsx", "components/desk/domino-matrix.tsx", "components/desk/desk-sheets.tsx", "components/progress/strip-chart.tsx", "components/progress/day-dock.tsx"];
  it.each(files)("%s has no hex, rgb or hsl colour literal", (f) => {
    const src = readFileSync(join(__dirname, "..", f), "utf8");
    expect(src).not.toMatch(/#[0-9a-fA-F]{3,8}\b(?![\w-])/);
    expect(src).not.toMatch(/\b(?:rgba?|hsla?)\(/);
  });

  // Review r1 P1-6: a token only Damex defines (--accent-soft, --error, --line-strong, --ink ...) resolves to nothing on the other
  // eight skins (an SVG fill falls back to black). Every token used bare must be in the base :root block every skin inherits.
  const css = readFileSync(join(__dirname, "..", "app/globals.css"), "utf8");
  const baseBlock = css.slice(css.indexOf(":root {"), css.indexOf("}", css.indexOf(":root {")));
  const base = new Set([...baseBlock.matchAll(/(--[\w-]+)\s*:/g)].map((m) => m[1]));
  it("the base skin defines the canonical tokens the visuals use", () => {
    for (const t of ["--accent", "--accent-light", "--destructive", "--control-border", "--muted-foreground", "--foreground", "--background", "--surface"]) expect(base.has(t), t).toBe(true);
  });
  it.each([...files, "components/focus/focus-desk.tsx"])("%s uses no skin-specific token without a fallback", (f) => {
    const src = readFileSync(join(__dirname, "..", f), "utf8");
    const own = (t: string) => src.includes(`"${t}"`) || src.includes(`${t}:`);   // a property the component sets itself (e.g. --lw)
    const bare = [...src.matchAll(/var\((--[\w-]+)\s*\)/g)].map((m) => m[1]).filter((t) => !base.has(t) && !own(t));
    expect(bare).toEqual([]);
  });
});
