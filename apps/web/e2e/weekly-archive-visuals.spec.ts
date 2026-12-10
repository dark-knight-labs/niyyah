import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";

/**
 * B-165 iteration 2 in a browser against the seeded API (run.sh): streamless weekly capture and `w` triage, Archive + search + Restore,
 * the Evening Sweep down to a Clean Slate, the Capacity Vessel's overflow relief triage, the 7-Day Domino Matrix click-to-schedule
 * (desk drawer and Plan), /progress on one consolidated request with the 14-day rhythm band and archived wins in the day dock, and no
 * sideways overflow at 1440 and 390. Any browser console error fails the spec. Puts back or removes what it changes.
 */
const API = process.env.E2E_API_URL ?? "http://localhost:8017";
const EMAIL = process.env.E2E_EMAIL ?? "e2e@niyyah.app";
const PASSWORD = process.env.E2E_PASSWORD ?? "e2e-pass-123";
/** Proof screenshots only when B165_SHOTS names a directory; unset (CI) writes nothing. */
const SHOTS = process.env.B165_SHOTS?.trim() ?? "";
async function shot(page: Page, name: string, fullPage = false) {
  if (!SHOTS) return;
  mkdirSync(SHOTS, { recursive: true });
  await page.screenshot({ path: join(SHOTS, name), fullPage });
}

type Item = { id: number; title: string; kind: string; status: string; done: boolean; stream: string | null; scheduled_on: string | null; lane: string | null; target_week: string | null; archived_at: string | null; day: string | null };

let tokens: { access_token: string; refresh_token: string } | null = null;
const errors: string[] = [];
let n = 0;
const uniq = (base: string) => `${base} ${Date.now().toString(36)}${n++}`;
const headers = () => ({ Authorization: `Bearer ${tokens!.access_token}` });
const V = `${API}/api/v1/vault`;
const isoIn = (offset = 0) => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Dhaka" }).format(new Date(Date.now() + offset * 86_400_000));

test.beforeEach(async ({ context, request, page }) => {
  errors.length = 0;
  page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
  page.on("pageerror", (e) => errors.push(String(e)));
  await page.route("**/api/v1/advisor/**", (route) => route.fulfill({ json: [] }));
  if (!tokens) { const r = await request.post(`${API}/api/v1/auth/login`, { data: { email: EMAIL, password: PASSWORD } }); expect(r.ok()).toBeTruthy(); tokens = await r.json(); }
  await context.addInitScript((t) => {
    localStorage.setItem("access_token", t.access_token); localStorage.setItem("refresh_token", t.refresh_token); localStorage.setItem("niy-plan-view", "cards");
    localStorage.setItem("niy-desk-mode", "focus"); localStorage.setItem("niy-theme", "light");
  }, tokens!);
});
test.afterEach(() => { expect(errors, "browser console errors").toEqual([]); });

async function thisWeek(request: APIRequestContext): Promise<string> {
  return (await (await request.get(`${V}/weekly-log`, { headers: headers() })).json()).week;
}
async function addItem(request: APIRequestContext, body: Record<string, unknown>) {
  const r = await request.post(`${V}/items`, { headers: headers(), data: body });
  expect(r.ok(), await r.text()).toBeTruthy();
  return r.json() as Promise<Item>;
}
async function patch(request: APIRequestContext, id: number, body: Record<string, unknown>) {
  const r = await request.patch(`${V}/items/${id}`, { headers: headers(), data: body });
  expect(r.ok(), await r.text()).toBeTruthy();
  return r.json() as Promise<Item>;
}
/** An own item by title wherever it is: a day this fortnight, this week's bucket, or the Archive. */
async function find(request: APIRequestContext, title: string): Promise<Item | undefined> {
  const week = await thisWeek(request);
  const r = await (await request.get(`${V}/items?from=${isoIn(-7)}&to=${isoIn(6)}&week=${week}`, { headers: headers() })).json();
  const hit = [...(r.items as Item[]), ...(r.week_items as Item[])].find((i) => i.kind === "task" && i.title === title);
  if (hit) return hit;
  const a = await (await request.get(`${V}/archive?q=${encodeURIComponent(title)}`, { headers: headers() })).json();
  return (a.items as Item[]).find((i) => i.title === title);
}
async function removeByTitle(request: APIRequestContext, titles: string[]) {
  for (const t of titles) {
    for (let k = 0; k < 3; k++) {
      const found = await find(request, t);
      if (!found) break;
      await request.delete(`${V}/items/${found.id}`, { headers: headers() });
    }
  }
}
/** Today's own unarchived items (the desk's list). */
async function todays(request: APIRequestContext): Promise<Item[]> {
  const r = await (await request.get(`${V}/items?from=${isoIn(0)}&to=${isoIn(0)}`, { headers: headers() })).json();
  return (r.items as Item[]).filter((i) => i.kind === "task" && i.day === isoIn(0));
}

