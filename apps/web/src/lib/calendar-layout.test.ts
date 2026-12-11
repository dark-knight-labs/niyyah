import { describe, expect, it } from "vitest";
import { computePopoverPos, isIsoDate, safeFormatDay } from "@/components/calendar/grid-popovers";
import { buildPublicPreviewSchedule, resolveDay } from "@/lib/routine";
import {
  COLLAPSED_STRIP_PX,
  computeOverlapColumns,
  countItemsInSpan,
  createTimeAxis,
  DEFAULT_ZOOM_PX,
  detectDaySleepSpans,
  detectWeekSleepSpans,
  fallbackSleepSpans,
  formatSpanLabel,
  hiddenAfterFirstRow,
  hiddenBySleepSpan,
  HOUR_LABEL_HALF,
  initialScrollTop,
  placePrayerChips,
  PRAYER_CHIP_H,
  smartScrollTop,
  normalizeSleepRange,
  normalizeSlotRange,
  parseCollapseSleep,
  parseZoom,
  snapMinutes,
  stepZoom,
  touchesSleepSpan,
  ZOOM_STEPS,
  zoomLabel,
} from "@/lib/calendar-layout";

describe("zoom & preference helpers", () => {
  it("parses valid zoom pixels and ids, falling back to Standard (48)", () => {
    expect(parseZoom(null)).toBe(DEFAULT_ZOOM_PX);
    expect(parseZoom("32")).toBe(32);
    expect(parseZoom("68")).toBe(68);
    expect(parseZoom("96")).toBe(96);
    expect(parseZoom("roomy")).toBe(68);
    expect(parseZoom("detail")).toBe(96);
    expect(parseZoom("999")).toBe(DEFAULT_ZOOM_PX);
  });

  it("steps zoom cleanly across Compact | Standard | Roomy | Detail with clamping", () => {
    expect(ZOOM_STEPS).toEqual([32, 48, 68, 96]);
    expect(stepZoom(48, 1)).toBe(68);
    expect(stepZoom(68, 1)).toBe(96);
    expect(stepZoom(96, 1)).toBe(96);
    expect(stepZoom(48, -1)).toBe(32);
    expect(stepZoom(32, -1)).toBe(32);
    expect(zoomLabel(32)).toBe("Compact");
    expect(zoomLabel(48)).toBe("Standard");
    expect(zoomLabel(68)).toBe("Roomy");
    expect(zoomLabel(96)).toBe("Detail");
  });

  it("defaults collapseSleep to true and parses stored values", () => {
    expect(parseCollapseSleep(null)).toBe(true);
    expect(parseCollapseSleep("true")).toBe(true);
    expect(parseCollapseSleep("1")).toBe(true);
    expect(parseCollapseSleep("false")).toBe(false);
    expect(parseCollapseSleep("0")).toBe(false);
  });
});

describe("sleep window detection & midnight wrap", () => {
  it("falls back to 23:00-05:00 (00:00-05:00 & 23:00-24:00) when no sleep block is configured", () => {
    expect(detectDaySleepSpans([{ block: "work", from: 480, to: 1020 }])).toEqual([
      { start: 0, end: 300 },
      { start: 1380, end: 1440 },
    ]);
    expect(detectWeekSleepSpans([[{ block: "work", from: 480, to: 1020 }]])).toEqual(fallbackSleepSpans());
  });

  it("handles midnight wrap cleanly (e.g. 22:15 to 04:45 -> 00:00-04:00 & 23:00-24:00 inward snapped)", () => {
    expect(normalizeSleepRange(22 * 60 + 15, 28 * 60 + 45)).toEqual([
      { start: 0, end: 4 * 60 + 45 },
      { start: 22 * 60 + 15, end: 1440 },
    ]);
    const daySpans = detectDaySleepSpans([
      { block: "sleep", from: 0, to: 4 * 60 + 45, sleep: true },
      { block: "work", from: 4 * 60 + 45, to: 22 * 60 + 15 },
      { block: "sleep", from: 22 * 60 + 15, to: 1440, sleep: true },
    ]);
    expect(daySpans).toEqual([
      { start: 0, end: 240 },
      { start: 1380, end: 1440 },
    ]);
  });

  it("intersects week sleep hours across weekday and weekend schedules so earlier wake hours stay visible", () => {
    const weekday = [
      { block: "sleep", from: 0, to: 260, sleep: true }, // wakes 04:20
      { block: "sleep", from: 1230, to: 1440, sleep: true }, // sleeps 20:30
    ];
    const weekend = [
      { block: "sleep", from: 0, to: 200, sleep: true }, // wakes 03:20
      { block: "sleep", from: 1290, to: 1440, sleep: true }, // sleeps 21:30
    ];
    const spans = detectWeekSleepSpans([weekday, weekday, weekend]);
    // Common full sleep hours: 00:00-03:00 (03:00-04:00 is awake on weekend) and 22:00-24:00 (21:00-22:00 awake on weekend)
    expect(spans).toEqual([
      { start: 0, end: 180 },
      { start: 1320, end: 1440 },
    ]);
  });

  it("handles non-midnight-wrapping sleep (e.g. 01:00-06:00)", () => {
    expect(detectDaySleepSpans([{ block: "sleep", from: 60, to: 360, sleep: true }])).toEqual([
      { start: 60, end: 360 },
    ]);
  });
});

