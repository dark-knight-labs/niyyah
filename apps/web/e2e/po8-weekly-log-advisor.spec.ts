import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";

/**
 * PO-8 in a browser against the seeded API (run.sh). Weekly log rhythm at 1440 and 390: each row's checkbox centres on the text's first
 * line (≤2px), the row actions sit on that same line, an empty day is one quiet line with a single +, nothing scrolls sideways or
 * clips. Advisor off-state: with no advisor plugin the nav has 7 tabs, and g i lands on a card that says what Advisor does and how to
 * turn it on; with the plugin (stubbed) the tab is back. Any browser console error fails the spec. PO8_SHOTS names a directory for
 * proof screenshots; unset writes none.
 */
const API = process.env.E2E_API_URL ?? "http://localhost:8017";
const EMAIL = process.env.E2E_EMAIL ?? "e2e@niyyah.app";
const PASSWORD = process.env.E2E_PASSWORD ?? "e2e-pass-123";
const V = `${API}/api/v1/vault`;
const SHOTS = process.env.PO8_SHOTS?.trim() ?? "";
const isoIn = (offset = 0) => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Dhaka" }).format(new Date(Date.now() + offset * 86_400_000));
const tag = Date.now().toString(36);

let tokens: { access_token: string; refresh_token: string } | null = null;
const errors: string[] = [];
const made: number[] = [];
const headers = () => ({ Authorization: `Bearer ${tokens!.access_token}` });

test.describe.configure({ mode: "serial" });

test.beforeAll(async ({ request }) => {
  const r = await request.post(`${API}/api/v1/auth/login`, { data: { email: EMAIL, password: PASSWORD } });
  expect(r.ok()).toBeTruthy();
  tokens = await r.json();
  for (const [text, extra] of [
    [`PO8 short ${tag}`, {}],
    [`PO8 a much longer weekly log entry that has to wrap onto a second line on a phone without scrolling sideways ${tag}`, {}],
    [`PO8 tagged ${tag} #router`, { in_log: true }],
  ] as const) {
    const res = await request.post(`${V}/items`, { headers: headers(), data: { day: isoIn(0), stream: "studio", text, ...extra } });
    expect(res.ok(), await res.text()).toBeTruthy();
    made.push(((await res.json()) as { id: number }).id);
  }
});
test.afterAll(async ({ request }) => {
  for (const id of made) await request.delete(`${V}/items/${id}`, { headers: headers() }).catch(() => undefined);
});

test.beforeEach(async ({ context, page }) => {
  errors.length = 0;
  page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
  page.on("pageerror", (e) => errors.push(String(e)));
  await context.addInitScript((t) => {
    localStorage.setItem("access_token", t.access_token);
    localStorage.setItem("refresh_token", t.refresh_token);
    localStorage.setItem("niy-plan-view", "cards");
  }, tokens!);
});
test.afterEach(() => { expect(errors, "browser console errors").toEqual([]); });

async function shot(page: Page, name: string) {
  if (!SHOTS) return;
  mkdirSync(SHOTS, { recursive: true });
  await page.screenshot({ path: join(SHOTS, name) });
}

async function advisorInstalled(request: APIRequestContext) {
  const r = await request.get(`${API}/api/v1/plugins`, { headers: headers() });
  return r.ok() && ((await r.json()) as { name: string }[]).some((p) => p.name === "advisor");
}

/** Per entry row: checkbox centre, first-line centre, actions centre (page px); and clipping / overflow facts. */
async function rhythm(page: Page) {
  return page.locator("#plan-weekly-log").evaluate((log) => {
    const mid = (r: DOMRect) => r.top + r.height / 2;
    const rows = [...log.querySelectorAll<HTMLElement>("[data-log-entry]")].map((li) => {
      const text = li.querySelector<HTMLElement>("[data-log-text]")!;
      const line = parseFloat(getComputedStyle(text).lineHeight);
      const first = text.getBoundingClientRect().top + line / 2;
      const actions = li.querySelector<HTMLElement>("[data-log-actions]");
      return {
        id: li.dataset.logEntry,
        box: mid(li.querySelector(".niy-cb")!.getBoundingClientRect()),
        first,
        actions: actions ? mid(actions.getBoundingClientRect()) : null,
        clipped: text.scrollWidth > text.clientWidth + 1 || [...text.querySelectorAll<HTMLElement>("[title=Product]")].some((c) => c.scrollWidth > c.clientWidth + 1),
        out: li.getBoundingClientRect().right > log.getBoundingClientRect().right + 1,
      };
    });
    const empty = [...log.querySelectorAll<HTMLElement>("li[data-day][data-empty]")].map((li) => ({
      text: li.innerText.replace(/\s+/g, " ").trim(), buttons: li.querySelectorAll("button").length, height: li.getBoundingClientRect().height,
    }));
    return { rows, empty, pageX: document.documentElement.scrollWidth - document.documentElement.clientWidth };
  });
}