const desk = (page: Page) => page.locator("[data-desk]");
const row = (page: Page, title: string) => page.locator("li[data-desk-row]", { hasText: title });
async function openDesk(page: Page) {
  await page.goto("/");
  await expect(desk(page)).toBeVisible({ timeout: 30_000 });
  await expect(page.getByRole("status").filter({ hasText: "Loading today" })).toHaveCount(0);
}
async function blur(page: Page) {
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
}
async function pick(page: Page, title: string) {
  await row(page, title).locator("p").first().click();
  await expect(row(page, title)).toHaveAttribute("aria-selected", "true");
  await blur(page);
}

test("weekly bucket: a streamless 'this week' capture lands in This week, and w sends a today row there without a stream", async ({ page, request }) => {
  const captured = uniq("Weekly no stream"), moved = uniq("W triage no stream");
  await addItem(request, { day: isoIn(0), text: moved });
  const week = await thisWeek(request);
  try {
    await openDesk(page);
    const line = page.locator("#desk-capture");
    await line.fill(`${captured} this week`);
    await expect(page.getByTestId("capture-pills")).toContainText("This week");
    await line.press("Enter");
    await expect(page.getByRole("status").filter({ hasText: `Added “${captured}” to This week` })).toBeVisible();
    await expect.poll(async () => (await find(request, captured))?.target_week).toBe(week);
    expect(await find(request, captured)).toMatchObject({ stream: null, scheduled_on: null, lane: null });

    await pick(page, moved);
    await page.keyboard.press("w");
    await expect(row(page, moved)).toHaveCount(0);
    await expect(page.getByTestId("undo-toast")).toContainText(`This week: ${moved}`);
    await expect.poll(async () => (await find(request, moved))?.target_week).toBe(week);

    // This week is now forward on the Focus left rail — no hidden drawer needed!
    const bucket = page.getByTestId("week-bucket");
    await expect(bucket).toContainText(captured);
    await expect(bucket).toContainText(moved);
    // pull one back onto today from the left rail
    await bucket.getByRole("button", { name: `Today: ${moved}` }).click();
    await expect(row(page, moved)).toBeVisible();
    await expect.poll(async () => (await find(request, moved))?.target_week ?? null).toBeNull();
  } finally {
    await removeByTitle(request, [captured, moved]);
  }
});

