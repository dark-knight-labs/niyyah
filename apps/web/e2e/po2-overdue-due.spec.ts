import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";

/**
 * PO-2 in a browser against the seeded API (run.sh): an open task past its due date with no scheduled date (a dated Obsidian 📅
 * import, seeded by e2e/seed.py) used to be in no view: Stash said "All caught up". It now shows in Focus's overdue hint and in Stash
 * with a red due marker, → Today moves it onto today's list (its due date kept, still marked late), and Archive takes it off for good.
 * Any browser console error fails the spec. PO2_SHOTS names a directory for proof screenshots; unset (CI) writes none.
 */
const API = process.env.E2E_API_URL ?? "http://localhost:8017";
const EMAIL = process.env.E2E_EMAIL ?? "e2e@niyyah.app";
const PASSWORD = process.env.E2E_PASSWORD ?? "e2e-pass-123";
const V = `${API}/api/v1/vault`;
const SHOTS = process.env.PO2_SHOTS?.trim() ?? "";
const PASSPORT = "Renew passport (imported)";
const TAXES = "File quarterly taxes (imported)";

// The first test reads the taxes row the second archives: run them in order, in one worker.
test.describe.configure({ mode: "serial" });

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
  await context.addInitScript((t) => {
    localStorage.setItem("access_token", t.access_token); localStorage.setItem("refresh_token", t.refresh_token); localStorage.removeItem("niy-desk-mode");
  }, tokens!);
});
test.afterEach(() => { expect(errors, "browser console errors").toEqual([]); });

type Item = { id: number; title: string; kind: string; day: string | null; due_on: string | null; scheduled_on: string | null; archived_at: string | null };
/** The item as the rollover read sees it (today plus everything overdue). */
async function rolled(request: APIRequestContext, title: string): Promise<Item | undefined> {
  const r = await request.get(`${V}/items?from=${isoIn(0)}&to=${isoIn(0)}&overdue_before=${isoIn(0)}`, { headers: headers() });
  expect(r.ok()).toBeTruthy();
  return ((await r.json()).items as Item[]).find((i) => i.kind === "task" && i.title === title);
}
async function shot(page: Page, name: string) {
  if (!SHOTS) return;
  mkdirSync(SHOTS, { recursive: true });
  await page.screenshot({ path: join(SHOTS, name) });
}
const stashRow = (page: Page, title: string) => page.getByTestId("stash-overdue").locator("[data-rollover-row]", { hasText: title });

test("a past-due import with no scheduled date shows as overdue in Focus and Stash; → Today keeps its due date and survives a reload", async ({ page, request }) => {
  const due = isoIn(-3);
  expect(await rolled(request, PASSPORT)).toMatchObject({ day: due, due_on: due, scheduled_on: null });

  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/");
  await expect(page.locator("[data-desk]")).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId("overdue-hint")).toContainText("overdue from earlier");

  await page.goto("/stash?tab=overdue");
  const line = stashRow(page, PASSPORT);
  await expect(line).toBeVisible();
  const badge = line.getByTestId("item-due");
  await expect(badge).toHaveAttribute("data-overdue", "true");
  await expect(badge).toContainText("Due ");
  await expect(stashRow(page, TAXES).getByTestId("item-due")).toHaveAttribute("data-overdue", "true");
  await shot(page, "po-2-after-overdue.png");

  await line.getByRole("button", { name: `Today: ${PASSPORT}` }).click();
  await expect(stashRow(page, PASSPORT)).toHaveCount(0);
  await expect.poll(async () => { const i = await rolled(request, PASSPORT); return i && [i.day, i.scheduled_on, i.due_on]; }).toEqual([isoIn(0), isoIn(0), due]);

  // On Focus it is a today item now, still marked late by its due date; a reload changes nothing.
  for (const pass of [0, 1]) {
    if (pass) await page.reload(); else await page.goto("/");
    const row = page.locator("li[data-desk-row]", { hasText: PASSPORT });
    await expect(row).toBeVisible({ timeout: 30_000 });
    await expect(row.getByTestId("item-due")).toHaveAttribute("data-overdue", "true");
  }
  await shot(page, "po-2-after-focus.png");
  await page.goto("/stash?tab=overdue");
  await expect(stashRow(page, TAXES)).toBeVisible();
  await expect(stashRow(page, PASSPORT)).toHaveCount(0);
});

test("Archive takes a past-due import off the overdue list for good", async ({ page, request }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/stash?tab=overdue");
  const line = stashRow(page, TAXES);
  await expect(line).toBeVisible({ timeout: 30_000 });
  await line.getByRole("button", { name: `Archive: ${TAXES}` }).click();
  await expect(stashRow(page, TAXES)).toHaveCount(0);
  await expect.poll(async () => (await rolled(request, TAXES))?.title ?? null).toBeNull();
  await page.reload();
  await expect(page.getByTestId("stash-overdue")).toBeVisible({ timeout: 30_000 });
  await expect(stashRow(page, TAXES)).toHaveCount(0);
  const a = await request.get(`${V}/archive?q=${encodeURIComponent(TAXES)}`, { headers: headers() });
  expect(((await a.json()).items as Item[]).some((i) => i.title === TAXES)).toBe(true);
});