describe("time axis coordinate mapping & zoom scaling", () => {
  it("maps 24h expanded axis linearly with exact inverse", () => {
    const axis = createTimeAxis({ pxPerHour: 48, collapsedSpans: [] });
    expect(axis.totalHeight).toBe(24 * 48);
    expect(axis.workRatio).toBe(1);
    expect(axis.visibleHours).toHaveLength(24);
    for (const min of [0, 30, 315, 540, 780, 1199, 1440]) {
      const y = axis.minuteToPx(min);
      expect(y).toBeCloseTo((min / 60) * 48, 6);
      expect(axis.pxToMinute(y)).toBeCloseTo(min, 6);
    }
  });

  it("collapses sleep spans to 26px strips, increases workRatio, and preserves exact minute <-> px invertibility", () => {
    const expanded = createTimeAxis({ pxPerHour: 48, collapsedSpans: [] });
    const collapsed = createTimeAxis({
      pxPerHour: 48,
      collapsedSpans: [
        { start: 0, end: 300 },
        { start: 1380, end: 1440 },
      ],
    });
    expect(collapsed.totalHeight).toBe(COLLAPSED_STRIP_PX + 18 * 48 + COLLAPSED_STRIP_PX);
    expect(collapsed.totalHeight).toBeLessThan(expanded.totalHeight);
    expect(collapsed.workRatio).toBeGreaterThan(0.94);
    expect(collapsed.minuteToPx(0)).toBe(0);
    expect(collapsed.minuteToPx(300)).toBe(COLLAPSED_STRIP_PX);
    expect(collapsed.minuteToPx(360)).toBe(COLLAPSED_STRIP_PX + 48);
    expect(collapsed.minuteToPx(1380)).toBe(COLLAPSED_STRIP_PX + 18 * 48);
    expect(collapsed.minuteToPx(1440)).toBe(collapsed.totalHeight);

    // Every 15-minute mark across the entire 24h day round-trips accurately
    for (let m = 0; m <= 1440; m += 15) {
      expect(collapsed.pxToMinute(collapsed.minuteToPx(m))).toBeCloseTo(m, 4);
    }

    // Active hours: 5..22 (18 hours)
    expect(collapsed.visibleHours[0]).toBe(5);
    expect(collapsed.visibleHours[collapsed.visibleHours.length - 1]).toBe(22);
    expect(collapsed.visibleHours).toHaveLength(18);
  });

  it("scales hour pixel height cleanly across all zoom levels", () => {
    const spans = [{ start: 0, end: 300 }, { start: 1380, end: 1440 }];
    const heights = ZOOM_STEPS.map((pxPerHour) => {
      const axis = createTimeAxis({ pxPerHour, collapsedSpans: spans });
      return axis.minuteToPx(600) - axis.minuteToPx(540);
    });
    expect(heights).toEqual([32, 48, 68, 96]);
  });

  it("counts and detects items inside collapsed sleep spans and formats labels", () => {
    const morning = { start: 0, end: 300 };
    const evening = { start: 1380, end: 1440 };
    expect(formatSpanLabel(morning)).toBe("00:00–05:00");
    expect(formatSpanLabel(evening)).toBe("23:00–24:00");

    const items = [
      { start_min: 60, end_min: 120 }, // fully inside morning
      { start_min: 270, end_min: 330 }, // crosses 05:00 boundary
      { start_min: 540, end_min: 600 }, // active day
      { start_min: null, end_min: null }, // all day
    ];
    expect(countItemsInSpan(items, morning)).toBe(2);
    expect(countItemsInSpan(items, evening)).toBe(0);
    expect(touchesSleepSpan(270, 330, morning)).toBe(true);
    expect(hiddenBySleepSpan(60, 120, [morning, evening])).toBe(true);
    expect(hiddenBySleepSpan(270, 330, [morning, evening])).toBe(false);
  });

  it("computes initial scroll offset comfortably above target minute", () => {
    const axis = createTimeAxis({ pxPerHour: 68, collapsedSpans: [{ start: 0, end: 300 }] });
    const top = initialScrollTop(axis, 9 * 60, 800);
    expect(top).toBeGreaterThan(0);
    expect(top).toBeLessThan(axis.minuteToPx(9 * 60));
  });
});