test("archive: a archives with Undo, the Archive searches and restores, delete asks twice", async ({ page, request }) => {
  const a = uniq("Archive me 100%_x"), b = uniq("Archive delete");
  await addItem(request, { day: isoIn(0), text: a, stream: "studio" });
  await addItem(request, { day: isoIn(0), text: b });
  try {
    await openDesk(page);
    await pick(page, a);
    await page.keyboard.press("a");
    await expect(row(page, a)).toHaveCount(0);
    await expect(page.getByTestId("undo-toast")).toContainText(`Archived: ${a}`);
    await page.keyboard.press("Control+z");
    await expect(row(page, a)).toBeVisible();
    await expect.poll(async () => (await find(request, a))?.archived_at ?? null).toBeNull();

    await row(page, a).getByRole("button", { name: `Archive: ${a}` }).click({ force: true });
    await expect(row(page, a)).toHaveCount(0);
    await pick(page, b);
    await page.keyboard.press("Backspace");   // plain Backspace archives too (soft)
    await expect(row(page, b)).toHaveCount(0);

    await page.keyboard.press("Escape");
    await page.goto("/stash?tab=archive");
    const sheet = page.getByTestId("archive-vault");
    await expect(sheet).toBeVisible();
    await sheet.getByRole("textbox", { name: "Search the archive" }).fill("100%_x");   // LIKE wildcards are literal
    await expect(sheet.locator("[data-archive-row]")).toHaveCount(1);
    await expect(sheet).toContainText(a);
    await sheet.getByRole("combobox", { name: "Filter by stream" }).selectOption("studio");
    await expect(sheet).toContainText(a);
    await sheet.getByRole("button", { name: `Restore to today: ${a}` }).click();
    await expect(sheet.locator("[data-archive-row]")).toHaveCount(0);

    await sheet.getByRole("combobox", { name: "Filter by stream" }).selectOption("");
    await sheet.getByRole("textbox", { name: "Search the archive" }).fill(b);
    await sheet.getByRole("button", { name: `Delete: ${b}` }).click();
    await sheet.getByRole("button", { name: `Confirm delete: ${b}` }).click();
    await expect(sheet.locator("[data-archive-row]")).toHaveCount(0);
    await openDesk(page);
    await expect(row(page, a)).toBeVisible();
    expect(await find(request, b)).toBeUndefined();
  } finally {
    await removeByTitle(request, [a, b]);
  }
});

test("evening sweep: harvest the wins, triage the rest, then a clean slate with tomorrow's Fajr", async ({ page, request }) => {
  const before = await todays(request);   // the seed's own items for today: put back afterwards
  const won = uniq("Sweep won"), later = uniq("Sweep later"), drop = uniq("Sweep drop"), week = uniq("Sweep week");
  const w = await addItem(request, { day: isoIn(0), text: won });
  await patch(request, w.id, { status: "done" });
  for (const t of [later, drop, week]) await addItem(request, { day: isoIn(0), text: t });
  try {
    await openDesk(page);
    await blur(page);
    await page.keyboard.press("Shift+A");
    const sweep = page.getByTestId("sweep");
    await expect(sweep).toHaveAttribute("data-stage", "1");
    await expect(sweep.getByTestId("sweep-wins")).toContainText(won);
    const harvest = sweep.getByRole("button", { name: /Archive \d+ completed/ });
    const ink = await harvest.evaluate((el) => { const s = getComputedStyle(el); return [s.color, s.backgroundColor]; });
    expect(ink[0], "the filled Sweep button's text must not match its fill").not.toBe(ink[1]);
    await shot(page, "b165-i2-sweep-modal.png");
    await harvest.click();
    await expect(sweep).toHaveAttribute("data-stage", "2");
    await expect.poll(async () => (await find(request, won))?.archived_at ?? null).not.toBeNull();

    await sweep.getByRole("button", { name: `Tomorrow: ${later}` }).click();
    await sweep.getByRole("button", { name: `This week: ${week}` }).click();
    await sweep.getByRole("button", { name: `Archive: ${drop}` }).click();
    // whatever else is open today (the seed's): archive it with the [a] key, one at a time, then put it back in finally
    for (let k = 0; k < 20 && (await sweep.getAttribute("data-stage")) === "2"; k++) {
      await sweep.focus();
      await page.keyboard.press("a");
      await page.waitForTimeout(250);
    }
    await expect(sweep).toHaveAttribute("data-stage", "3");
    await expect(sweep.getByTestId("clean-slate")).toContainText("Fajr");
    await expect.poll(async () => (await find(request, later))?.scheduled_on).toBe(isoIn(1));
    await expect.poll(async () => (await find(request, week))?.target_week).toMatch(/^\d{4}-W\d{2}$/);
    await expect.poll(async () => (await find(request, drop))?.archived_at ?? null).not.toBeNull();
  } finally {
    const ids = before.map((i) => i.id);
    if (ids.length) await request.post(`${V}/items/batch`, { headers: headers(), data: { action: "restore", ids } });
    for (const i of before) if (i.status === "open") await request.patch(`${V}/items/${i.id}`, { headers: headers(), data: { day: isoIn(0) } });
    await removeByTitle(request, [won, later, drop, week]);
  }
});

