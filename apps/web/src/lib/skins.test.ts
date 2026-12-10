import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { SKINS } from "@/components/skin-switch";
import { applySkin, DEFAULT_SKIN, resolveSkin, SKIN_BOOT, SKIN_KEY } from "@/lib/skins";

const css = readFileSync(join(__dirname, "../app/globals.css"), "utf8");

/** The body of `selector { ... }` (the first block with exactly that selector), or null. */
function block(selector: string): string | null {
  const at = css.indexOf(`${selector} {`);
  if (at < 0) return null;
  return css.slice(at, css.indexOf("}", at));
}

/** The tokens a skin that starts from paper's values must set itself, or it would silently inherit paper's. */
const REQUIRED = ["--background", "--surface", "--foreground", "--muted", "--muted-foreground", "--border", "--rule", "--accent", "--accent-fg", "--accent-light", "--destructive", "--warn", "--warn-light"];

/** Run SKIN_BOOT against a fake page: the data-skin it leaves on <html> (null = none) and what it remembers. */
function boot(stored: Record<string, string>, search = "", initial: string | null = DEFAULT_SKIN): { skin: string | null; stored: Record<string, string> } {
  const store = { ...stored };
  let skin: string | null = initial;
  const html = { setAttribute: (_k: string, v: string) => { skin = v; }, removeAttribute: () => { skin = null; } };
  new Function("localStorage", "document", "location", "URLSearchParams", SKIN_BOOT)(
    { getItem: (k: string) => store[k] ?? null, setItem: (k: string, v: string) => { store[k] = v; } }, { documentElement: html }, { search }, URLSearchParams);
  return { skin, stored: store };
}

describe("skins", () => {
  it("has unique ids and makes damex the first skin and the default", () => {
    const ids = SKINS.map((s) => s.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids[0]).toBe("damex");
    expect(DEFAULT_SKIN).toBe("damex");
  });

  it("keeps every earlier skin selectable", () => {
    const ids = SKINS.map((s) => s.id);
    for (const id of ["paper", "admin", "artcraft", "minimal", "brutalist", "editorial", "oled", "nextup"]) expect(ids, id).toContain(id);
    expect(SKINS).toHaveLength(9);
    expect(SKINS[8].id).toBe("nextup");
  });

  it("has a :root[data-skin] block for every skin except paper", () => {
    for (const s of SKINS.filter((x) => x.id !== "paper")) expect(block(`:root[data-skin="${s.id}"]`), s.id).not.toBeNull();
  });

  it("sets every required token in both the light and the dark block of nextup", () => {
    for (const sel of [':root[data-skin="nextup"]', ':root[data-skin="nextup"][data-theme="dark"]']) {
      const body = block(sel);
      expect(body, sel).not.toBeNull();
      for (const t of REQUIRED) expect(body!, `${sel} ${t}`).toMatch(new RegExp(`${t}:\\s*#[0-9a-fA-F]{6};`));
    }
  });

  it("gives damex every required token (directly or as an alias of a raw Damex token) and the raw tokens in both blocks", () => {
    const light = block(':root[data-skin="damex"]')!;
    for (const t of REQUIRED) expect(light, t).toMatch(new RegExp(`${t}:\\s*(#[0-9a-fA-F]{6}|var\\(--[a-z0-9-]+\\));`));
    const raw = ["--paper", "--surface", "--surface-2", "--ink", "--muted-foreground", "--rule", "--line-strong", "--accent", "--accent-ink", "--accent-soft", "--ok", "--ok-soft", "--error", "--error-soft"];
    for (const sel of [':root[data-skin="damex"]', ':root[data-skin="damex"][data-theme="dark"]']) {
      const body = block(sel)!;
      for (const t of raw) expect(body, `${sel} ${t}`).toMatch(new RegExp(`${t}:\\s*#[0-9a-fA-F]{6};`));
    }
    expect(light).toMatch(/--muted:\s*var\(--surface-2\);/);
    expect(light).toMatch(/--control-border:\s*var\(--line-strong\);/);
    expect(light).toMatch(/--border:\s*var\(--rule\);/);
  });

  it("exposes accent-fg to Tailwind", () => {
    expect(css).toMatch(/--color-accent-fg:\s*var\(--accent-fg\);/);
  });
});

describe("skin boot", () => {
  it("opens in damex when nothing is remembered or the remembered value is unknown", () => {
    expect(boot({}).skin).toBe("damex");
    expect(boot({}, "", null).skin).toBe("damex");
    expect(boot({ [SKIN_KEY]: "sepia" }).skin).toBe("damex");
  });

  it("keeps a remembered skin, paper as no attribute", () => {
    expect(boot({ [SKIN_KEY]: "nextup" }).skin).toBe("nextup");
    expect(boot({ [SKIN_KEY]: "paper" }).skin).toBeNull();
  });

  it("takes ?skin= and remembers it", () => {
    const r = boot({ [SKIN_KEY]: "admin" }, "?skin=oled");
    expect(r.skin).toBe("oled");
    expect(r.stored[SKIN_KEY]).toBe("oled");
    expect(boot({}, "?skin=nope").skin).toBe("damex");
  });

  it("resolves and applies skins the same way in the client", () => {
    expect(resolveSkin(null)).toBe("damex");
    expect(resolveSkin("editorial")).toBe("editorial");
    const attrs: Record<string, string | null> = { "data-skin": "damex" };
    const root = { setAttribute: (k: string, v: string) => { attrs[k] = v; }, removeAttribute: (k: string) => { attrs[k] = null; } };
    applySkin(root, "paper");
    expect(attrs["data-skin"]).toBeNull();
    applySkin(root, "damex");
    expect(attrs["data-skin"]).toBe("damex");
  });
});
