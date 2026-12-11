import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type APIRequestContext, type Locator, type Page } from "@playwright/test";

/**
 * PO-5 in a browser against the seeded API (run.sh): on a 390×844 phone the calendar bar is one row (‹ date › · view · + · …) and the
 * grid starts within 140px of the app header; all-day chips past one row wait behind "+N all-day ▾"; prayer chips never overlap an
 * hour label (Day grid, phone and desktop) and the now-line never crosses a label or paints over a chip; the first scroll shows the
 * first timed item (Day grid at 390 and 1024, Week grid at 1024). The browser clock is pinned to 13:00 Dhaka today. Any browser
 * console error fails the spec. PO5_SHOTS names a directory for proof screenshots; unset writes none.
 */
const API = process.env.E2E_API_URL ?? "http://localhost:8017";
const EMAIL = process.env.E2E_EMAIL ?? "e2e@niyyah.app";
const PASSWORD = process.env.E2E_PASSWORD ?? "e2e-pass-123";
const V = `${API}/api/v1/vault`;
const SHOTS = process.env.PO5_SHOTS?.trim() ?? "";

let tokens: { access_token: string; refresh_token: string } | null = null;
const errors: string[] = [];
const headers = () => ({ Authorization: `Bearer ${tokens!.access_token}` });
const isoIn = (offset = 0) => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Dhaka" }).format(new Date(Date.now() + offset * 86_400_000));
const tag = Date.now().toString(36);
const made: number[] = [];

test.describe.configure({ mode: "serial" });

test.beforeAll(async ({ request }) => {
  const r = await request.post(`${API}/api/v1/auth/login`, { data: { email: EMAIL, password: PASSWORD } });
  expect(r.ok()).toBeTruthy();
  tokens = await r.json();
  // An early timed item (09:00) the first scroll must show, and six all-day items: more than one phone row.
  made.push(await add(request, { day: isoIn(0), text: `PO5 early standup ${tag}`, start_min: 540, end_min: 600 }));
  for (const n of [1, 2, 3, 4, 5, 6]) made.push(await add(request, { day: isoIn(0), text: `PO5 all-day errand number ${n} ${tag}` }));
});

test.afterAll(async ({ request }) => {
  for (const id of made) await request.delete(`${V}/items/${id}`, { headers: headers() }).catch(() => undefined);
});

test.beforeEach(async ({ context, page }) => {
  errors.length = 0;
  page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
  page.on("pageerror", (e) => errors.push(String(e)));
  await page.route("**/api/v1/advisor/**", (route) => route.fulfill({ json: [] }));
  await page.clock.setFixedTime(new Date(`${isoIn(0)}T13:00:00+06:00`));
  await context.addInitScript((t) => {
    localStorage.setItem("access_token", t.access_token);
    localStorage.setItem("refresh_token", t.refresh_token);
    if (!sessionStorage.getItem("po5-init")) {
      localStorage.removeItem("niy-cal-zoom");
      localStorage.removeItem("niy-cal-collapse-sleep");
      sessionStorage.setItem("po5-init", "1");
    }
  }, tokens!);
});
test.afterEach(() => { expect(errors, "browser console errors").toEqual([]); });

async function add(request: APIRequestContext, body: Record<string, unknown>) {
  const r = await request.post(`${V}/items`, { headers: headers(), data: body });
  expect(r.ok(), await r.text()).toBeTruthy();
  return ((await r.json()) as { id: number }).id;
}

async function shot(page: Page, name: string) {
  if (!SHOTS) return;
  mkdirSync(SHOTS, { recursive: true });
  await page.screenshot({ path: join(SHOTS, name) });
}

async function openCalendar(page: Page, view: "day-grid" | "week-grid") {
  await page.addInitScript((v) => localStorage.setItem("niy-calendar-view", v), view);
  await page.goto("/calendar");
  const scroller = page.getByTestId(view === "day-grid" ? "day-grid-scroller" : "week-grid-scroller");
  await expect(scroller).toBeVisible({ timeout: 30_000 });
  await expect(page.locator("[data-item]").filter({ hasText: `PO5 early standup ${tag}` }).first()).toBeAttached({ timeout: 15_000 });
  return scroller;
}

/** Every prayer chip / visible hour label / now-line pair that overlaps, and any chip the now-line dot paints over. */
async function collisions(page: Page) {
  return page.evaluate(() => {
    const box = (e: Element) => e.getBoundingClientRect();
    const hit = (a: DOMRect, b: DOMRect) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
    const chips = [...document.querySelectorAll("[data-prayer-chip]")];
    const labels = [...document.querySelectorAll("[data-hour-label]")];
    const line = document.querySelector('[data-testid="day-now-line"]');
    const out: string[] = [];
    for (const c of chips) for (const l of labels) if (hit(box(c), box(l))) out.push(`${c.getAttribute("data-prayer-chip")} × ${l.getAttribute("data-hour-label")}:00`);
    if (line) {
      for (const t of [...chips, ...labels]) if (hit(box(line), box(t))) out.push(`now-line × ${t.getAttribute("data-prayer-chip") ?? t.getAttribute("data-hour-label")}`);
      const dot = line.firstElementChild;
      for (const c of chips) {
        if (!dot || !hit(box(dot), box(c))) continue;
        const d = box(dot);
        const top = document.elementFromPoint(d.left + d.width / 2, d.top + d.height / 2);
        if (!top || !c.contains(top)) out.push(`now-dot over ${c.getAttribute("data-prayer-chip")}`);
      }
    }
    return { out, chips: chips.length, labels: labels.length };
  });
}

