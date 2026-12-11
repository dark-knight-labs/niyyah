import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";

/**
 * PO-4 in a browser against the seeded API (run.sh): /habits carries the 12-week consistency grid Progress has, each habit's streak
 * (current and best), its 4-week target rate and its gate in words; the check-in rows get a 7-day dot strip; the legend on both
 * pages names no colour. Any browser console error fails the spec. PO4_SHOTS names a directory for proof screenshots; unset writes none.
 */
const API = process.env.E2E_API_URL ?? "http://localhost:8017";
const EMAIL = process.env.E2E_EMAIL ?? "e2e@niyyah.app";
const PASSWORD = process.env.E2E_PASSWORD ?? "e2e-pass-123";
const V = `${API}/api/v1/vault`;
const SHOTS = process.env.PO4_SHOTS?.trim() ?? "";

let tokens: { access_token: string; refresh_token: string } | null = null;
const errors: string[] = [];
const headers = () => ({ Authorization: `Bearer ${tokens!.access_token}` });
const isoIn = (offset = 0) => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Dhaka" }).format(new Date(Date.now() + offset * 86_400_000));

test.beforeEach(async ({ context, request, page }) => {
  errors.length = 0;
  page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
  page.on("pageerror", (e) => errors.push(String(e)));
  await page.route("**/api/v1/advisor/**", (route) => route.fulfill({ json: [] }));
  if (!tokens) { const r = await request.post(`${API}/api/v1/auth/login`, { data: { email: EMAIL, password: PASSWORD } }); expect(r.ok()).toBeTruthy(); tokens = await r.json(); }
  await context.addInitScript((t) => { localStorage.setItem("access_token", t.access_token); localStorage.setItem("refresh_token", t.refresh_token); }, tokens!);
});
test.afterEach(() => { expect(errors, "browser console errors").toEqual([]); });

async function shot(page: Page, name: string, fullPage = false) {
  if (!SHOTS) return;
  mkdirSync(SHOTS, { recursive: true });
  await page.screenshot({ path: join(SHOTS, name), fullPage });
}

test("Habits shows streaks, the 7-day strip, the 12-week grid and the gate in words; the legend names no colour", async ({ page, request }) => {
  const name = `Walk after Asr ${Date.now().toString(36)}`;
  const made = await request.post(`${V}/habits`, { headers: headers(), data: { name, block: "soul" } });
  expect(made.ok(), await made.text()).toBeTruthy();
  const id = ((await made.json()).habits as { id: number; name: string }[]).find((h) => h.name === name)!.id;
  try {
    // Today and yesterday checked, two days ago missed, the four days before checked: a 2-day streak, best 4.
    for (const back of [0, 1, 3, 4, 5, 6]) {
      const r = await request.put(`${V}/habits/${id}/check`, { headers: headers(), data: { day: isoIn(-back), level: back === 4 ? "min" : "done" } });
      expect(r.ok(), await r.text()).toBeTruthy();
    }
    await page.setViewportSize({ width: 1440, height: 1100 });
    await page.goto("/habits");
    const strip = page.getByTestId("habits-today-strip");
    const checkin = strip.locator(`[data-habit-checkin="${id}"]`);
    await expect(checkin).toBeVisible({ timeout: 30_000 });
    await expect(checkin.locator("[data-day-dots]")).toHaveAttribute("data-day-dots", "6");
    await expect(checkin.locator("[data-level]")).toHaveCount(7);
    await expect(checkin.locator("[data-level]").last()).toHaveAttribute("data-level", "done");   // today, last
    await expect(checkin.locator("[data-habit-streak]")).toHaveText("2d");
    await expect(checkin.locator("[data-gate-label]")).toHaveAttribute("title", /8 weeks in a row at the gate moves it On Rails/);

    const table = page.getByRole("region", { name: "Habit consistency" });
    const row = table.locator(`[data-habit-weeks="${id}"]`);
    await expect(row.getByRole("listitem")).toHaveCount(12);
    expect(await row.locator('[data-week-gate="none"], [data-week-gate="some"], [data-week-gate="met"], [data-week-gate="before"]').count()).toBe(12);
    // Made today: the empty weeks before it began are not misses; this week (and last, back-dated) hold checks.
    expect(await row.locator('[data-week-gate="before"]').count()).toBeGreaterThanOrEqual(9);
    await expect(row.locator('[data-week-gate="none"]')).toHaveCount(0);
    await expect(row.locator("[data-habit-streak]")).toHaveText("2d · best 4d");
    await expect(row.locator("[data-habit-rate]")).toHaveText(/^4-wk rate: (new|\d+%)$/);
    await expect(row.locator("[data-gate-label]")).toHaveText(/^Week \d of 8$/);
    await expect(row.locator("[data-gate-label]")).toHaveAttribute("title", /A week reaches the gate at 80% of the target \(every day\)/);
    await expect(table.getByTestId("habit-weeks-legend")).toHaveText(/Filled: reached the gate/);
    await expect(page.getByTestId("habit-gate-note")).toContainText("Week 3 of 8");
    // The board region keeps its own name: one "Habits" region on the page.
    await expect(page.getByRole("region", { name: "Habits", exact: true })).toHaveCount(1);
    await row.scrollIntoViewIfNeeded();
    await shot(page, "po-4-after-habits.png");
    await page.emulateMedia({ colorScheme: "dark" });
    await shot(page, "po-4-after-habits-dark.png");
    await page.emulateMedia({ colorScheme: "light" });

    await page.setViewportSize({ width: 390, height: 844 });
    await expect(row.locator("[data-habit-streak]")).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth), "no sideways overflow at 390").toBeLessThanOrEqual(0);
    await row.scrollIntoViewIfNeeded();
    await shot(page, "po-4-after-habits-390.png");

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/progress");
    const legend = page.getByRole("region", { name: "Habits" }).getByTestId("habit-weeks-legend");
    await expect(legend).toHaveText(/Filled: reached the gate/, { timeout: 30_000 });
    await expect(legend).not.toContainText(/green/i);
  } finally {
    await request.delete(`${V}/habits/${id}`, { headers: headers() });
  }
});