test("capacity vessel: an over-full day shows the overflow; relief marks the lightest rows and w retracts the vessel", async ({ page, request }) => {
  // Isolate today's open load from earlier specs so weekend schedules (Fri/Sat: 90m free after 09:00) still retract cleanly once light is moved.
  const before = (await todays(request)).filter((i) => i.status === "open");
  const heavy = uniq("Vessel heavy"), light = uniq("Vessel light");
  if (before.length) await request.post(`${V}/items/batch`, { headers: headers(), data: { action: "archive", ids: before.map((i) => i.id) } });
  await addItem(request, { day: isoIn(0), text: heavy, weight: 3, est_minutes: 60 });
  await addItem(request, { day: isoIn(0), text: light, weight: 0, est_minutes: 1440 });
  try {
    // Free capacity shrinks with the clock: pin a Dhaka morning so the retraction below does not depend on when the suite runs.
    await page.clock.setFixedTime(new Date(`${isoIn(0)}T09:00:00+06:00`));
    await openDesk(page);
    const v = page.getByTestId("capacity-vessel");
    await expect(v).toHaveAttribute("data-state", "over");
    await expect(v.getByTestId("vessel-ceiling")).toBeAttached();
    const overflow = v.getByTestId("vessel-overflow");
    await expect(overflow).toContainText("over today's capacity");
    await row(page, heavy).hover();
    await expect(page.locator("[data-vessel-slice][data-lit]")).toHaveCount(1);
    await shot(page, "b165-i2-capacity-desk.png");
    await overflow.click();
    await expect(page.getByTestId("relief-hint")).toBeVisible();
    await expect(row(page, light)).toHaveAttribute("data-relief", "true");
    await expect(row(page, heavy)).not.toHaveAttribute("data-relief", "true");
    await pick(page, light);
    await page.keyboard.press("w");
    await expect(row(page, light)).toHaveCount(0);
    await expect(v).not.toHaveAttribute("data-state", "over");   // relief freed enough: the overflow retracts
    await expect(v.getByTestId("vessel-overflow")).toHaveCount(0);
  } finally {
    const ids = before.map((i) => i.id);
    if (ids.length) await request.post(`${V}/items/batch`, { headers: headers(), data: { action: "restore", ids } });
    for (const i of before) await request.patch(`${V}/items/${i.id}`, { headers: headers(), data: { day: isoIn(0) } });
    await removeByTitle(request, [heavy, light]);
  }
});

test("domino matrix: Streams × days on Plan; a cell click schedules for that stream and day and shows on Focus", async ({ page, request }) => {
  const text = uniq("Matrix cell");
  try {
    await page.goto("/plan");
    const m = page.getByTestId("plan-week-matrix").getByTestId("domino-matrix");
    await expect(m).toBeVisible({ timeout: 30_000 });
    await expect(m.locator("[data-matrix-row=studio]")).toBeVisible();
    const cell = m.locator(`[data-matrix-cell="studio|${isoIn(0)}"]`);
    const glyphs = await cell.locator("i").count();
    await cell.click();
    const input = page.getByTestId("matrix-capture").getByRole("textbox");
    await expect(input).toBeFocused();
    await input.fill(text);
    await input.press("Enter");
    await expect(page.getByTestId("matrix-capture")).toHaveCount(0);
    await expect.poll(async () => find(request, text)).toMatchObject({ stream: "studio", scheduled_on: isoIn(0) });
    await expect.poll(async () => cell.locator("i").count()).toBeGreaterThan(Math.min(glyphs, 2));
    await shot(page, "b165-i2-weekly-matrix.png");

    await openDesk(page);
    await expect(row(page, text)).toBeVisible();
  } finally {
    await removeByTitle(request, [text]);
  }
});

