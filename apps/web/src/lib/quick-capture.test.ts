import { describe, expect, it } from "vitest";
import {
  dayLabel, dayWord, estimateNote, formatEstimate, matchStream, parseCapture, pills, readEstimate, resolveCapture, toItemCreate,
} from "@/lib/quick-capture";

const today = "2026-12-10"; // a Thursday
const streams = [
  { id: "burak", label: "Burak" },
  { id: "ops", label: "Kahf Ops" },
  { id: "bank", label: "Banking" },
  { id: "studio", label: "Studio" },
];
const parse = (text: string) => parseCapture(text, { today, streams });
const ready = (text: string, manual = {}) => resolveCapture(parse(text), manual, today);

describe("quick capture: zero metadata", () => {
  it("saves plain text to today with nothing else", () => {
    const r = ready("Buy milk");
    expect(r).toMatchObject({ title: "Buy milk", day: today, lane: null, stream: null, tags: [], weight: 0, start: null, error: null });
    expect(toItemCreate(r)).toEqual({ text: "Buy milk", day: today });
  });

  it("uses the page's day when one is given", () => {
    expect(resolveCapture(parse("Buy milk"), {}, "2026-12-12").day).toBe("2026-12-12");
  });

  it("needs a title", () => {
    expect(ready("   ").error).toMatch(/Type/);
    expect(ready("tmr #ops").error).toMatch(/Type/);
  });
});

describe("quick capture: the full example", () => {
  it("reads Ship DNS probe @burak #ops tmr !2 ~30m with a clean title", () => {
    const r = ready("Ship DNS probe @burak #ops tmr !2 ~30m");
    expect(r).toMatchObject({ title: "Ship DNS probe", day: "2026-12-11", stream: "burak", tags: ["ops"], weight: 2, estimate: 30, error: null });
    expect(toItemCreate(r)).toEqual({ text: "Ship DNS probe", day: "2026-12-11", stream: "burak", products: ["ops"], weight: 2, est_minutes: 30 });
  });
});

describe("quick capture: dates and horizons", () => {
  it("reads today, tmr, tomorrow and weekdays (next occurrence, today included)", () => {
    expect(parse("a today").day).toBe(today);
    expect(parse("a tmr").day).toBe("2026-12-11");
    expect(parse("a tomorrow").day).toBe("2026-12-11");
    expect(parse("a thu").day).toBe(today);
    expect(parse("a fri").day).toBe("2026-12-11");
    expect(parse("a sun").day).toBe("2026-12-13");
    expect(parse("a wednesday").day).toBe("2026-12-16");
    expect(parse("a sat").title).toBe("a");
  });

  it("reads an ISO date anywhere and refuses an impossible one", () => {
    expect(parse("2026-12-24 wrap gifts").day).toBe("2026-12-24");
    expect(parse("wrap gifts 2026-12-24").title).toBe("wrap gifts");
    const bad = parse("x 2026-02-30");
    expect(bad.day).toBeNull();
    expect(bad.warnings.join()).toMatch(/not a date/);
  });

  it("reads this week, @week, next and someday as lanes with no day", () => {
    expect(parse("Draft memo this week")).toMatchObject({ lane: "now", title: "Draft memo", day: null });
    expect(parse("Draft memo @week")).toMatchObject({ lane: "now", title: "Draft memo" });
    expect(parse("Draft memo next")).toMatchObject({ lane: "next", title: "Draft memo" });
    expect(parse("Draft memo someday")).toMatchObject({ lane: "backlog", title: "Draft memo" });
  });

  it("reads plain words only at the end, so they stay in a title", () => {
    expect(parse("Plan next sprint")).toMatchObject({ lane: null, title: "Plan next sprint" });
    expect(parse("Call mon about today")).toMatchObject({ day: today, title: "Call mon about" });
    expect(parse("Tell them this week matters")).toMatchObject({ lane: null, title: "Tell them this week matters" });
  });

  it("a horizon drops a typed day and time, and says so", () => {
    const p = parse("Memo 09:00-10:00 tmr someday");
    expect(p).toMatchObject({ lane: "backlog", day: null, start: null, end: null });
    expect(p.warnings.length).toBe(2);
  });

  it("this week with no stream is a weekly item (target_week); next / someday still need a stream", () => {
    const weekly = ready("Draft memo this week");
    expect(weekly).toMatchObject({ error: null, week: true, lane: null, day: null, stream: null });
    expect(toItemCreate(weekly, "2026-W50")).toEqual({ text: "Draft memo", target_week: "2026-W50" });
    expect(toItemCreate(ready("Pay rent @week ~45m"), "2026-W50")).toEqual({ text: "Pay rent", target_week: "2026-W50", est_minutes: 45 });
    expect(pills(weekly, { today, streams })[0]).toEqual({ kind: "when", label: "This week" });
    expect(ready("Draft memo next").error).toMatch(/Next needs a stream/);
    expect(resolveCapture(parse("Draft memo"), { when: { lane: "now" } }, today)).toMatchObject({ week: true, error: null });
  });

  it("a lane with a stream posts lane + stream and no day", () => {
    const r = ready("Draft memo @studio this week");
    expect(r.error).toBeNull();
    expect(toItemCreate(r)).toEqual({ text: "Draft memo", lane: "now", stream: "studio" });
  });

  it("names day words exactly", () => {
    expect(dayWord("TMR", today)).toBe("2026-12-11");
    expect(dayWord("later", today)).toBeNull();
    expect(dayLabel(today, today)).toBe("Today");
    expect(dayLabel("2026-12-11", today)).toBe("Tomorrow");
    expect(dayLabel("2026-12-09", today)).toBe("Yesterday");
    expect(dayLabel("2026-12-24", today)).toBe("Thu 24 Dec");
  });
});

