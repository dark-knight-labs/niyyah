import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";

/**
 * B-165 iteration 1 in a browser against the seeded API (run.sh): Damex as the default skin (light and the night pair) with a rendered
 * contrast audit, the Quiet Focus Desk as the default Overview (drawers, the Calendar switch), the global quick capture with live pills,
 * the overdue rollover, j/k/x/e/1/w/Shift+Backspace triage with Undo, restoring an archived stream on Plan, and no overflow at 1440 and 390.
 * Any browser console error fails the spec. Cleans up what it makes.
 */
const API = process.env.E2E_API_URL ?? "http://localhost:8017";
const EMAIL = process.env.E2E_EMAIL ?? "e2e@niyyah.app";
const PASSWORD = process.env.E2E_PASSWORD ?? "e2e-pass-123";
/** Proof screenshots only when B165_SHOTS names a directory; unset (CI) writes nothing outside e2e/out. */
const SHOTS = process.env.B165_SHOTS?.trim() ?? "";
async function shot(page: Page, name: string, fullPage = false) {
  if (!SHOTS) return;
  mkdirSync(SHOTS, { recursive: true });
  await page.screenshot({ path: join(SHOTS, name), fullPage });
}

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
  // No niy-desk-mode and no niy-skin: the defaults (Focus desk, Damex) are what is under test. The theme is remembered as light.
  await context.addInitScript((t) => {
    localStorage.setItem("access_token", t.access_token); localStorage.setItem("refresh_token", t.refresh_token);
    if (!sessionStorage.getItem("b165-init")) { localStorage.removeItem("niy-desk-mode"); localStorage.removeItem("niy-skin"); sessionStorage.setItem("b165-init", "1"); }
  }, tokens!);
});
test.afterEach(() => { expect(errors, "browser console errors").toEqual([]); });

async function addItem(request: APIRequestContext, body: Record<string, unknown>) {
  const r = await request.post(`${V}/items`, { headers: headers(), data: body });
  expect(r.ok(), await r.text()).toBeTruthy();
  return r.json() as Promise<{ id: number; title: string }>;
}
async function getItem(request: APIRequestContext, title: string, from = isoIn(-7), to = isoIn(6)) {
  const r = await request.get(`${V}/items?from=${from}&to=${to}`, { headers: headers() });
  const dated = ((await r.json()).items as { id: number; title: string; kind: string; scheduled_on: string | null; lane: string | null; status: string; stream: string | null; products: string[]; weight: number; description: string; start_min: number | null; end_min: number | null }[])
    .find((i) => i.kind === "task" && i.title === title);
  if (dated) return dated;
  const u = await request.get(`${V}/items/undated`, { headers: headers() });
  const undated = ((await u.json()).items as { id: number; title: string; scheduled_on: string | null; lane: string | null; status: string; stream: string | null }[]).find((i) => i.title === title);
  if (undated) return undated;
  // A weekly item (no day, no lane) or an archived one: this week's bucket, then the Archive.
  const week = (await (await request.get(`${V}/weekly-log`, { headers: headers() })).json()).week as string;
  const w = await request.get(`${V}/items?from=${isoIn(0)}&to=${isoIn(0)}&week=${week}`, { headers: headers() });
  type Weekly = { id: number; title: string; scheduled_on: string | null; lane: string | null; status: string; stream: string | null; target_week: string | null; start_min: number | null; end_min: number | null };
  const weekly = ((await w.json()).week_items as Weekly[]).find((i) => i.title === title);
  if (weekly) return weekly;
  const a = await request.get(`${V}/archive?q=${encodeURIComponent(title)}`, { headers: headers() });
  return ((await a.json()).items as Weekly[]).find((i) => i.title === title);
}
async function removeByTitle(request: APIRequestContext, titles: string[]) {
  for (const t of titles) {
    for (let k = 0; k < 3; k++) {
      const found = await getItem(request, t);
      if (!found) break;
      await request.delete(`${V}/items/${found.id}`, { headers: headers() });
    }
  }
}

