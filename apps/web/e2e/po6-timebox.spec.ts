import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";

/**
 * PO-6 in a browser against the seeded API (run.sh): an untimed Focus row goes into the next free slot today with Shift+T or its clock
 * button (start on the 5-minute grid, as long as its estimate, 30 min by default), the row and the rail ring show it at once, /calendar
 * shows it in the Day grid, and Undo (5 s) takes the time back off. With no free slot left (23:45) a calm note says so and the item
 * keeps no time. The browser clock is pinned (Dhaka). Any browser console error fails the spec. PO6_SHOTS names a directory for proof
 * screenshots; unset writes none.
 */
const API = process.env.E2E_API_URL ?? "http://localhost:8017";
const EMAIL = process.env.E2E_EMAIL ?? "e2e@niyyah.app";
const PASSWORD = process.env.E2E_PASSWORD ?? "e2e-pass-123";
const V = `${API}/api/v1/vault`;
const SHOTS = process.env.PO6_SHOTS?.trim() ?? "";

let tokens: { access_token: string; refresh_token: string } | null = null;
const errors: string[] = [];
const headers = () => ({ Authorization: `Bearer ${tokens!.access_token}` });
const isoIn = (offset = 0) => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Dhaka" }).format(new Date(Date.now() + offset * 86_400_000));
const tag = Date.now().toString(36);
const made: number[] = [];
type Item = { id: number; title: string; scheduled_on: string | null; start_min: number | null; end_min: number | null };

test.describe.configure({ mode: "serial" });

test.beforeAll(async ({ request }) => {
  const r = await request.post(`${API}/api/v1/auth/login`, { data: { email: EMAIL, password: PASSWORD } });
  expect(r.ok()).toBeTruthy();
  tokens = await r.json();
});
test.afterAll(async ({ request }) => {
  for (const id of made) await request.delete(`${V}/items/${id}`, { headers: headers() }).catch(() => undefined);
});

test.beforeEach(async ({ context, page }) => {
  errors.length = 0;
  page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
  page.on("pageerror", (e) => errors.push(String(e)));
  await page.route("**/api/v1/advisor/**", (route) => route.fulfill({ json: [] }));
  await context.addInitScript((t) => {
    localStorage.setItem("access_token", t.access_token);
    localStorage.setItem("refresh_token", t.refresh_token);
    localStorage.setItem("niy-calendar-view", "day-grid");
  }, tokens!);
});
test.afterEach(() => { expect(errors, "browser console errors").toEqual([]); });

async function add(request: APIRequestContext, text: string, extra: Record<string, unknown> = {}) {
  const r = await request.post(`${V}/items`, { headers: headers(), data: { day: isoIn(0), text, ...extra } });
  expect(r.ok(), await r.text()).toBeTruthy();
  const id = ((await r.json()) as { id: number }).id;
  made.push(id);
  return id;
}

async function item(request: APIRequestContext, id: number): Promise<Item> {
  const r = await request.get(`${V}/items?from=${isoIn(-1)}&to=${isoIn(1)}`, { headers: headers() });
  expect(r.ok()).toBeTruthy();
  return ((await r.json()).items as Item[]).find((i) => i.id === id)!;
}

async function shot(page: Page, name: string) {
  if (!SHOTS) return;
  mkdirSync(SHOTS, { recursive: true });
  await page.screenshot({ path: join(SHOTS, name) });
}