describe("quick capture: streams and tags", () => {
  it("matches @stream by id, label, slug or a unique prefix, any case", () => {
    expect(parse("x @BURAK").stream).toBe("burak");
    expect(parse("x @kahf-ops").stream).toBe("ops");
    expect(parse("x @kahfops").stream).toBe("ops");
    expect(parse("x @stu").stream).toBe("studio");
    expect(matchStream("Banking", streams).id).toBe("bank");
  });

  it("never files an unknown or ambiguous @name: it stays in the title with a warning", () => {
    const unknown = parse("Call @foo now");
    expect(unknown.stream).toBeNull();
    expect(unknown.title).toBe("Call @foo now");
    expect(unknown.warnings[0]).toMatch(/No stream @foo/);
    const ambiguous = parse("x @b");
    expect(ambiguous.stream).toBeNull();
    expect(ambiguous.warnings[0]).toMatch(/matches burak, bank/);
  });

  it("only the first @name counts", () => {
    const p = parse("x @burak @studio");
    expect(p.stream).toBe("burak");
    expect(p.title).toBe("x @studio");
  });

  it("collects several #tags, lowercased and once", () => {
    expect(parse("x #Ops #dns #ops").tags).toEqual(["ops", "dns"]);
    expect(parse("issue #42").title).toBe("issue #42");
  });
});

describe("quick capture: weight and focus", () => {
  it("reads !1 !2 !3 and the words", () => {
    expect(parse("x !1").weight).toBe(1);
    expect(parse("x !low").weight).toBe(1);
    expect(parse("x !med").weight).toBe(2);
    expect(parse("x !3").weight).toBe(3);
    expect(parse("x !high").weight).toBe(3);
    expect(parse("Wow!").title).toBe("Wow!");
    expect(parse("x !9")).toMatchObject({ weight: null, title: "x !9" });
  });

  it("!focus is weight 3 and the focus pin", () => {
    const r = ready("Deep work !focus !1");
    expect(r).toMatchObject({ weight: 3, focus: true, title: "Deep work" });
  });
});