test("progress: one consolidated request, the 14-day rhythm band and an archived win in the day dock", async ({ page, request }) => {
  const win = uniq("Progress archived win");
  const w = await addItem(request, { day: isoIn(0), text: win, stream: "studio" });
  await patch(request, w.id, { status: "done" });
  await patch(request, w.id, { archived: true });
  const calls: string[] = [];
  page.on("request", (r) => { if (r.url().includes("/api/v1/vault/")) calls.push(new URL(r.url()).pathname); });
  try {
    await page.goto("/progress");
    await expect(page.getByTestId("rhythm-row")).toBeVisible({ timeout: 30_000 });
    await expect(page.getByTestId("rhythm-band")).toBeAttached();
    await expect(page.getByTestId("alignment-row")).toBeVisible();
    const dock = page.getByTestId("day-wins");
    await expect(dock).toContainText(win);
    await expect(dock.locator("li", { hasText: win })).toContainText("archived");
    expect(calls.filter((c) => c.endsWith("/vault/month"))).toEqual([]);
    expect(calls.filter((c) => c.endsWith("/vault/progress-summary"))).toHaveLength(1);
    await shot(page, "b165-i2-progress-rhythm.png", true);
  } finally {
    await removeByTitle(request, [win]);
  }
});

test("no sideways overflow with the new visuals at 1440 and 390", async ({ page }) => {
  for (const size of [{ width: 1440, height: 900 }, { width: 390, height: 844 }]) {
    await page.setViewportSize(size);
    await openDesk(page);
    await expect(page.getByTestId("capacity-vessel")).toBeVisible();
    await expect(page.getByTestId("focus-this-week")).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth), `desk at ${size.width}`).toBeLessThanOrEqual(0);
    await page.goto("/stash?tab=archive");
    await expect(page.getByTestId("archive-vault")).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth), `archive at ${size.width}`).toBeLessThanOrEqual(0);
    await page.goto("/progress");
    await expect(page.getByTestId("rhythm-row")).toBeVisible({ timeout: 30_000 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth), `progress at ${size.width}`).toBeLessThanOrEqual(0);
  }
});

test("review r1 sweep: Enter on a control is that control, Undo lives inside the sweep (button and Ctrl+Z), global keys stay out", async ({ page, request }) => {
  const before = await todays(request);
  const won = uniq("R1 sweep won"), still = uniq("R1 sweep open");
  const w = await addItem(request, { day: isoIn(0), text: won });
  await patch(request, w.id, { status: "done" });
  await addItem(request, { day: isoIn(0), text: still });
  try {
    await openDesk(page);
    await blur(page);
    await page.keyboard.press("Shift+A");
    const sweep = page.getByTestId("sweep");
    await expect(sweep).toHaveAttribute("data-stage", "1");
    await sweep.getByRole("button", { name: "Keep them on the desk" }).focus();
    await page.keyboard.press("Enter");                       // the focused button's own action, not the harvest
    await expect(sweep).toHaveAttribute("data-stage", "2");
    expect((await find(request, won))?.archived_at ?? null).toBeNull();

    await page.keyboard.press("?");                           // the app's global keys stay out of an open sheet
    await expect(page.getByTestId("shortcut-help")).toHaveCount(0);
    await expect(page).toHaveURL(/\/$/);

    const first = (await sweep.locator("[data-sweep-row] span").first().textContent())!.trim();
    await sweep.focus();
    await page.keyboard.press("a");
    await expect(sweep.getByTestId("sweep-undo")).toContainText(`Archived: ${first}`);
    await expect.poll(async () => (await find(request, first))?.archived_at ?? null).not.toBeNull();
    await sweep.focus();
    await page.keyboard.press("Control+z");
    await expect.poll(async () => (await find(request, first))?.archived_at ?? null).toBeNull();

    await sweep.focus();
    await page.keyboard.press("a");
    await expect(sweep.getByTestId("sweep-undo")).toBeVisible();
    await sweep.getByTestId("sweep-undo").getByRole("button", { name: /Undo/ }).click();
    await expect.poll(async () => (await find(request, first))?.archived_at ?? null).toBeNull();
  } finally {
    const ids = before.map((i) => i.id);
    if (ids.length) await request.post(`${V}/items/batch`, { headers: headers(), data: { action: "restore", ids } });
    await removeByTitle(request, [won, still]);
  }
});