const hhmm = (m: number) => `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
const ring = (page: Page) => page.locator("[data-ring-preview]").first();

async function openFocus(page: Page, at: string) {
  await page.clock.setFixedTime(new Date(`${isoIn(0)}T${at}:00+06:00`));
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.goto("/");
  await expect(page.getByRole("listbox", { name: "Today's items" })).toBeVisible({ timeout: 30_000 });
}

test("Shift+T timeboxes the picked row into the next free slot; the row and ring show it; Undo takes it off", async ({ page, request }) => {
  const id = await add(request, `PO6 write the brief ${tag}`);
  await openFocus(page, "09:00");
  const row = page.locator(`[data-desk-row="${id}"]`);
  await expect(row).toBeVisible();
  await expect(row.locator(`[data-timebox="${id}"]`)).toHaveCount(1);
  const before = Number(await ring(page).getAttribute("data-events"));

  await row.getByText(`PO6 write the brief ${tag}`).click();
  await expect(row).toHaveAttribute("aria-selected", "true");
  await page.keyboard.press("Shift+T");

  const toast = page.getByTestId("undo-toast");
  await expect(toast).toContainText(`Timeboxed`);
  await expect.poll(async () => (await item(request, id)).start_min).not.toBeNull();
  const timed = await item(request, id);
  expect(timed.scheduled_on).toBe(isoIn(0));
  expect(timed.start_min!).toBeGreaterThanOrEqual(540);            // from now (09:00) on, on the 5-minute grid
  expect(timed.start_min! % 5).toBe(0);
  expect(timed.end_min! - timed.start_min!).toBe(30);              // no estimate: 30 min
  expect(timed.end_min!).toBeLessThanOrEqual(1440);
  await expect(toast).toContainText(`${hhmm(timed.start_min!)}–${hhmm(timed.end_min!)}`);
  await expect(row).toContainText(`${hhmm(timed.start_min!)}–${hhmm(timed.end_min!)}`);
  await expect(row.locator(`[data-timebox="${id}"]`)).toHaveCount(0);   // timed now: no clock button
  await expect(ring(page)).toHaveAttribute("data-events", String(before + 1));
  await shot(page, "po-6-after-timebox.png");

  await toast.getByRole("button", { name: /Undo/ }).click();
  await expect.poll(async () => (await item(request, id)).start_min).toBeNull();
  const back = await item(request, id);
  expect(back).toMatchObject({ scheduled_on: isoIn(0), start_min: null, end_min: null });
  await expect(row.locator(`[data-timebox="${id}"]`)).toHaveCount(1);
  await expect(ring(page)).toHaveAttribute("data-events", String(before));
});

test("the row's clock uses the item's estimate, skips the slot taken by the first, and /calendar shows the block", async ({ page, request }) => {
  const first = await add(request, `PO6 first block ${tag}`);
  const long = await add(request, `PO6 deep review ${tag}`, { est_minutes: 45 });
  await openFocus(page, "09:00");
  await page.locator(`[data-timebox="${first}"]`).click();
  await expect.poll(async () => (await item(request, first)).start_min).not.toBeNull();
  const a = await item(request, first);
  await page.locator(`[data-timebox="${long}"]`).click();
  await expect.poll(async () => (await item(request, long)).start_min).not.toBeNull();
  const b = await item(request, long);
  expect(b.end_min! - b.start_min!).toBe(45);
  expect(b.start_min! >= a.end_min! || b.end_min! <= a.start_min!, "the second block does not overlap the first").toBe(true);

  await page.goto("/calendar");
  const grid = page.getByTestId("day-grid-scroller");
  await expect(grid).toBeVisible({ timeout: 30_000 });
  const block = grid.locator("[data-item]").filter({ hasText: `PO6 deep review ${tag}` }).first();
  await expect(block).toBeAttached();
  await expect(block).toContainText(`${hhmm(b.start_min!)}`);
});

test("no free slot left today: a calm note, and the item keeps no time", async ({ page, request }) => {
  const id = await add(request, `PO6 too late ${tag}`);
  await openFocus(page, "23:45");
  const row = page.locator(`[data-desk-row="${id}"]`);
  await row.getByText(`PO6 too late ${tag}`).click();
  await page.keyboard.press("Shift+T");
  const note = page.getByTestId("timebox-notice");
  await expect(note).toContainText("No free slot left today");
  await expect(note).toHaveAttribute("role", "status");
  await expect(page.locator("[data-desk] [role=alert]")).toHaveCount(0);   // no error line (the page-wide alert is the route announcer)
  await expect(page.getByTestId("undo-toast")).toHaveCount(0);
  expect(await item(request, id)).toMatchObject({ start_min: null, end_min: null, scheduled_on: isoIn(0) });
  await expect(row.locator(`[data-timebox="${id}"]`)).toHaveCount(1);
});

test("the ? sheet lists Shift+T on Focus", async ({ page }) => {
  await openFocus(page, "09:00");
  await page.keyboard.press("?");
  await expect(page.getByText("Timebox the picked row into the next free slot today (Undo for 5 s)")).toBeVisible();
  await expect(page.getByText("Shift+T", { exact: true })).toBeVisible();
});
