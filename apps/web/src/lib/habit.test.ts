import { describe, expect, it } from "vitest";
import { bestDayStreak, gateExplain, habitStreak, lastDays, targetRate } from "@/lib/habit";
import { WEEKS_LEGEND, weekGate } from "@/components/progress/habit-weeks";
import type { HabitData, HabitWeek } from "@/lib/vault-types";

const today = "2026-12-11";
const week = (start: string, count: number, per: number, current = false): HabitWeek => ({ start, count, pct: Math.min(100, Math.round((100 * count) / per)), current });
function habit(over: Partial<HabitData> = {}): HabitData {
  return {
    id: 1, name: "Walk", block: "body", anchor: "", per_week: 7, minimum: "", stage: "installing", stream: null, gate_pct: 80, gate_weeks: 8,
    trip_pct: null, trip_weeks: null, started_on: "2026-09-01", today: null, streak: 0, gate_run: 0, gate_met: false, tripwire: null,
    weeks: [], days: {}, ...over,
  };
}

describe("PO-4 habit analytics", () => {
  it("lists the last 7 days oldest first with today last", () => {
    const days = lastDays(habit({ days: { "2026-12-11": "done", "2026-12-09": "min" } }), today);
    expect(days.map((d) => d.day)).toEqual(["2026-12-05", "2026-12-06", "2026-12-07", "2026-12-08", "2026-12-09", "2026-12-10", "2026-12-11"]);
    expect(days.map((d) => d.level)).toEqual([null, null, null, null, "min", null, "done"]);
    expect(days.filter((d) => d.today).map((d) => d.day)).toEqual([today]);
  });

  it("finds the longest run of checked days, across a month end", () => {
    expect(bestDayStreak({})).toBe(0);
    expect(bestDayStreak({ "2026-11-29": "done", "2026-11-30": "min", "2026-12-01": "done", "2026-12-03": "done", "2026-12-04": "done" })).toBe(3);
  });

  it("counts a daily habit in days (the API's current streak, best over the history) and a weekly one in weeks at target", () => {
    const daily = habitStreak(habit({ streak: 2, days: { "2026-12-01": "done", "2026-12-02": "done", "2026-12-03": "done", "2026-12-04": "done", "2026-12-10": "done", "2026-12-11": "done" } }));
    expect(daily).toEqual({ current: 2, best: 4, unit: "d" });
    // 3 a week: met, met, missed, met, met, and this week (2 so far) does not break the run.
    const weeks = ["10-26", "11-02", "11-09", "11-16", "11-23", "11-30"].map((d, i) => week(`2026-${d}`, [3, 4, 1, 3, 3, 3][i], 3));
    const weekly = habitStreak(habit({ per_week: 3, weeks: [...weeks, week("2026-12-07", 2, 3, true)] }));
    expect(weekly).toEqual({ current: 3, best: 3, unit: "w" });
    expect(habitStreak(habit({ per_week: 3, weeks: [...weeks, week("2026-12-07", 3, 3, true)] })).current).toBe(4);   // met this week: it counts
  });

  it("rates the last 4 finished weeks against the target, capping a week at it, and skips weeks before the start", () => {
    const weeks = [week("2026-11-09", 7, 7), week("2026-11-16", 7, 7), week("2026-11-23", 3, 7), week("2026-11-30", 4, 7), week("2026-12-07", 5, 7, true)];
    expect(targetRate(habit({ weeks }))).toBe(Math.round((100 * 21) / 28));      // 7 + 7 + 3 + 4 of 28
    expect(targetRate(habit({ per_week: 3, weeks: [week("2026-11-30", 5, 3)] }))).toBe(100);
    expect(targetRate(habit({ started_on: "2026-12-08", weeks }))).toBeNull();  // started this week: no finished week yet
    expect(targetRate(habit({ started_on: "2026-11-25", weeks }))).toBe(Math.round((100 * 7) / 14));   // only the two weeks since the start
  });

  it("explains the gate in words: the share, the target, the run, and the tripwire on rails", () => {
    expect(gateExplain(habit({ gate_run: 3 }))).toBe(
      "A week reaches the gate at 80% of the target (every day). 8 weeks in a row at the gate moves it On Rails: 3 of 8 weeks in a row so far.");
    expect(gateExplain(habit({ per_week: 3, gate_run: 9, gate_met: true }))).toContain("(3 days a week)");
    expect(gateExplain(habit({ per_week: 3, gate_run: 9, gate_met: true }))).toContain("8 of 8 weeks in a row so far, ready to move.");
    expect(gateExplain(habit({ stage: "rails", trip_pct: 50, trip_weeks: 2 }))).toBe(
      "A week reaches the gate at 80% of the target (every day). Tripwire: it fires when each of the last 2 finished weeks is under 50%.");
  });

  it("names no colour in the 12-week legend and reads each box against the gate", () => {
    expect(WEEKS_LEGEND).not.toMatch(/green|red|plum|amber|yellow|blue/i);
    const h = habit({ started_on: "2026-11-25" });
    expect(weekGate(h, week("2026-12-07", 6, 7))).toBe("met");    // 86% >= 80%
    expect(weekGate(h, week("2026-12-07", 2, 7))).toBe("some");
    expect(weekGate(h, week("2026-12-07", 0, 7))).toBe("none");
    expect(weekGate(h, week("2026-11-23", 0, 7))).toBe("none");    // the week the habit began in (ends 29 Nov) is a real week
    expect(weekGate(h, week("2026-11-16", 0, 7))).toBe("before");  // ended before it began: not a miss
    expect(weekGate(h, week("2026-11-16", 3, 7))).toBe("some");    // back-dated checks still show
  });
});
