import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";

/**
 * PO-7 in a browser against the seeded API (run.sh): the Plan lens picker looks the same whichever lens is on (Matrix, Cards, Orbit,
 * Treemap); Orbit and Treemap corners (panel, search, pills, tiles) follow the skin's radius scale: square in Damex, round in Admin;
 * Settings says Focus, never Overview. Any browser console error fails the spec. PO7_SHOTS names a directory for proof screenshots.
 */
const API = process.env.E2E_API_URL ?? "http://localhost:8017";
const EMAIL = process.env.E2E_EMAIL ?? "e2e@niyyah.app";
const PASSWORD = process.env.E2E_PASSWORD ?? "e2e-pass-123";
const SHOTS = process.env.PO7_SHOTS?.trim() ?? "";
const LENSES = ["Matrix", "Cards", "Orbit", "Treemap"] as const;

let tokens: { access_token: string; refresh_token: string } | null = null;
const errors: string[] = [];

test.beforeEach(async ({ context, request, page }) => {
  errors.length = 0;
  page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
  page.on("pageerror", (e) => errors.push(String(e)));
  await page.route("**/api/v1/advisor/**", (route) => route.fulfill({ json: [] }));
  if (!tokens) { const r = await request.post(`${API}/api/v1/auth/login`, { data: { email: EMAIL, password: PASSWORD } }); expect(r.ok()).toBeTruthy(); tokens = await r.json(); }
  await context.addInitScript((t) => { localStorage.setItem("access_token", t.access_token); localStorage.setItem("refresh_token", t.refresh_token); }, tokens!);
  await page.emulateMedia({ reducedMotion: "reduce" });
});
test.afterEach(() => { expect(errors, "browser console errors").toEqual([]); });

async function shot(page: Page, name: string) {
  if (!SHOTS) return;
  mkdirSync(SHOTS, { recursive: true });
  await page.screenshot({ path: join(SHOTS, name) });
}

/** The look of a lens tab: what must not change from one lens to the next. */
async function tabLook(page: Page, name: string) {
  return page.getByRole("group", { name: "Plan lens" }).getByRole("button", { name, exact: true }).evaluate((b) => {
    const s = getComputedStyle(b);
    return [s.color, s.backgroundColor, s.borderBottomColor, s.borderBottomWidth, s.borderRadius, s.fontWeight, s.fontSize, s.fontFamily, s.paddingTop, s.paddingBottom, Math.round(b.getBoundingClientRect().height)].join(" | ");
  });
}

/** Corner radii of the Orbit/Treemap chrome on screen now: px numbers. */
async function radii(page: Page, selector: string) {
  return page.locator(selector).evaluateAll((els) => els.map((e) => {
    const s = getComputedStyle(e);
    return parseFloat(e instanceof SVGRectElement ? s.rx : s.borderTopLeftRadius) || 0;
  }));
}

for (const skin of ["damex", "admin"] as const) {
  test(`Plan lens picker: one active and one resting style across ${LENSES.join(", ")}; Orbit/Treemap corners follow the ${skin} radius scale`, async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 1000 });
    await page.goto(`/plan?skin=${skin}`);
    const picker = page.getByRole("group", { name: "Plan lens" });
    await expect(picker).toBeVisible({ timeout: 30_000 });
    const active = new Set<string>();
    const resting = new Set<string>();
    for (const lens of LENSES) {
      await picker.getByRole("button", { name: lens, exact: true }).click();
      await expect(picker.getByRole("button", { name: lens, exact: true })).toHaveAttribute("aria-pressed", "true");
      if (lens === "Orbit") await expect(page.locator(".vis-panel").first()).toBeVisible({ timeout: 30_000 });
      if (lens === "Treemap") await expect(page.locator("rect.vis-r-tile").first()).toBeAttached({ timeout: 30_000 });
      await page.mouse.move(0, 0);   // no hover on any tab
      active.add(await tabLook(page, lens));
      for (const other of LENSES.filter((l) => l !== lens)) resting.add(await tabLook(page, other));

      if (lens === "Orbit" || lens === "Treemap") {
        const chrome = await radii(page, ".vis-panel, .vis-float-tools input, .vis-float-tools button, .vis-pill, .vis-seg, .vis-buttons button");
        const tiles = lens === "Treemap" ? await radii(page, "rect.vis-r-tile") : [];
        expect(chrome.length, `${lens} chrome on screen`).toBeGreaterThan(0);
        if (skin === "damex") {
          expect(chrome.every((r) => r === 0), `${lens} chrome square in Damex: ${chrome}`).toBe(true);
          expect(tiles.every((r) => r === 0), `${lens} tiles square in Damex: ${tiles}`).toBe(true);
        } else {
          expect(chrome.some((r) => r > 0), `${lens} chrome round in Admin: ${chrome}`).toBe(true);
          expect(chrome.every((r) => r < 100), `no 999px pills in Admin: ${chrome}`).toBe(true);
          if (lens === "Treemap") expect(tiles.every((r) => r > 0)).toBe(true);
        }
        if (lens === "Treemap" && skin === "damex") await shot(page, "po-7-after-treemap.png");
      }
    }
    expect([...active], "the active tab looks the same on every lens").toHaveLength(1);
    expect([...resting], "a resting tab looks the same on every lens").toHaveLength(1);
  });
}

test("Settings says Focus, never Overview", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.goto("/settings");
  const calendars = page.locator("#calendars");
  await expect(calendars).toBeVisible({ timeout: 30_000 });
  await expect(calendars).toContainText("Events show on Focus and Calendar, with Join links");
  await expect(page.locator("body")).not.toContainText("Overview");
  await calendars.scrollIntoViewIfNeeded();
  await page.evaluate(() => window.scrollBy(0, -80));
  await shot(page, "po-7-after-settings.png");
});