test("review r1 history: a swept win stays in the Weekly report and the matrix; Archive restores a finished item as it was", async ({ page, request }) => {
  const win = uniq("R1 swept win");
  const w = await addItem(request, { day: isoIn(0), text: win, stream: "studio" });
  await patch(request, w.id, { status: "done" });
  await request.post(`${V}/items/batch`, { headers: headers(), data: { action: "archive", ids: [w.id] } });
  try {
    await page.goto("/progress");
    await expect(page.getByRole("region", { name: "Weekly report" })).toContainText(win, { timeout: 30_000 });

    await page.goto("/plan");
    await expect(page.getByTestId("plan-week-matrix").locator(`[data-matrix-cell="studio|${isoIn(0)}"]`)).toHaveAttribute("aria-label", /\d+ done/, { timeout: 30_000 });

    await openDesk(page);
    await expect(page.getByTestId("week-bucket")).not.toContainText(win);

    await page.goto("/stash?tab=archive");
    const sheet = page.getByTestId("archive-vault");
    await sheet.getByRole("textbox", { name: "Search the archive" }).fill(win);
    await expect(sheet.getByRole("button", { name: `Restore to this week: ${win}` })).toHaveCount(0);   // never → Week for a finished item
    await sheet.getByRole("button", { name: `Restore: ${win}` }).click();
    await expect(sheet.locator("[data-archive-row]")).toHaveCount(0);
    await expect.poll(async () => find(request, win)).toMatchObject({ archived_at: null, done: true, scheduled_on: isoIn(0) });
    await openDesk(page);
    await expect(row(page, win)).toBeVisible();               // back on its day, still done: never in limbo
  } finally {
    await removeByTitle(request, [win]);
  }
});

