import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";

/**
 * PO-3 Focus truth pass in a browser against the seeded API (run.sh), with the clock pinned to a Dhaka time:
 * - after the day's last work block the capacity vessel rests (a plain note, a neutral fill, no "+4h over", no hatch, no ceiling);
 * - the clock rail shows one NEXT row (the nearer of the next prayer and the next block), never two that disagree;
 * - a goal line shows one number (the seeded "Zero debt · 62% paid" with a checklist reads "62% paid · 0/2", not "62% paid 50%");
 * - timed rows whose slot has ended dim, the one in progress is marked, later ones stay as they are.
 * Any browser console error fails the spec. PO3_SHOTS names a directory for proof screenshots; unset (CI) writes none.
 */
const API = process.env.E2E_API_URL ?? "http://localhost:8017";
const EMAIL = process.env.E2E_EMAIL ?? "e2e@niyyah.app";
const PASSWORD = process.env.E2E_PASSWORD ?? "e2e-pass-123";
const V = `${API}/api/v1/vault`;
const SHOTS = process.env.PO3_SHOTS?.trim() ?? "";

let tokens: { access_token: string; refresh_token: string } | null = null;
const errors: string[] = [];
let n = 0;
const uniq = (base: string) => `${base} ${Date.now().toString(36)}${n++}`;
const headers = () => ({ Authorization: `Bearer ${tokens!.access_token}` });
const isoIn = (offset = 0) => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Dhaka" }).format(new Date(Date.now() + offset * 86_400_000));
const at = (hhmm: string) => new Date(`${isoIn(0)}T${hhmm}:00+06:00`);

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

async function addItem(request: APIRequestContext, body: Record<string, unknown>) {
  const r = await request.post(`${V}/items`, { headers: headers(), data: body });
  expect(r.ok(), await r.text()).toBeTruthy();
  return (await r.json()) as { id: number };
}
async function shot(page: Page, name: string) {
  if (!SHOTS) return;
  mkdirSync(SHOTS, { recursive: true });
  await page.screenshot({ path: join(SHOTS, name) });
}
async function openDesk(page: Page) {
  await page.goto("/");
  await expect(page.locator("[data-desk]")).toBeVisible({ timeout: 30_000 });
}
const row = (page: Page, title: string) => page.locator("li[data-desk-row]", { hasText: title });

test("after the last work block: the vessel rests, one NEXT row, one number per goal", async ({ page, request }) => {
  const big = uniq("Errands after hours");
  const made = await addItem(request, { day: isoIn(0), text: big, est_minutes: 240 });
  try {
    await page.clock.setFixedTime(at("23:30"));
    await openDesk(page);
    const v = page.getByTestId("capacity-vessel");
    await expect(v).toHaveAttribute("data-state", "rest");
    await expect(v).toContainText(/No work block( left)? today · .+ planned/);
    await expect(v.getByTestId("vessel-overflow")).toHaveCount(0);
    await expect(v.getByTestId("vessel-ceiling")).toHaveCount(0);
    const hatch = await v.evaluate((el) => [...el.querySelectorAll("*")].some((x) => getComputedStyle(x).backgroundImage.includes("gradient")));
    expect(hatch, "no overflow hatch at rest").toBe(false);
    await expect(page.locator("[data-relief]")).toHaveCount(0);

    const rail = page.getByRole("complementary", { name: "Today's clock and this week" });
    await expect(page.getByTestId("next-up")).toHaveCount(1);
    await expect(rail.getByText("Next", { exact: true })).toHaveCount(1);
    const nowCard = page.getByRole("region", { name: "Now" });
    await expect(nowCard).toBeVisible();
    await expect(nowCard.getByText("Next", { exact: true })).toHaveCount(0);

    const goal = rail.getByRole("button", { name: /Zero debt/ });
    await expect(goal).toContainText("62% paid");
    await expect(goal.locator("[data-goal-number]")).toHaveText(/^\d+\/\d+$/);
    expect((await goal.textContent())!.match(/\d+\s*%/g), "one percentage on the goal line").toHaveLength(1);
    await shot(page, "po-3-after-focus-truth.png");
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(page.getByTestId("next-up")).toHaveCount(1);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
    await page.getByTestId("capacity-vessel").scrollIntoViewIfNeeded();
    await shot(page, "po-3-after-focus-truth-390.png");
  } finally {
    await request.delete(`${V}/items/${made.id}`, { headers: headers() });
  }
});

test("timed rows: an ended slot dims, the slot in progress is marked, a later one stays", async ({ page, request }) => {
  const [past, now, later] = [uniq("Slot ended"), uniq("Slot running"), uniq("Slot ahead")];
  const ids = [
    await addItem(request, { day: isoIn(0), text: past, start_min: 9 * 60, end_min: 10 * 60 }),
    await addItem(request, { day: isoIn(0), text: now, start_min: 11 * 60 + 30, end_min: 12 * 60 + 30 }),
    await addItem(request, { day: isoIn(0), text: later, start_min: 15 * 60, end_min: 16 * 60 }),
  ].map((m) => m.id);
  try {
    await page.clock.setFixedTime(at("12:00"));
    await page.setViewportSize({ width: 1440, height: 1000 });
    await openDesk(page);
    await expect(row(page, past)).toHaveAttribute("data-slot", "past");
    await expect(row(page, now)).toHaveAttribute("data-slot", "now");
    await expect(row(page, later)).toHaveAttribute("data-slot", "later");
    await expect(row(page, past)).toHaveCSS("opacity", "0.6");
    await expect(row(page, later)).toHaveCSS("opacity", "1");
    const rule = await row(page, now).evaluate((el) => getComputedStyle(el, "::before").width);
    expect(rule, "the running slot's accent rule").toBe("2px");
    await row(page, past).hover();                             // hover brings a dimmed row back to full strength
    await expect(row(page, past)).toHaveCSS("opacity", "1");
    await page.mouse.move(0, 0);
    await expect(row(page, past)).toHaveCSS("opacity", "0.6");   // dims again once the pointer leaves
    await shot(page, "po-3-after-slots.png");
    await page.emulateMedia({ colorScheme: "dark" });
    await shot(page, "po-3-after-slots-dark.png");
  } finally {
    for (const id of ids) await request.delete(`${V}/items/${id}`, { headers: headers() });
  }
});