const desk = (page: Page) => page.locator("[data-desk]");
const row = (page: Page, title: string) => page.locator("li[data-desk-row]", { hasText: title });
async function openDesk(page: Page) {
  await page.goto("/");
  await expect(desk(page)).toBeVisible({ timeout: 30_000 });
  await expect(page.getByRole("status").filter({ hasText: "Loading today" })).toHaveCount(0);
}
/** Drop focus from any field so plain keys reach the desk. */
async function blur(page: Page) {
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
}

/** Every visible text node under `root`: its colour against the first opaque background up the tree, as WCAG ratios. */
async function audit(page: Page, root: string): Promise<{ text: string; ratio: number; fg: string; bg: string }[]> {
  return page.evaluate((sel) => {
    const parse = (c: string): number[] | null => {
      const m = c.match(/rgba?\(([^)]+)\)/) ?? c.match(/color\(srgb ([^)]+)\)/);
      if (!m) return null;
      const parts = m[1].replace(/\//g, " ").split(/[\s,]+/).filter(Boolean).map(Number);
      const scale = c.startsWith("color(") ? 255 : 1;
      return [parts[0] * scale, parts[1] * scale, parts[2] * scale, parts[3] ?? 1];
    };
    const lum = ([r, g, b]: number[]) => {
      const f = (x: number) => { const v = x / 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; };
      return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
    };
    const out: { text: string; ratio: number; fg: string; bg: string }[] = [];
    const base = document.querySelector(sel);
    if (!base) return out;
    const walker = document.createTreeWalker(base, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const text = node.textContent?.trim();
      const el = node.parentElement;
      if (!text || !el || el.closest("svg, [aria-hidden=true], .sr-only, option, select")) continue;
      const rect = el.getBoundingClientRect();
      if (!rect.width || !rect.height) continue;
      let faded = false;
      for (let a: Element | null = el; a; a = a.parentElement) { const s = getComputedStyle(a); if (Number(s.opacity) < 1 || s.visibility === "hidden") { faded = true; break; } }
      if (faded || (el as HTMLButtonElement).disabled) continue;
      const fg = parse(getComputedStyle(el).color);
      let bg: number[] | null = null;
      for (let a: Element | null = el; a && !bg; a = a.parentElement) { const c = parse(getComputedStyle(a).backgroundColor); if (c && c[3] > 0.9) bg = c; }
      bg = bg ?? parse(getComputedStyle(document.body).backgroundColor);
      if (!fg || !bg) continue;
      const [hi, lo] = [lum(fg), lum(bg)].sort((x, y) => y - x);
      out.push({ text: text.slice(0, 40), ratio: Math.round(((hi + 0.05) / (lo + 0.05)) * 100) / 100, fg: getComputedStyle(el).color, bg: bg.join(",") });
    }
    return out;
  }, root);
}