for (const skin of ["paper", "oled"]) {
  test(`review r1 skins: the new visuals resolve real colours on ${skin}`, async ({ page, context, request }) => {
    await context.addInitScript((s) => localStorage.setItem("niy-skin", s), skin);
    const heavy = uniq("Skin overflow");
    await addItem(request, { day: isoIn(0), text: heavy, est_minutes: 1440 });
    const empty = ["", "none", "rgba(0, 0, 0, 0)", "transparent"];
    try {
      await page.goto("/progress");
      if (skin === "paper") await expect(page.locator("html")).not.toHaveAttribute("data-skin", "damex");   // the base set: no attribute
      else await expect(page.locator("html")).toHaveAttribute("data-skin", skin);
      const band = page.getByTestId("rhythm-band");
      await expect(band).toBeAttached({ timeout: 30_000 });
      const fill = await band.evaluate((el) => getComputedStyle(el).fill);
      expect(empty, `rhythm band fill on ${skin}`).not.toContain(fill);
      expect(fill, `rhythm band is not the SVG black fallback on ${skin}`).not.toBe("rgb(0, 0, 0)");

      await openDesk(page);
      const over = page.getByTestId("vessel-overflow");
      await expect(over).toBeVisible();
      const hatch = await page.getByTestId("capacity-vessel").evaluate((el) => [...el.querySelectorAll("*")].map((n) => getComputedStyle(n).backgroundImage).find((b) => b.includes("gradient")) ?? "");
      expect(hatch, `overflow hatch on ${skin}`).toMatch(/gradient\(.*rgb/);
      await page.goto("/plan");
      await expect(page.getByTestId("plan-week-matrix")).toBeVisible({ timeout: 30_000 });
      const tint = await page.getByTestId("plan-week-matrix").locator(`td:has([data-matrix-cell$="|${isoIn(0)}"])`).first().evaluate((el) => getComputedStyle(el).backgroundColor);
      expect(empty, `today's column tint on ${skin}`).not.toContain(tint);
    } finally {
      await removeByTitle(request, [heavy]);
    }
  });
}

test("review r2 archive paging: Load more asks by offset (limit 50, never over 200) and pages past 200 items", async ({ page, request }) => {
  const tag = uniq("R2 page");
  const ids: number[] = [];
  for (let start = 0; start < 230; start += 23) {
    const made = await Promise.all(Array.from({ length: 23 }, (_, k) => addItem(request, { day: isoIn(-3), text: `${tag} ${String(start + k).padStart(3, "0")}` })));
    ids.push(...made.map((i) => i.id));
  }
  for (let at = 0; at < ids.length; at += 200) {
    const r = await request.post(`${V}/items/batch`, { headers: headers(), data: { action: "archive", ids: ids.slice(at, at + 200) } });
    expect(r.ok(), await r.text()).toBeTruthy();
  }
  const asked: { limit: number; offset: number }[] = [];
  page.on("request", (r) => {
    const u = new URL(r.url());
    if (u.pathname.endsWith("/vault/archive") && u.searchParams.get("q") === tag) asked.push({ limit: Number(u.searchParams.get("limit")), offset: Number(u.searchParams.get("offset")) });
  });
  try {
    await page.goto("/stash?tab=archive");
    const sheet = page.getByTestId("archive-vault");
    await sheet.getByRole("textbox", { name: "Search the archive" }).fill(tag);
    const rows = sheet.locator("[data-archive-row]");
    await expect(rows).toHaveCount(50);
    for (const want of [100, 150, 200, 230]) {
      await sheet.getByTestId("archive-more").click();
      await expect(rows).toHaveCount(want);
    }
    await expect(sheet.getByTestId("archive-more")).toHaveCount(0);
    expect(asked.map((a) => a.offset)).toEqual([0, 50, 100, 150, 200]);
    expect(asked.every((a) => a.limit === 50)).toBe(true);
    await expect(sheet.getByText(/Archive · 230/)).toBeVisible();
    // A restore takes its row out here without a reload: the loaded pages stay, the count drops by one.
    const first = (await rows.first().locator("span span").first().textContent())!.trim();
    await sheet.getByRole("button", { name: `Restore to today: ${first}` }).click();
    await expect(rows).toHaveCount(229);
    await expect(sheet.getByText(/Archive · 229/)).toBeVisible();
    expect(asked.length).toBe(5);
  } finally {
    for (let at = 0; at < ids.length; at += 23) await Promise.all(ids.slice(at, at + 23).map((id) => request.delete(`${V}/items/${id}`, { headers: headers() })));
  }
});

test("review r2 report: By day renames and reopens a swept pipeline win (it leaves the Archive)", async ({ page, request }) => {
  const title = uniq("R2 lane win");
  const made = await addItem(request, { text: title, lane: "next", stream: "studio" });
  await patch(request, made.id, { status: "done" });
  await request.post(`${V}/items/batch`, { headers: headers(), data: { action: "archive", ids: [made.id] } });
  const lane = async () => {
    const p = await (await request.get(`${V}/pipelines`, { headers: headers() })).json();
    return (p.streams as { stream: string; items: { line: number; text: string; lane: string; done: boolean }[] }[]).flatMap((s) => s.items).find((i) => i.line === made.id) ?? null;
  };
  try {
    await page.goto("/progress");
    const report = page.getByRole("region", { name: "Weekly report" });
    await expect(report).toContainText(title, { timeout: 30_000 });
    await report.getByRole("button", { name: "By day" }).click();
    await report.getByRole("button", { name: `Edit: ${title}` }).click();
    const input = report.getByRole("textbox", { name: `Edit: ${title}` });
    await input.fill(`${title} renamed`);
    await input.press("Enter");
    await expect(report).toContainText(`${title} renamed`);
    await report.getByRole("button", { name: `Reopen: ${title} renamed` }).click();
    await expect.poll(lane).toMatchObject({ lane: "next", done: false, text: `${title} renamed` });   // back in the pipeline, unarchived
    await expect(report.getByRole("alert")).toHaveCount(0);   // no refusal in the report (the page-level alert is Next's route announcer)
  } finally {
    await request.delete(`${V}/items/${made.id}`, { headers: headers() });
  }
});
