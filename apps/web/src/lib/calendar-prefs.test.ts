import { describe, expect, it } from "vitest";
import { calendarPrefs } from "./calendar-prefs";
import { startOfWeek } from "./week";

describe("calendarPrefs", () => {
  it("takes the saved schedule first", () => expect(calendarPrefs({ meta: { tz: "Asia/Dhaka", week_start: 6 } }, "UTC")).toEqual({ tz: "Asia/Dhaka", weekStart: 6 }));
  it("falls back to the account zone and Sunday with no schedule (GET /schedule 404)", () => {
    expect(calendarPrefs(null, "Asia/Dhaka")).toEqual({ tz: "Asia/Dhaka", weekStart: 6 });
    expect(calendarPrefs(undefined, undefined)).toEqual({ tz: "UTC", weekStart: 6 });
    expect(calendarPrefs({ meta: { tz: "Asia/Dhaka" } }).weekStart).toBe(6); // a schedule that never saved a week start
  });
  it("ignores a week start outside 0 to 6, as the API does", () => expect(calendarPrefs({ meta: { tz: "UTC", week_start: 9 } }).weekStart).toBe(6));
  it("ignores an invalid IANA zone and falls back to the account zone or UTC", () => {
    expect(calendarPrefs({ meta: { tz: "Not/AZone" } }, "Europe/London").tz).toBe("Europe/London");
    expect(calendarPrefs({ meta: { tz: "Not/AZone" } }, "Still/Invalid").tz).toBe("UTC");
  });
});

// The same cases as the API's BOUNDARY table (apps/api/tests/test_audit_consistency.py): the week holding a day, by week start.
describe("startOfWeek across the year boundary (Monday=0, Sunday=6, Saturday=5; Sunday by default)", () => {
  it("defaults to Sunday", () => expect(startOfWeek("2027-01-04")).toBe("2027-01-03"));
  it.each([
    ["2026-12-06", 0, "2026-11-30"], ["2026-12-06", 6, "2026-12-06"], ["2026-12-06", 5, "2026-12-05"],
    ["2026-12-28", 0, "2026-12-28"], ["2026-12-28", 6, "2026-12-27"], ["2026-12-28", 5, "2026-12-26"],
    ["2026-12-31", 0, "2026-12-28"], ["2026-12-31", 6, "2026-12-27"], ["2026-12-31", 5, "2026-12-26"],
    ["2027-01-02", 0, "2026-12-28"], ["2027-01-02", 6, "2026-12-27"], ["2027-01-02", 5, "2027-01-02"],
    ["2027-01-03", 0, "2026-12-28"], ["2027-01-03", 6, "2027-01-03"], ["2027-01-03", 5, "2027-01-02"],
    ["2027-01-04", 0, "2027-01-04"], ["2027-01-04", 6, "2027-01-03"], ["2027-01-04", 5, "2027-01-02"],
  ])("%s with week start %i begins on %s", (day, start, first) => expect(startOfWeek(day, start)).toBe(first));
});

describe("the day in the user's zone at the Dhaka midnight", () => {
  const day = (iso: string, tz: string) => new Intl.DateTimeFormat("en-CA", { timeZone: tz }).format(new Date(iso));
  it("moves to Sunday at 18:00 UTC in Dhaka, not in UTC", () => {
    expect(day("2027-01-02T17:59:59Z", "Asia/Dhaka")).toBe("2027-01-02");
    expect(day("2027-01-02T18:00:00Z", "Asia/Dhaka")).toBe("2027-01-03");
    expect(day("2027-01-02T18:00:00Z", "UTC")).toBe("2027-01-02");
  });
});