/** The early item sits inside the scroller's visible rect. */
async function firstItemShown(scroller: Locator) {
  const item = scroller.locator("[data-item]").filter({ hasText: `PO5 early standup ${tag}` }).first();
  const [s, i] = [await scroller.boundingBox(), await item.boundingBox()];
  expect(s && i).toBeTruthy();
  expect(i!.y, "first timed item below the scroller top").toBeGreaterThanOrEqual(s!.y - 1);
  expect(i!.y + Math.min(i!.height, 20), "first timed item above the scroller bottom").toBeLessThanOrEqual(s!.y + s!.height + 1);
}

test("phone 390×844: one-row bar, grid within 140px of the header, all-day collapsed, the … sheet holds Today/sleep/zoom/quick add", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const scroller = await openCalendar(page, "day-grid");
  const bar = page.locator("[data-cal-bar-phone]");
  await expect(bar).toBeVisible();
  expect((await bar.boundingBox())!.height, "one row").toBeLessThan(56);
  await expect(bar.getByRole("group", { name: "Scope" })).toHaveCount(0);
  await expect(page.getByTestId("cal-view-menu-label")).toHaveText("Day");

  // All-day: one row, the rest behind the toggle; expanding shows them and collapses back.
  const strip = page.locator(`[data-allday-strip="${isoIn(0)}"]`);
  const toggle = strip.locator("[data-allday-toggle]");
  await expect(toggle).toHaveText(/^\+\d+ all-day/);
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  const hidden = Number(await strip.getAttribute("data-allday-hidden"));
  expect(hidden).toBeGreaterThan(0);
  const header = await page.locator("header").first().boundingBox();
  const grid = await scroller.boundingBox();
  expect(grid!.y - (header!.y + header!.height), "grid starts ≤140px under the header").toBeLessThanOrEqual(140);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);

  await firstItemShown(scroller);
  const c = await collisions(page);
  expect(c.chips).toBeGreaterThan(0);
  expect(c.out, "prayer chip / hour label / now-line overlaps at 390").toEqual([]);
  await shot(page, "po-5-after-calendar-mobile.png");

  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
  await expect(toggle).toHaveText(/Less/);
  await expect(strip).not.toHaveAttribute("data-allday-hidden");
  await expect(strip.getByText(`PO5 all-day errand number 6 ${tag}`)).toBeVisible();
  await toggle.click();
  await expect(strip).toHaveAttribute("data-allday-hidden", String(hidden));

  // The … sheet: Today, sleep, zoom and quick add live here on a phone.
  await bar.getByRole("button", { name: /^View options/ }).click();
  const sheet = page.getByRole("group", { name: "View options" });
  await expect(sheet.getByTestId("cal-today-btn")).toBeVisible();
  await expect(sheet.getByTestId("cal-sleep-toggle")).toBeVisible();
  await expect(sheet.getByTestId("cal-zoom")).toBeVisible();
  await expect(sheet.locator("#quick-add-title")).toBeVisible();
  const s = await sheet.boundingBox();
  expect(s!.x).toBeGreaterThanOrEqual(0);
  expect(s!.x + s!.width).toBeLessThanOrEqual(390);
  await page.keyboard.press("Escape");
  await expect(sheet).toHaveCount(0);

  // The View menu switches Day → Week and back.
  await bar.getByRole("button", { name: /^View: / }).click();
  await page.getByRole("group", { name: "Views" }).getByRole("button", { name: "Week", exact: true }).click();
  await expect(page.getByTestId("cal-view-menu-label")).toHaveText("Week");
});

test("desktop 1440 dark Day grid: bar unchanged (Scope + inline quick add), no chip/label/now-line overlap, first item in view", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.emulateMedia({ colorScheme: "dark" });
  await page.addInitScript(() => localStorage.setItem("niy-theme", "dark"));
  const scroller = await openCalendar(page, "day-grid");
  const bar = page.locator("[data-cal-bar]");
  await expect(bar).not.toHaveAttribute("data-cal-bar-phone");
  await expect(bar.getByRole("group", { name: "Scope" })).toBeVisible();
  await expect(page.locator("#quick-add-title")).toBeVisible();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  await firstItemShown(scroller);
  const c = await collisions(page);
  expect(c.chips).toBeGreaterThan(0);
  expect(c.labels).toBeGreaterThan(0);
  expect(c.out, "prayer chip / hour label / now-line overlaps at 1440").toEqual([]);
  await shot(page, "po-5-after-calendar-day-dark.png");
});

test("1024: Day grid and Week grid open scrolled to the first timed item; zoomed out, chips still clear the labels", async ({ page }) => {
  await page.setViewportSize({ width: 1024, height: 768 });
  const day = await openCalendar(page, "day-grid");
  await firstItemShown(day);
  expect((await collisions(page)).out).toEqual([]);
  // Compact zoom: hour rows are tight; a chip may hide a label, never cover one.
  await page.evaluate(() => localStorage.setItem("niy-cal-zoom", "32"));
  await page.reload();
  await expect(page.getByTestId("day-grid-scroller")).toHaveAttribute("data-zoom-px", "32", { timeout: 30_000 });
  await expect(page.locator("[data-prayer-chip]").first()).toBeVisible();
  expect((await collisions(page)).out, "overlaps at Compact zoom").toEqual([]);
  await page.evaluate(() => localStorage.removeItem("niy-cal-zoom"));

  const week = await openCalendar(page, "week-grid");
  await firstItemShown(week);
});
