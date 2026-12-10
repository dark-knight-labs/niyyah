import { describe, expect, it } from "vitest";
import { resolveTheme, THEME_BOOT, THEME_KEY } from "@/lib/theme";
import { SKIN_BOOT, SKIN_KEY } from "@/lib/skins";

/** Run THEME_BOOT against a fake page: the attributes it sets on <html> before first paint. */
function boot(stored: Record<string, string>, prefersDark: boolean): Record<string, string> {
  const attrs: Record<string, string> = {};
  const html = { dataset: {} as Record<string, string>, setAttribute: (k: string, v: string) => { attrs[k] = v; } };
  new Function("localStorage", "document", "matchMedia", THEME_BOOT)(
    { getItem: (k: string) => stored[k] ?? null }, { documentElement: html }, () => ({ matches: prefersDark }));
  return { ...attrs, ...(html.dataset.themePreference ? { preference: html.dataset.themePreference } : {}) };
}
const signedIn = (choice?: string) => ({ access_token: "t", ...(choice ? { [THEME_KEY]: choice } : {}) });

describe("theme", () => {
  it("resolves a choice: system follows the OS, light and dark do not", () => {
    expect(resolveTheme("system", true)).toBe("dark");
    expect(resolveTheme("system", false)).toBe("light");
    expect(resolveTheme("dark", false)).toBe("dark");
    expect(resolveTheme("light", true)).toBe("light");
  });
  it("opens in the remembered theme before first paint", () => {
    expect(boot(signedIn("dark"), false)).toEqual({ "data-theme": "dark", preference: "dark" });
    expect(boot(signedIn("system"), true)).toEqual({ "data-theme": "dark", preference: "system" });
  });
  it("keeps a remembered light theme light under a dark OS", () => {
    expect(boot(signedIn("light"), true)).toEqual({ "data-theme": "light", preference: "light" });
  });
  it("leaves the page alone on a first visit or an unknown value, and follows the system when signed out", () => {
    expect(boot(signedIn(), true)).toEqual({});
    expect(boot(signedIn("sepia"), true)).toEqual({});
    expect(boot({ [THEME_KEY]: "dark" }, false)).toEqual({ "data-theme": "light", preference: "system" });
    expect(boot({}, true)).toEqual({ "data-theme": "dark", preference: "system" });
  });
  it("runs together with the skin boot (as the root layout does): a first visit is Damex, its night pair in dark, with no flash", () => {
    const attrs: Record<string, string> = { "data-skin": "damex" };
    const html = { dataset: {} as Record<string, string>, setAttribute: (k: string, v: string) => { attrs[k] = v; }, removeAttribute: (k: string) => { delete attrs[k]; } };
    const run = (stored: Record<string, string>, dark: boolean) => new Function("localStorage", "document", "matchMedia", "location", "URLSearchParams", THEME_BOOT + SKIN_BOOT)(
      { getItem: (k: string) => stored[k] ?? null, setItem: () => undefined }, { documentElement: html }, () => ({ matches: dark }), { search: "" }, URLSearchParams);
    run({}, true);
    expect(attrs).toEqual({ "data-skin": "damex", "data-theme": "dark" });
    run({ access_token: "t", [THEME_KEY]: "light", [SKIN_KEY]: "paper" }, true);
    expect(attrs).toEqual({ "data-theme": "light" });
  });
});