test("Damex is the default skin: exact light and night tokens, every desk text node passes 4.5 rendered, screenshots", async ({ page, request }) => {
  const title = uniq("Contrast check");
  await addItem(request, { day: isoIn(0), text: title, stream: "studio", weight: 2, description: "~30m estimate" });
  try {
    await openDesk(page);
    await expect(page.locator("html")).toHaveAttribute("data-skin", "damex");
    await page.evaluate(() => document.documentElement.setAttribute("data-theme", "light"));
    const tok = (name: string) => page.evaluate((k) => getComputedStyle(document.documentElement).getPropertyValue(k).trim().toUpperCase(), name);
    expect(await tok("--paper")).toBe("#FCFAFC");
    expect(await tok("--accent")).toBe("#7D3A66");
    expect(await tok("--line-strong")).toBe("#8A8680");
    await expect(row(page, title)).toBeVisible();
    // A conditional state on screen too: the capture preview with a warning pill.
    await page.locator("#desk-capture").fill("Audit @nobody tmr !2 ~30m");
    await expect(page.getByTestId("capture-pills").locator('[data-kind="warn"]')).toBeVisible();
    await page.waitForTimeout(600);
    const light = await audit(page, "[data-desk]");
    expect(light.length).toBeGreaterThan(10);
    expect(light.filter((r) => r.ratio < 4.5), "light text below 4.5").toEqual([]);
    await shot(page, "b165-i1-desk-damex-light.png", true);

    await page.evaluate(() => document.documentElement.setAttribute("data-theme", "dark"));
    await page.waitForTimeout(600);   // colour transitions (transition-colors) settle before the computed colours are read
    expect(await tok("--paper")).toBe("#0E0F11");
    expect(await tok("--accent")).toBe("#E8A33D");
    expect(await tok("--accent-fg")).toBe("#0E0F11");
    const dark = await audit(page, "[data-desk]");
    expect(dark.filter((r) => r.ratio < 4.5), "dark text below 4.5").toEqual([]);
    // Inputs use the strong control border, never the decorative rule.
    expect(await page.locator("#desk-capture").evaluate((el) => getComputedStyle(el).borderBottomColor)).not.toBe(await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue("--rule")));
    await shot(page, "b165-i1-desk-damex-dark.png", true);
    await page.locator("#desk-capture").fill("");
  } finally {
    await removeByTitle(request, [title]);
  }
});