for (const width of [1440, 390]) {
  test(`weekly log rhythm at ${width}: checkbox on the first line, actions inline, empty days one quiet +, no sideways scroll or clipping`, async ({ page }) => {
    await page.setViewportSize({ width, height: width > 500 ? 1000 : 844 });
    await page.goto("/plan");
    const log = page.locator("#plan-weekly-log");
    const today = log.locator(`li[data-day="${isoIn(0)}"]`);
    await expect(today.getByText(`PO8 short ${tag}`)).toBeVisible({ timeout: 30_000 });
    await today.scrollIntoViewIfNeeded();

    const r = await rhythm(page);
    const mine = r.rows.filter((x) => made.map(String).includes(x.id!));
    expect(mine).toHaveLength(3);
    for (const row of r.rows) {
      expect(Math.abs(row.box - row.first), `row ${row.id}: checkbox vs first line`).toBeLessThanOrEqual(2);
      expect(row.actions, `row ${row.id}: actions on the row`).not.toBeNull();
      expect(Math.abs(row.actions! - row.first), `row ${row.id}: actions on the first line`).toBeLessThanOrEqual(2);
      expect(row.clipped, `row ${row.id}: no clipped text or tag`).toBe(false);
      expect(row.out, `row ${row.id}: inside the log`).toBe(false);
    }
    expect(r.pageX, "no sideways page scroll").toBeLessThanOrEqual(0);
    expect(r.empty.length, "the week has empty days").toBeGreaterThan(0);
    for (const day of r.empty) {
      expect(day.buttons, `${day.text}: one + only`).toBe(1);
      expect(day.text).not.toMatch(/·|Add/);
      expect(day.height, `${day.text}: one quiet line`).toBeLessThanOrEqual(40);
    }

    const row = today.locator(`[data-log-entry="${made[0]}"]`);
    const actions = row.locator("[data-log-actions]");
    if (width > 767) {
      await page.mouse.move(0, 0);
      await expect(actions).toHaveCSS("opacity", "0");          // quiet until the row is hovered or focused
      await row.hover();
      await expect(actions).toHaveCSS("opacity", "1");
      await row.getByRole("button", { name: `Edit PO8 short ${tag}` }).focus();
      await page.mouse.move(0, 0);
      await expect(actions).toHaveCSS("opacity", "1");          // and on keyboard focus
    } else {
      await expect(actions).toHaveCSS("opacity", "1");          // touch: always there, compact
      await shot(page, "po-8-after-weekly-log-390.png");
    }
  });
}

test("Advisor off: 7 tabs, g i lands on a card that explains Advisor and how to turn it on", async ({ page, request }) => {
  test.skip(await advisorInstalled(request), "this server runs the advisor plugin: the off-state is covered by advisor.spec with stubs");
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.goto("/");
  await expect(page.locator("[data-desk]")).toBeVisible({ timeout: 30_000 });
  const nav = page.getByRole("navigation", { name: "Main" }).first();
  await expect(nav.getByRole("link")).toHaveText(["Focus", "Calendar", "Plan", "Habits", "Map", "Progress", "Stash"]);
  await page.locator("body").click({ position: { x: 5, y: 300 } });
  await page.keyboard.press("g");
  await page.keyboard.press("i");
  await expect(page).toHaveURL(/\/advisor$/);
  const off = page.getByTestId("advisor-off");
  await expect(off).toBeVisible();
  await expect(off).toHaveAttribute("data-advisor-state", "missing");
  await expect(off).toContainText("This server does not run the advisor plugin.");
  await expect(off).toContainText("Nothing changes until you approve it here.");
  await expect(off.getByRole("listitem")).toHaveCount(3);
  await expect(page.locator("[data-advisor-state] [role=alert]")).toHaveCount(0);
  await shot(page, "po-8-after-advisor-off.png");

  // On a phone the bottom bar has the same 7 tabs and nothing scrolls sideways.
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.getByRole("navigation", { name: "Main" }).last().getByRole("link")).toHaveCount(7);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
});

test("Advisor on (plugin listed, routes answering): the tab is back and the panel shows", async ({ page }) => {
  await page.route("**/api/v1/plugins", (route) => route.fulfill({ json: [{ name: "advisor", api_version: 1 }] }));
  await page.route("**/api/v1/advisor/**", (route) => route.fulfill({ json: [] }));
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.goto("/advisor");
  const nav = page.getByRole("navigation", { name: "Main" }).first();
  await expect(nav.getByRole("link")).toHaveText(["Focus", "Calendar", "Plan", "Habits", "Map", "Progress", "Advisor", "Stash"]);
  await expect(page.getByRole("region", { name: "Advisor" })).toBeVisible();
  await expect(page.getByTestId("advisor-off")).toHaveCount(0);
});
