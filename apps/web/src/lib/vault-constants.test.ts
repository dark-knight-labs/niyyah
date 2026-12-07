import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { MODE_COLORS, resolveModeColor } from "@/lib/vault-constants";

const MODES = ["full", "yellow", "compressed", "minimal", "off", "ramadan", "fasting"];
const css = readFileSync(join(__dirname, "../app/globals.css"), "utf8");

/** Body of the first CSS rule block starting with `selector {`, or null. */
function block(selector: string): string | null {
  const at = css.indexOf(`${selector} {`);
  if (at < 0) return null;
  return css.slice(at, css.indexOf("}", at));
}

/** WCAG 2.1 relative luminance contrast ratio between two 6-digit hex colours. */
function contrast(a: string, b: string): number {
  const lum = (hex: string) => {
    const c = [1, 3, 5]
      .map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
      .map((x) => (x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4));
    return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
  };
  const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

describe("mode colours and accent contrast", () => {
  it("resolves every known mode to its CSS variable token", () => {
    for (const m of MODES) expect(resolveModeColor(m)).toBe(`var(--mode-${m})`);
  });

  it("resolves legacy alias and unknown modes to tokens", () => {
    expect(resolveModeColor("green")).toBe("var(--mode-full)");
    expect(resolveModeColor("nope")).toBe("var(--mode-unknown)");
  });

  it("keeps raw hex literals out of MODE_COLORS", () => {
    for (const v of Object.values(MODE_COLORS)) expect(v).toMatch(/^var\(--mode-[a-z]+\)$/);
  });

  it("defines every --mode-* token in light, dark and oled blocks", () => {
    for (const sel of [":root", '[data-theme="dark"]', ':root[data-skin="oled"]']) {
      const body = block(sel);
      expect(body, sel).not.toBeNull();
      for (const m of [...MODES, "unknown"]) {
        expect(body!, `${sel} --mode-${m}`).toMatch(new RegExp(`--mode-${m}:\\s*#[0-9a-f]{6};`, "i"));
      }
    }
  });

  it("keeps --accent-fg on --accent at WCAG AA (>= 4.5:1) in light and dark themes", () => {
    for (const sel of [":root", '[data-theme="dark"]']) {
      const body = block(sel);
      expect(body, sel).not.toBeNull();
      const accent = body!.match(/--accent:\s*(#[0-9a-f]{6});/i)?.[1];
      const fg = body!.match(/--accent-fg:\s*(#[0-9a-f]{6});/i)?.[1];
      expect(accent, `${sel} --accent`).toBeTruthy();
      expect(fg, `${sel} --accent-fg`).toBeTruthy();
      expect(contrast(accent!, fg!), `${sel} ${fg} on ${accent}`).toBeGreaterThanOrEqual(4.5);
    }
  });
});