describe("quick capture: time and duration", () => {
  it("reads HH:MM-HH:MM as start and end", () => {
    const r = ready("Standup 09:30-10:00");
    expect(r).toMatchObject({ start: 570, end: 600, title: "Standup" });
    expect(toItemCreate(r)).toMatchObject({ start_min: 570, end_min: 600 });
  });

  it("a single time is 30 minutes, or as long as the estimate", () => {
    expect(parse("Call 14:00")).toMatchObject({ start: 840, end: 870 });
    expect(parse("Call 14:00 ~45m")).toMatchObject({ start: 840, end: 885, estimate: 45 });
  });

  it("refuses a backwards range and adds it all day", () => {
    const p = parse("Oops 10:00-09:00");
    expect(p.start).toBeNull();
    expect(p.warnings[0]).toMatch(/not a time range/);
  });

  it("reads ~15m ~45m ~1h ~1h30m and keeps them out of the title, as est_minutes", () => {
    expect(parse("a ~15m").estimate).toBe(15);
    expect(parse("a ~1h").estimate).toBe(60);
    const p = parse("a ~1h30m");
    expect(p).toMatchObject({ estimate: 90, title: "a" });
    const body = toItemCreate(resolveCapture(p, {}, today));
    expect(body.est_minutes).toBe(90);
    expect(body).not.toHaveProperty("description");
    expect(parse("approx ~ 5").title).toBe("approx ~ 5");
  });

  it("still reads a legacy estimate note as a fallback", () => {
    expect(formatEstimate(45)).toBe("45m");
    expect(formatEstimate(60)).toBe("1h");
    expect(readEstimate(estimateNote(90))).toBe(90);
    expect(readEstimate("first line\n~30m estimate")).toBe(30);
    expect(readEstimate("nothing here")).toBeNull();
    expect(readEstimate(null)).toBeNull();
  });
});

describe("quick capture: manual overrides", () => {
  it("win over typed tokens and do not snap back while typing continues", () => {
    const manual = { when: { lane: "next" as const }, stream: "studio", weight: 1 };
    for (const text of ["Plan @burak tmr !3", "Plan @burak tmr !3 more words", "Plan @burak today"]) {
      const r = resolveCapture(parse(text), manual, today);
      expect(r).toMatchObject({ lane: "next", day: null, stream: "studio", weight: 1 });
    }
  });

  it("a manual day over a typed horizon keeps the typed time and drops the horizon warnings", () => {
    const r = resolveCapture(parse("Call 09:00-10:00 someday"), { when: { day: today } }, today);
    expect(r).toMatchObject({ day: today, lane: null, start: 540, end: 600, warnings: [] });
    expect(pills(r, { today, streams }).map((p) => p.kind)).not.toContain("warn");
    const auto = resolveCapture(parse("Call 09:00-10:00 someday"), {}, today);
    expect(auto).toMatchObject({ lane: "backlog", start: null });
    expect(auto.warnings.join()).toMatch(/horizon has no time/);
    const manualLane = resolveCapture(parse("Call @studio 09:00-10:00"), { when: { lane: "next" } }, today);
    expect(manualLane).toMatchObject({ lane: "next", start: null });
    expect(manualLane.warnings.join()).toMatch(/horizon has no time/);
  });

  it("a weight picked by hand below 3 clears !focus; an undated horizon never shows Focus", () => {
    for (const weight of [0, 1, 2]) {
      const r = resolveCapture(parse("Deep work !focus"), { weight }, today);
      expect(r.focus).toBe(false);
      expect(pills(r, { today, streams }).map((p) => p.label)).not.toContain("Focus");
    }
    expect(resolveCapture(parse("Deep work !focus"), { weight: 3 }, today).focus).toBe(true);
    expect(resolveCapture(parse("Deep work !focus"), {}, today).focus).toBe(true);
    const week = ready("Deep work @studio this week !focus");
    expect(week.focus).toBe(false);
    expect(pills(week, { today, streams }).map((p) => p.label)).not.toContain("Focus");
    expect(resolveCapture(parse("Deep work !focus"), { when: { lane: "now" }, stream: "studio" }, today).focus).toBe(false);
  });

  it("a manual day beats a typed horizon; a manual null stream clears the typed one", () => {
    const r = resolveCapture(parse("Plan @burak someday"), { when: { day: "2026-12-12" }, stream: null }, today);
    expect(r).toMatchObject({ day: "2026-12-12", lane: null, stream: null, error: null });
  });
});

describe("quick capture: pills", () => {
  it("shows what will be saved, in reading order", () => {
    const r = ready("Ship DNS probe @kahf-ops #dns tmr !2 09:00-09:30 ~30m");
    expect(pills(r, { today, streams }).map((p) => p.label)).toEqual(["Tomorrow", "@Kahf Ops", "#dns", "!2", "09:00–09:30", "~30m"]);
    expect(pills(ready("x @nobody"), { today, streams }).some((p) => p.kind === "warn")).toBe(true);
    expect(pills(ready("x !focus"), { today, streams }).map((p) => p.label)).toContain("Focus");
  });
});
