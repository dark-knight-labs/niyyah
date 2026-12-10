import { describe, expect, it } from "vitest";
import { formatDeadline, formatTrackedDuration, linkHost, liveTrackedSeconds, safeHttpUrl } from "@/lib/capture-meta";

describe("capture-meta: safeHttpUrl and linkHost", () => {
  it("accepts clean http and https URLs, normalizes href, and extracts concise hostnames", () => {
    expect(safeHttpUrl("https://github.com/org/repo/pull/42")).toBe("https://github.com/org/repo/pull/42");
    expect(safeHttpUrl("  http://localhost:3000/test  ")).toBe("http://localhost:3000/test");
    expect(safeHttpUrl("https://Example.COM/path")).toBe("https://example.com/path");
    expect(linkHost("https://www.github.com/org/repo")).toBe("github.com");
    expect(linkHost("https://linear.app/issue/NIY-1")).toBe("linear.app");
  });

  it("rejects non-http(s) schemes, missing // slashes, control chars, whitespace, and malformed values", () => {
    expect(safeHttpUrl(null)).toBeNull();
    expect(safeHttpUrl(undefined)).toBeNull();
    expect(safeHttpUrl("")).toBeNull();
    expect(safeHttpUrl("https:example.com")).toBeNull();
    expect(safeHttpUrl("http:example.com/path")).toBeNull();
    expect(safeHttpUrl("javascript:alert(1)")).toBeNull();
    expect(safeHttpUrl("JAVASCRIPT:alert(1)")).toBeNull();
    expect(safeHttpUrl("data:text/html,<script>alert(1)</script>")).toBeNull();
    expect(safeHttpUrl("vbscript:msgbox(1)")).toBeNull();
    expect(safeHttpUrl("file:///etc/passwd")).toBeNull();
    expect(safeHttpUrl("ftp://example.com/a")).toBeNull();
    expect(safeHttpUrl("/relative/path")).toBeNull();
    expect(safeHttpUrl("https://example.com/has space")).toBeNull();
    expect(safeHttpUrl("https://example.com/\nnewline")).toBeNull();
  });
});

describe("capture-meta: tracked duration & live Mac timer", () => {
  it("formats banked durations concisely in tabular-mono style", () => {
    expect(formatTrackedDuration(0)).toBe("");
    expect(formatTrackedDuration(45)).toBe("45s");
    expect(formatTrackedDuration(42 * 60)).toBe("42m");
    expect(formatTrackedDuration(75 * 60)).toBe("1h 15m");
    expect(formatTrackedDuration(120 * 60)).toBe("2h");
  });

  it("formats live ticking durations with seconds and combines banked + elapsed time", () => {
    const start = "2026-12-10T10:00:00Z";
    const nowMs = Date.parse("2026-12-10T10:02:05Z");
    const live = liveTrackedSeconds(40 * 60, start, nowMs);
    expect(live).toEqual({ seconds: 42 * 60 + 5, running: true });
    expect(formatTrackedDuration(live.seconds, true)).toBe("42m 05s");
    expect(formatTrackedDuration(3600 + 15 * 60 + 4, true)).toBe("1h 15m 04s");
  });

  it("handles missing or malformed timer_started_at safely", () => {
    const nowMs = Date.parse("2026-12-10T10:00:00Z");
    expect(liveTrackedSeconds(1800, null, nowMs)).toEqual({ seconds: 1800, running: false });
    expect(liveTrackedSeconds(1800, "not-a-date", nowMs)).toEqual({ seconds: 1800, running: false });
    // Future clock skew clamps elapsed to 0 instead of negative
    expect(liveTrackedSeconds(60, "2026-12-10T10:05:00Z", nowMs)).toEqual({ seconds: 60, running: true });
  });
});

describe("capture-meta: deadline formatting", () => {
  const nowMs = Date.parse("2026-12-10T12:00:00Z");

  it("formats same-day deadlines as Due HH:MM and flags overdue ones", () => {
    const later = formatDeadline("2026-12-10T17:00:00Z", nowMs, "UTC");
    expect(later?.label).toBe("Due 17:00");
    expect(later?.overdue).toBe(false);

    const past = formatDeadline("2026-12-10T09:30:00Z", nowMs, "UTC");
    expect(past?.label).toBe("Due 09:30");
    expect(past?.overdue).toBe(true);
  });

  it("formats near-week deadlines with weekday and distant ones with date", () => {
    const fri = formatDeadline("2026-12-11T17:00:00Z", nowMs, "UTC");
    expect(fri?.label).toBe("Due Fri 17:00");
    expect(fri?.overdue).toBe(false);

    const laterMonth = formatDeadline("2026-12-24T14:15:00Z", nowMs, "UTC");
    expect(laterMonth?.label).toBe("Due 24 Dec 14:15");
    expect(laterMonth?.overdue).toBe(false);
  });

  it("returns null for empty or invalid timestamps", () => {
    expect(formatDeadline(null, nowMs, "UTC")).toBeNull();
    expect(formatDeadline("garbage", nowMs, "UTC")).toBeNull();
  });
});
