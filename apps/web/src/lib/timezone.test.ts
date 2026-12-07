import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { FALLBACK_TZ, isValidTz, resolveTz } from "@/lib/timezone";

describe("timezone", () => {
  it("schedule zone wins over the account zone", () => {
    expect(resolveTz("Europe/London", "America/New_York")).toBe("Europe/London");
  });

  it("uses the account zone when the schedule has none or an invalid one", () => {
    expect(resolveTz(null, "America/New_York")).toBe("America/New_York");
    expect(resolveTz("", "America/New_York")).toBe("America/New_York");
    expect(resolveTz("Not/AZone", "America/New_York")).toBe("America/New_York");
  });

  it("falls back to UTC, never to a hardcoded zone", () => {
    expect(FALLBACK_TZ).toBe("UTC");
    expect(resolveTz(undefined, undefined)).toBe("UTC");
    expect(resolveTz("bogus", "also bogus")).toBe("UTC");
  });

  it("isValidTz accepts IANA zones and rejects junk", () => {
    expect(isValidTz("Europe/London")).toBe(true);
    expect(isValidTz("UTC")).toBe(true);
    expect(isValidTz("Mars/Olympus")).toBe(false);
    expect(isValidTz(null)).toBe(false);
  });

  it("keeps PLANNER_TZ out of the planner constants", () => {
    const src = readFileSync(join(__dirname, "streams.ts"), "utf8");
    expect(src).not.toMatch(/PLANNER_TZ/);
  });
});
