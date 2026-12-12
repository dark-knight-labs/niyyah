/**
 * Static contrast gate for the Damex skin (editorial-ink-themes REV 5), read from globals.css itself: change a token there and this
 * recomputes every pair. Text floor 4.6 (WCAG 4.5 + margin) for every text colour on every fill the skin defines, soft fills included;
 * 3.0 for control outlines (--line-strong) and the focus ring on paper and surface. Also checks the no-JS dark fallback matches night.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const css = readFileSync(join(__dirname, "../app/globals.css"), "utf8");

function body(selector: string): string {
  const at = css.indexOf(`${selector} {`);
  if (at < 0) throw new Error(`no block ${selector}`);
  return css.slice(at + selector.length + 2, css.indexOf("}", at));
}

/** Token -> value of one block, with `var(--x)` aliases resolved against `base` and the block itself. */
function tokens(text: string, base: Record<string, string> = {}): Record<string, string> {
  const out: Record<string, string> = { ...base };
  for (const m of text.matchAll(/(--[\w-]+):\s*([^;]+);/g)) out[m[1]] = m[2].trim();
  const resolve = (v: string, depth = 0): string => {
    const ref = v.match(/^var\((--[\w-]+)\)$/);
    return ref && depth < 8 ? resolve(out[ref[1]] ?? v, depth + 1) : v;
  };
  for (const k of Object.keys(out)) out[k] = resolve(out[k]);
  return out;
}