test("the Quiet Focus Desk is the default; w / l / v open drawers; Calendar is one click away, remembered, and f comes back", async ({ page }) => {
  await openDesk(page);
  await expect(page.locator("[data-cal-view]")).toHaveCount(0);
  await expect(page.locator("#desk-capture")).toHaveAttribute("placeholder", /e\.g\. Ship DNS probe @burak #ops tmr !2 ~30m/);
  await expect(page.getByTestId("next-prayer")).toBeVisible();
  for (const id of ["week", "log", "votes"]) await expect(page.getByTestId(`drawer-${id}`)).toHaveCount(0);
  await blur(page);
  await page.keyboard.press("w");
  await expect(page.getByTestId("drawer-week")).toBeVisible();
  await page.keyboard.press("l");
  await expect(page.getByTestId("drawer-log")).toBeVisible();
  await expect(page.getByTestId("drawer-week")).toHaveCount(0);
  await page.keyboard.press("v");
  await expect(page.getByTestId("drawer-votes")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("drawer-votes")).toHaveCount(0);
  // g p still navigates next to the desk's keys, and back.
  await page.keyboard.press("g");
  await page.keyboard.press("p");
  await expect(page).toHaveURL(/\/plan$/);
  await openDesk(page);

  await page.getByTestId("desk-mode").getByRole("button", { name: "Show full Calendar" }).click();
  await expect(page.locator("[data-cal-view]")).toBeVisible({ timeout: 30_000 });
  expect(await page.evaluate(() => localStorage.getItem("niy-desk-mode"))).toBe("calendar");
  await page.reload();
  await expect(page.locator("[data-cal-view]")).toBeVisible({ timeout: 30_000 });
  await page.locator("body").click({ position: { x: 5, y: 400 } });
  await page.keyboard.press("f");
  await expect(desk(page)).toBeVisible();
  await blur(page);
  await page.keyboard.press("d");
  await expect(page.locator("[data-cal-view]")).toBeVisible({ timeout: 30_000 });
  await page.getByTestId("desk-mode").getByRole("button", { name: "Show Focus desk" }).click();
  await expect(desk(page)).toBeVisible();
});

test("global quick capture: c on any page, live pills, manual When never snaps back, Enter saves the clean item; Ctrl+K on Plan", async ({ page, request }) => {
  const key = Date.now().toString(36);
  const title = `Ship DNS probe ${key}`;
  try {
    await page.goto("/progress");
    await expect(page.getByRole("region", { name: "Weekly report" })).toBeVisible();
    await page.locator("body").click({ position: { x: 5, y: 300 } });
    await page.keyboard.press("c");
    const dialog = page.getByTestId("global-capture");
    await expect(dialog).toBeVisible();
    const input = dialog.getByRole("textbox", { name: "Quick capture" });
    await expect(input).toBeFocused();
    await input.fill(`${title} @studio #ops tmr !2 ~30m`);
    const pills = dialog.getByTestId("capture-pills");
    await expect(pills).toContainText("Tomorrow");
    await expect(pills.locator('[data-kind="stream"]')).toHaveCount(1);
    await expect(pills).toContainText("#ops");
    await expect(pills).toContainText("!2");
    await expect(pills).toContainText("~30m");
    // A manual When wins over the typed "tmr" and stays while typing goes on.
    await dialog.getByLabel("When").selectOption("today");
    await expect(pills.locator('[data-kind="when"]')).toHaveText("Today");
    await input.press("End");
    await input.pressSequentially(" ");
    await expect(pills.locator('[data-kind="when"]')).toHaveText("Today");
    await shot(page, "b165-i1-capture-modal.png");
    await input.press("Enter");
    await expect(dialog.getByRole("status")).toContainText(`Added “${title}”`);
    await expect(input).toHaveValue("");
    const saved = await getItem(request, title);
    expect(saved).toMatchObject({ title, scheduled_on: isoIn(0), stream: "studio", products: ["ops"], weight: 2, est_minutes: 30, description: "" });   // B-165 i2: ~30m is a real estimate, not a note
    await input.press("Escape");
    await expect(dialog).toHaveCount(0);

    // Esc on a picker closes the dialog even with text in the line (only the line itself keeps Esc for clearing).
    await page.locator("body").click({ position: { x: 5, y: 300 } });
    await page.keyboard.press("c");
    await expect(dialog).toBeVisible();
    await expect(input).toBeFocused();
    await input.fill("Kept text");
    await dialog.getByLabel("When").focus();
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);

    // Plan keeps its own n; Ctrl+K opens the capture there.
    await page.goto("/plan");
    await expect(page.getByRole("table", { name: "Plan" })).toBeVisible();
    await page.locator("body").click({ position: { x: 5, y: 300 } });
    await page.keyboard.press("Control+k");
    await expect(page.getByTestId("global-capture")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("global-capture")).toHaveCount(0);
  } finally {
    await removeByTitle(request, [title]);
  }
});

test("overdue rollover: unfinished earlier items show once, Today pulls one in, Undo puts it back, Skip clears it", async ({ page, request }) => {
  const title = uniq("Left from Monday");
  await addItem(request, { day: isoIn(-3), text: title });
  try {
    await openDesk(page);
    const roll = page.getByTestId("rollover");
    await expect(roll).toContainText("unfinished from earlier");
    const line = roll.locator("[data-rollover-row]", { hasText: title });
    await expect(line).toBeVisible();
    await line.getByRole("button", { name: `Today: ${title}` }).click();
    await expect(row(page, title)).toBeVisible();
    await expect(roll.locator("[data-rollover-row]", { hasText: title })).toHaveCount(0);
    await expect.poll(async () => (await getItem(request, title))?.scheduled_on).toBe(isoIn(0));
    await page.getByTestId("undo-toast").getByRole("button", { name: /Undo/ }).click();
    await expect(page.getByTestId("rollover").locator("[data-rollover-row]", { hasText: title })).toBeVisible();
    await expect.poll(async () => (await getItem(request, title))?.scheduled_on).toBe(isoIn(-3));
    await page.getByTestId("rollover").getByRole("button", { name: `Skip: ${title}` }).click();
    await expect(page.locator("[data-rollover-row]", { hasText: title })).toHaveCount(0);
    await expect.poll(async () => (await getItem(request, title))?.status).toBe("skipped");
  } finally {
    await removeByTitle(request, [title]);
  }
});