describe("slot snapping & overlap columns", () => {
  it("snaps minutes to 15-min increments and normalizes click/drag ranges", () => {
    expect(snapMinutes(547)).toBe(540);
    expect(snapMinutes(548)).toBe(555);
    expect(snapMinutes(-10)).toBe(0);
    expect(snapMinutes(1500)).toBe(1440);

    // Plain click -> 60m default
    expect(normalizeSlotRange(600, 600)).toEqual({ start: 600, end: 660 });
    // Drag upwards -> normalized start < end
    expect(normalizeSlotRange(720, 630)).toEqual({ start: 630, end: 720 });
    // Near midnight -> clamped to 1440
    expect(normalizeSlotRange(1410, 1410)).toEqual({ start: 1410, end: 1440 });
  });

  it("places overlapping items into side-by-side non-overlapping columns", () => {
    const placed = computeOverlapColumns([
      { id: "a", start_min: 540, end_min: 660 },
      { id: "b", start_min: 570, end_min: 630 },
      { id: "c", start_min: 630, end_min: 690 },
      { id: "d", start_min: 780, end_min: 840 },
    ]);
    const byId = Object.fromEntries(placed.map((p) => [p.item.id, { col: p.col, cols: p.cols }]));
    // a, b, c form one cluster of 2 columns (c reuses b's column after 630!)
    expect(byId.a).toEqual({ col: 0, cols: 2 });
    expect(byId.b).toEqual({ col: 1, cols: 2 });
    expect(byId.c).toEqual({ col: 1, cols: 2 });
    // d is alone -> full width
    expect(byId.d).toEqual({ col: 0, cols: 1 });
  });
});

describe("calendar-layout: safeFormatDay & popover viewport clamping", () => {
  it("guards cleared or invalid date values without throwing RangeError", () => {
    expect(isIsoDate("2026-12-10")).toBe(true);
    expect(isIsoDate("")).toBe(false);
    expect(isIsoDate("2026-02-31")).toBe(false);
    expect(isIsoDate("invalid")).toBe(false);
    expect(safeFormatDay("")).toBe("Pick a date");
    expect(safeFormatDay("not-a-date")).toBe("Pick a date");
    expect(safeFormatDay("2026-12-10")).toContain("Dec");
  });

  it("clamps popover top/left inside short and narrow viewports without pushing controls off-screen", () => {
    const shortVp = { width: 1024, height: 520 };
    const gridPos = computePopoverPos({ x: 800, y: 400, width: 140, height: 48 }, 336, 420, false, shortVp);
    expect(gridPos.top).toBeGreaterThanOrEqual(8);
    expect(gridPos.top + 420).toBeLessThanOrEqual(shortVp.height - 8);
    expect(gridPos.left).toBeGreaterThanOrEqual(8);
    expect(gridPos.left + 336).toBeLessThanOrEqual(shortVp.width - 8);

    const narrowVp = { width: 640, height: 540 };
    const topPos = computePopoverPos({ x: 900, y: 52, width: 90, height: 32 }, 336, 380, true, narrowVp);
    expect(topPos.left).toBeGreaterThanOrEqual(8);
    expect(topPos.left + 336).toBeLessThanOrEqual(narrowVp.width - 8);
    expect(topPos.top).toBeGreaterThanOrEqual(8);
    expect(topPos.top + 380).toBeLessThanOrEqual(narrowVp.height - 8);
  });

  it("builds a warning-free public 24-hour preview schedule across diverse timezones and seasons", () => {
    const emptyKnown = new Set<string>();
    for (const tz of ["UTC", "Asia/Dhaka", "America/New_York", "Europe/London", "Asia/Tokyo"]) {
      for (const iso of ["2026-06-21T12:00:00Z", "2026-12-21T12:00:00Z", "2026-12-10T12:00:00Z", "2026-12-12T12:00:00Z"]) {
        const d = new Date(iso);
        const sched = buildPublicPreviewSchedule(tz, d);
        const resolved = resolveDay(sched, d, emptyKnown);
        expect(resolved.warnings, `${tz} @ ${iso}`).toEqual([]);
        expect(resolved.blocks.length).toBeGreaterThanOrEqual(4);
      }
    }
  });
});