function lum(hex: string): number {
  const h = hex.replace("#", "");
  const c = [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16) / 255).map((x) => (x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4));
  return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
}
function ratio(a: string, b: string): number {
  const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

const LIGHT_SEL = ':root[data-skin="damex"]';
const DARK_SEL = ':root[data-skin="damex"][data-theme="dark"]';
const light = tokens(body(LIGHT_SEL));
// The dark block only overrides raw tokens; Niyyah's aliases come from the light block (same element), so resolve them over the dark values.
const darkRaw = tokens(body(DARK_SEL));
const dark = tokens(body(LIGHT_SEL).replace(/(--[\w-]+):\s*#[0-9a-fA-F]{6};/g, ""), darkRaw);

const TEXT = ["--ink", "--foreground", "--muted-foreground", "--accent", "--ok", "--error", "--destructive", "--warn"];
const FILLS = ["--paper", "--background", "--surface", "--surface-2", "--muted", "--accent-soft", "--accent-light", "--ok-soft", "--error-soft", "--warn-light"];

const SPEC = {
  light: { "--paper": "#FCFAFC", "--surface": "#F5F3EE", "--surface-2": "#E6E3DC", "--ink": "#0A0A0A", "--muted-foreground": "#5C5C62", "--rule": "#CFCCC2", "--line-strong": "#8A8680", "--accent": "#7D3A66", "--accent-ink": "#FCFAFC", "--accent-soft": "#F3E6EE", "--ok": "#28643D", "--ok-soft": "#E2EDE4", "--error": "#B53629", "--error-soft": "#FBECE8" },
  dark: { "--paper": "#0E0F11", "--surface": "#16181C", "--surface-2": "#1E2127", "--ink": "#ECE7DD", "--muted-foreground": "#8A8F98", "--rule": "#24272C", "--line-strong": "#646B75", "--accent": "#E8A33D", "--accent-ink": "#0E0F11", "--accent-soft": "#2A2215", "--ok": "#5FB98A", "--ok-soft": "#14261E", "--error": "#F07167", "--error-soft": "#2B1717" },
} as const;

describe.each([["light", light], ["dark", dark]] as const)("damex %s", (name, t) => {
  it("uses the exact REV 5 token values", () => {
    for (const [k, v] of Object.entries(SPEC[name])) expect(t[k]?.toUpperCase(), `${name} ${k}`).toBe(v);
  });

  it("maps Niyyah's names onto the Damex tokens", () => {
    expect(t["--background"]).toBe(t["--paper"]);
    expect(t["--foreground"]).toBe(t["--ink"]);
    expect(t["--muted"]).toBe(t["--surface-2"]);
    expect(t["--border"]).toBe(t["--rule"]);
    expect(t["--control-border"]).toBe(t["--line-strong"]);
    expect(t["--focus"]).toBe(t["--accent"]);
    expect(t["--accent-fg"]).toBe(t["--accent-ink"]);
    expect(t["--accent-light"]).toBe(t["--accent-soft"]);
    expect(t["--destructive"]).toBe(t["--error"]);
  });

  it.each(TEXT.flatMap((fg) => FILLS.map((bg) => [fg, bg])))("text %s on %s >= 4.6", (fg, bg) => {
    expect(ratio(t[fg], t[bg]), `${name} ${fg} ${t[fg]} on ${bg} ${t[bg]}`).toBeGreaterThanOrEqual(4.6);
  });

  it("accent-ink on accent >= 4.6", () => {
    expect(ratio(t["--accent-ink"], t["--accent"])).toBeGreaterThanOrEqual(4.6);
  });

  it.each([["--line-strong", "--paper"], ["--line-strong", "--surface"], ["--focus", "--paper"], ["--focus", "--surface"], ["--control-border", "--background"]])(
    "outline %s on %s >= 3.0", (fg, bg) => {
      expect(ratio(t[fg], t[bg]), `${name} ${fg} on ${bg}`).toBeGreaterThanOrEqual(3);
    });
});

describe("damex dark fallback", () => {
  it("repeats the night pair exactly for a dark OS before a theme is chosen", () => {
    const media = css.slice(css.indexOf('@media (prefers-color-scheme: dark) {\n  :root[data-skin="damex"]:not([data-theme])'));
    const fallback = tokens(media.slice(media.indexOf("{", media.indexOf(":root")) + 1, media.indexOf("}")));
    expect(fallback).toEqual(darkRaw);
  });

  it("fails a known bad value (the REV 4 error red on surface-2), so the gate really gates", () => {
    expect(ratio("#C43D2F", SPEC.light["--surface-2"])).toBeLessThan(4.6);
  });
});

describe.each([["light", light], ["dark", dark]] as const)("damex %s: B-165 iteration 2 visuals", (name, t) => {
  // Text the vessel, matrix, sweep, archive and rhythm strip draw, on the fill under it.
  it.each([
    ["--error", "--paper"], ["--muted-foreground", "--paper"], ["--foreground", "--accent-soft"], ["--muted-foreground", "--accent-soft"],
    ["--foreground", "--surface"], ["--muted-foreground", "--surface"], ["--background", "--foreground"],
  ])("text %s on %s >= 4.6", (fg, bg) => {
    expect(ratio(t[fg], t[bg]), `${name} ${fg} on ${bg}`).toBeGreaterThanOrEqual(4.6);
  });
  // Marks that carry meaning (vessel fill, ceiling hairline, ■ done, □ open, rhythm line) against paper and the tinted today column.
  // --line-strong on --accent-soft is 2.99:1, so today's hollow □ uses --muted-foreground instead (domino-matrix.tsx Glyphs).
  it.each([["--accent", "--paper"], ["--accent", "--accent-soft"], ["--foreground", "--paper"], ["--line-strong", "--paper"], ["--muted-foreground", "--accent-soft"], ["--accent", "--surface"]])(
    "mark %s on %s >= 3.0", (fg, bg) => {
      expect(ratio(t[fg], t[bg]), `${name} ${fg} on ${bg}`).toBeGreaterThanOrEqual(3);
    });
});

describe("B-165 studio token contract", () => {
  const files = ["orbit-3d.ts", "orbit-canvas.ts", "attention-sankey.ts", "backlog-treemap.ts",
    ...["niyyah-orbit", "attention-sankey", "backlog-treemap", "visual-actions", "visual-studio"].map(name => "../components/visuals/" + name + ".tsx")];
  it.each(files)("%s draws from the active skin", file => {
    expect(readFileSync(join(__dirname,file),"utf8")).not.toMatch(/#[a-f\d]{3,8}\b|\b(?:rgba?|hsla?)\s*\(/i);
  });
});

describe("B-166 calendar/focus/habits/stash token contract", () => {
  const files = [
    "calendar-layout.ts",
    "capture-meta.ts",
    "routine.ts",
    "../hooks/use-live-timer.ts",
    "../app/(app)/layout.tsx",
    "../app/(app)/page.tsx",
    "../app/(app)/calendar/page.tsx",
    "../app/(app)/habits/page.tsx",
    "../components/progress/habit-weeks.tsx",
    "../app/(app)/stash/page.tsx",
    "../components/calendar/calendar-toolbar.tsx",
    "../components/calendar/calendar-view.tsx",
    "../components/calendar/day-grid.tsx",
    "../components/calendar/grid-popovers.tsx",
    "../components/calendar/item-panel.tsx",
    "../components/routine/fullscreen-clock.tsx",
    "../components/routine/routine-ring.tsx",
    "../components/routine/day-preview.tsx",
    "../components/routine/week-calendar.tsx",
    "../components/routine/calendar-parts.tsx",
    "../components/routine/item-card.tsx",
    "../components/focus/weekly-agenda.tsx",
    "../components/focus/goals-summary.tsx",
    "../components/focus/agenda-row.tsx",
    "../components/focus/today-schedule.tsx",
    "../components/focus/focus-desk.tsx",
    "../components/desk/desk-sheets.tsx",
  ];
  it.each(files)("%s uses semantic CSS tokens only (zero hex/rgb/hsl literals)", (file) => {
    expect(readFileSync(join(__dirname, file), "utf8")).not.toMatch(/#[a-f\d]{3,8}\b|\b(?:rgba?|hsla?)\s*\(/i);
  });
});