test("triage keys: j/k pick, x ticks, Ctrl+Z undoes, e edits, 1 defers, w sends to This week, Shift+Backspace deletes with Undo, f focuses", async ({ page, request }) => {
  const a = uniq("Triage A"), b = uniq("Triage B"), c = uniq("Triage C");
  const renamed = `${a} renamed`;
  for (const t of [a, b, c]) await addItem(request, { day: isoIn(0), text: t, stream: "studio" });
  try {
    await openDesk(page);
    await row(page, a).locator("p").first().click();
    await expect(row(page, a)).toHaveAttribute("aria-selected", "true");
    await blur(page);
    await page.keyboard.press("x");
    await expect(row(page, a)).toHaveAttribute("data-status", "done");
    await expect(page.getByTestId("undo-toast")).toContainText(`Done: ${a}`);   // Undo is offered once the write is saved
    await page.keyboard.press("Control+z");
    await expect(row(page, a)).toHaveAttribute("data-status", "open");
    await expect.poll(async () => (await getItem(request, a))?.status).toBe("open");

    await page.keyboard.press("j");
    await expect(row(page, a)).toHaveAttribute("aria-selected", "false");
    await page.keyboard.press("k");
    await expect(row(page, a)).toHaveAttribute("aria-selected", "true");

    await page.keyboard.press("e");
    const edit = page.getByRole("textbox", { name: `Edit: ${a}` });
    await expect(edit).toBeFocused();
    await edit.fill(renamed);
    await edit.press("Enter");
    await expect(row(page, renamed)).toBeVisible();
    expect(await getItem(request, renamed)).toBeTruthy();

    await row(page, renamed).locator("p").first().click();
    await blur(page);
    await page.keyboard.press("1");
    await expect(row(page, renamed)).toHaveCount(0);
    await expect(page.getByTestId("undo-toast")).toContainText(`Tomorrow: ${renamed}`);
    await expect.poll(async () => (await getItem(request, renamed))?.scheduled_on).toBe(isoIn(1));
    await page.getByTestId("undo-toast").getByRole("button", { name: /Undo/ }).click();
    await expect(row(page, renamed)).toBeVisible();

    await row(page, b).locator("p").first().click();
    await blur(page);
    await page.keyboard.press("w");
    await expect(row(page, b)).toHaveCount(0);
    // Iteration 2: This week is the first-class weekly bucket (target_week), not the stream's Now lane.
    await expect.poll(async () => ((await getItem(request, b)) as { target_week?: string | null } | undefined)?.target_week ?? null).toMatch(/^\d{4}-W\d{2}$/);
    expect(await getItem(request, b)).toMatchObject({ scheduled_on: null, lane: null });
    await expect(page.getByTestId("undo-toast")).toContainText(`This week: ${b}`);
    await page.keyboard.press("Control+z");
    await expect(row(page, b)).toBeVisible();
    await expect.poll(async () => (await getItem(request, b))?.scheduled_on ?? null).toBe(isoIn(0));
    expect(((await getItem(request, b)) as { target_week?: string | null } | undefined)?.target_week ?? null).toBeNull();

    await row(page, c).locator("p").first().click();
    await blur(page);
    await page.keyboard.press("Shift+Backspace");
    await expect(row(page, c)).toHaveCount(0);
    await expect(page.getByTestId("undo-toast")).toContainText(`Deleted: ${c}`);
    await page.getByTestId("undo-toast").getByRole("button", { name: /Undo/ }).click();
    await expect(row(page, c)).toBeVisible();
    expect(await getItem(request, c)).toMatchObject({ title: c, stream: "studio", scheduled_on: isoIn(0) });

    await row(page, renamed).locator("p").first().click();
    await blur(page);
    await page.keyboard.press("f");
    const card = page.getByTestId("focus-card");
    await expect(card).toContainText(renamed);
    await card.getByRole("button", { name: "Zen" }).click();
    await expect(desk(page)).toHaveAttribute("data-zen", "on");
    await card.getByRole("button", { name: "Clear focus" }).click();
    await expect(card).toHaveCount(0);
    await expect(desk(page)).toHaveAttribute("data-zen", "off");
  } finally {
    await removeByTitle(request, [a, renamed, b, c]);
  }
});