describe("PO-5: prayer chips, first scroll, one-row all-day strip", () => {
  const hours = (px: number) => Array.from({ length: 24 }, (_, hr) => ({ key: hr, top: hr * px }));
  const overlaps = (t: number, labels: { top: number }[]) =>
    labels.some((l) => t < l.top + HOUR_LABEL_HALF && l.top - HOUR_LABEL_HALF < t + PRAYER_CHIP_H);

  it("nudges a chip off the hour label it would cover, keeps every label, and stays near its line", () => {
    const px = 48;   // Standard zoom
    const labels = hours(px);
    const at = (min: number) => (min / 60) * px;
    // Dhuhr 11:53 would centre on 12:00's label; Asr 15:37, Maghrib 17:12, Isha 18:19 sit near 16:00, 17:00 and 18:00.
    const chips = [["dhuhr", 713], ["asr", 937], ["maghrib", 1032], ["isha", 1099]].map(([key, min]) => ({ key: key as string, at: at(min as number) }));
    const { tops, hidden } = placePrayerChips(chips, labels);
    expect(hidden.size).toBe(0);
    for (const c of chips) {
      expect(overlaps(tops[c.key], labels), `${c.key} over a label`).toBe(false);
      expect(Math.abs(tops[c.key] + PRAYER_CHIP_H / 2 - c.at), `${c.key} drifted`).toBeLessThanOrEqual(30 + PRAYER_CHIP_H / 2);
    }
    const sorted = chips.map((c) => tops[c.key]).sort((a, b) => a - b);
    for (let n = 1; n < sorted.length; n++) expect(sorted[n] - sorted[n - 1]).toBeGreaterThanOrEqual(PRAYER_CHIP_H);   // no two chips touch
  });

  it("leaves a chip that is already clear exactly on its line", () => {
    const { tops } = placePrayerChips([{ key: "asr", at: (15.5 * 48) }], hours(48));   // 15:30: midway between labels
    expect(tops.asr).toBe(15.5 * 48 - PRAYER_CHIP_H / 2);
  });

  it("hides only the label a chip covers when the zoom leaves no room (Compact)", () => {
    const px = 32;
    const { tops, hidden } = placePrayerChips([{ key: "dhuhr", at: (713 / 60) * px }], hours(px));
    expect([...hidden]).toEqual([12]);
    expect(overlaps(tops.dhuhr, hours(px).filter((l) => !hidden.has(l.key)))).toBe(false);
  });

  it("first scroll: an hour before now, or the first timed item when earlier, with the now line kept on screen", () => {
    const axis = createTimeAxis({ pxPerHour: 48, collapsedSpans: [] });
    const px = (min: number) => axis.minuteToPx(min);
    // 11:58 now, first item 09:00: open at 09:00 (minus a 16px lead), not at 10:58.
    expect(smartScrollTop(axis, { nowMin: 718, firstMin: 540, fallbackMin: 300 }, 600)).toBe(Math.round(px(540) - 16));
    // First item later than now-1h: open an hour before now.
    expect(smartScrollTop(axis, { nowMin: 718, firstMin: 900, fallbackMin: 300 }, 600)).toBe(Math.round(px(658) - 16));
    // An item at 06:00 and now 20:00 in a 400px window: as early as the now line allows (now stays 48px above the bottom).
    expect(smartScrollTop(axis, { nowMin: 1200, firstMin: 360, fallbackMin: 300 }, 400)).toBe(Math.round(px(1200) - 400 + 48));
    // Another day (no now): the first item; nothing timed: the old fallback.
    expect(smartScrollTop(axis, { nowMin: null, firstMin: 540, fallbackMin: 300 }, 600)).toBe(Math.round(px(540) - 16));
    expect(smartScrollTop(axis, { nowMin: null, firstMin: null, fallbackMin: 300 }, 600)).toBe(initialScrollTop(axis, 300, 600));
    expect(smartScrollTop(axis, { nowMin: 20, firstMin: null, fallbackMin: 300 }, 600)).toBe(0);   // never above the top
  });

  it("first scroll ignores minutes inside a collapsed sleep span", () => {
    const axis = createTimeAxis({ pxPerHour: 48, collapsedSpans: [{ start: 0, end: 300 }] });
    expect(smartScrollTop(axis, { nowMin: null, firstMin: 120, fallbackMin: 330 }, 600)).toBe(initialScrollTop(axis, 330, 600));
  });

  it("counts the items that wrapped past the first row", () => {
    expect(hiddenAfterFirstRow([])).toBe(0);
    expect(hiddenAfterFirstRow([8, 8, 8])).toBe(0);
    expect(hiddenAfterFirstRow([8, 8, 9, 44, 44, 80])).toBe(3);   // 1px of sub-pixel jitter is still the first row
  });
});