test("undo puts back the time, the lane and an old day: timed task to This week, dated pipeline item to Someday and deleted, 20-day-old rollover", async ({ page, request }) => {
  const timed = uniq("Undo timed"), piped = uniq("Undo piped"), old = uniq("Undo old"), done = uniq("Undo done");
  await addItem(request, { day: isoIn(0), text: timed, stream: "studio", start_min: 540, end_min: 600 });
  const p = await addItem(request, { lane: "now", text: piped, stream: "studio" });
  expect((await request.patch(`${V}/items/${p.id}`, { headers: headers(), data: { day: isoIn(0), start_min: 600, end_min: 660 } })).ok()).toBeTruthy();
  const o = await addItem(request, { day: isoIn(0), text: old });
  expect((await request.patch(`${V}/items/${o.id}`, { headers: headers(), data: { day: isoIn(-20) } })).ok()).toBeTruthy();
  const d = await addItem(request, { day: isoIn(0), text: done, stream: "studio" });
  expect((await request.patch(`${V}/items/${d.id}`, { headers: headers(), data: { status: "done" } })).ok()).toBeTruthy();
  const toast = page.getByTestId("undo-toast");
  try {
    await openDesk(page);

    // A timed task sent to This week comes back on today with its 09:00-10:00.
    await row(page, timed).locator("p").first().click();
    await blur(page);
    await page.keyboard.press("w");
    await expect(row(page, timed)).toHaveCount(0);
    await expect(toast).toContainText(`This week: ${timed}`);
    await page.keyboard.press("Control+z");
    await expect(row(page, timed)).toBeVisible();
    await expect.poll(async () => (await getItem(request, timed))?.start_min).toBe(540);
    expect(await getItem(request, timed)).toMatchObject({ lane: null, scheduled_on: isoIn(0), start_min: 540, end_min: 600 });

    // A pipeline item pulled onto today at 10:00, sent to Someday: Undo puts back Now, today and the time.
    await row(page, piped).locator("p").first().click();
    await blur(page);
    await page.keyboard.press("s");
    await expect(row(page, piped)).toHaveCount(0);
    await expect.poll(async () => (await getItem(request, piped))?.lane).toBe("backlog");
    await expect(toast).toContainText(`Someday: ${piped}`);
    await page.keyboard.press("Control+z");
    await expect(row(page, piped)).toBeVisible();
    await expect.poll(async () => (await getItem(request, piped))?.lane).toBe("now");
    expect(await getItem(request, piped)).toMatchObject({ lane: "now", scheduled_on: isoIn(0), start_min: 600, end_min: 660 });

    // The same item deleted, then Undo: back in Now, on today, at 10:00.
    await row(page, piped).locator("p").first().click();
    await blur(page);
    await page.keyboard.press("Shift+Backspace");
    await expect(row(page, piped)).toHaveCount(0);
    await expect(toast).toContainText(`Deleted: ${piped}`);
    await toast.getByRole("button", { name: /Undo/ }).click();
    await expect(row(page, piped)).toBeVisible();
    await expect.poll(async () => (await getItem(request, piped))?.start_min).toBe(600);
    expect(await getItem(request, piped)).toMatchObject({ lane: "now", stream: "studio", scheduled_on: isoIn(0), start_min: 600, end_min: 660 });

    // f on a finished row never takes the focus from the open one.
    await row(page, timed).locator("p").first().click();
    await blur(page);
    await page.keyboard.press("f");
    await expect(page.getByTestId("focus-card")).toContainText(timed);
    await row(page, done).locator("p").first().click();
    await blur(page);
    await page.keyboard.press("f");
    await page.keyboard.press("w");
    await expect(page.getByTestId("focus-card")).toContainText(timed);
    expect(await getItem(request, done)).toMatchObject({ status: "done", scheduled_on: isoIn(0), lane: null });
    await page.getByTestId("focus-card").getByRole("button", { name: "Clear focus" }).click();

    // A 20-day-old rollover item pulled onto today: Undo puts it back on its own day (the PATCH takes any past day).
    const line = page.getByTestId("rollover").locator("[data-rollover-row]", { hasText: old });
    await line.getByRole("button", { name: `Today: ${old}` }).click();
    await expect(row(page, old)).toBeVisible();
    await expect(toast).toContainText(`Today: ${old}`);
    await toast.getByRole("button", { name: /Undo/ }).click();
    await expect(page.getByTestId("rollover").locator("[data-rollover-row]", { hasText: old })).toBeVisible();
    expect((await getItem(request, old, isoIn(-21), isoIn(-14)))?.scheduled_on).toBe(isoIn(-20));
    await expect(page.getByText(/Could not undo/)).toHaveCount(0);
  } finally {
    await removeByTitle(request, [timed, piped, done]);
    const left = await getItem(request, old, isoIn(-21), isoIn(-14));
    if (left) await request.delete(`${V}/items/${left.id}`, { headers: headers() });
  }
});

test("Plan: archived streams fold into a quiet count and restore in one click", async ({ page, request }) => {
  const q = await (await request.get(`${V}/quarter`, { headers: headers() })).json();
  const shop = q.streams.find((s: { stream: string }) => s.stream === "shop");
  expect((await request.put(`${V}/quarter/stream`, { headers: headers(), data: { stream: "shop", status: "archived" } })).ok()).toBeTruthy();
  try {
    await page.goto("/plan");
    await expect(page.getByRole("table", { name: "Plan" })).toBeVisible();
    const section = page.getByTestId("archived-streams");
    const toggle = section.getByRole("button", { name: /Archived streams \(\d+\)/ });
    await expect(toggle).toBeVisible();
    await toggle.click();
    await expect(section.locator('[data-archived-stream="shop"]')).toBeVisible();
    await page.evaluate(() => window.scrollTo(0, 0));
    await shot(page, "b165-i1-plan-damex.png", true);
    await section.locator('[data-archived-stream="shop"]').getByRole("button", { name: /^Restore / }).click();
    await expect(page.locator('[data-archived-stream="shop"]')).toHaveCount(0);
    const after = await (await request.get(`${V}/quarter`, { headers: headers() })).json();
    expect(after.streams.find((s: { stream: string }) => s.stream === "shop").status).toBe("active");
  } finally {
    await request.put(`${V}/quarter/stream`, { headers: headers(), data: { stream: "shop", status: shop?.status ?? "committed" } });
  }
});

test("no sideways overflow on the desk, Plan and the capture at 1440 and 390", async ({ page }) => {
  for (const size of [{ width: 1440, height: 900 }, { width: 390, height: 844 }]) {
    await page.setViewportSize(size);
    await openDesk(page);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth), `desk at ${size.width}`).toBeLessThanOrEqual(0);
    await page.locator("#desk-capture").fill("Long line to preview @studio #ops #dns tmr !2 09:00-10:00 ~1h30m");
    await expect(page.getByTestId("capture-pills")).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth), `capture at ${size.width}`).toBeLessThanOrEqual(0);
    await page.locator("#desk-capture").fill("");
    await page.goto("/plan");
    await expect(page.locator("#plan-work")).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth), `plan at ${size.width}`).toBeLessThanOrEqual(0);
  }
});
