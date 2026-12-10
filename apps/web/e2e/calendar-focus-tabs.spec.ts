import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";

/**
 * B-166 Part A (Niyyah v1.43.0) E2E verification:
 * - Dedicated single-purpose top navigation (Focus | Calendar | Plan | Habits | Map | Progress | Stash) + g-chords
 * - Full-page Google Calendar on /calendar: zero sidebar, zero HabitsPanel, top-bar Quick Create & "+ Create",
 *   grid click-to-create popover, Event Inspector popover CRUD (edit, archive, delete + 5s Undo),
 *   collapsible sleep hours (default collapsed 26px strips -> expand 24h), zoom in/out (buttons + [/] hotkeys) on Week & Day grids
 * - Ultra-clean Focus tab on /: This Week forward on left rail (+ add & → Today), zero bottom drawers, quiet Stash link
 * - Consolidated /habits: Today's Habit Check-In Strip + Installing/On Rails/Watching board
 * - Dedicated /stash: Overdue & Carryover, Archived Vault, Daily Log & Evening Votes + Evening Sweep
 * - Desktop 1440px & Mobile 390px zero horizontal overflow, zero console errors, Damex Light & Dark (night)
 */
const API = process.env.E2E_API_URL ?? "http://localhost:8017";
const EMAIL = process.env.E2E_EMAIL ?? "e2e@niyyah.app";
const PASSWORD = process.env.E2E_PASSWORD ?? "e2e-pass-123";
/** Proof screenshots only when B166_SHOTS names a directory; unset (CI) writes nothing outside e2e/out. */
const SHOTS = process.env.B166_SHOTS?.trim() ?? "";

async function shot(page: Page, name: string, fullPage = false) {
  if (!SHOTS) return;
  mkdirSync(SHOTS, { recursive: true });
  await page.screenshot({ path: join(SHOTS, name), fullPage });
}

let tokens: { access_token: string; refresh_token: string } | null = null;
const errors: string[] = [];
let seq = 0;
const uniq = (base: string) => `${base} ${Date.now().toString(36)}${seq++}`;
const headers = () => ({ Authorization: `Bearer ${tokens!.access_token}` });
const V = `${API}/api/v1/vault`;
const isoIn = (offset = 0) => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Dhaka" }).format(new Date(Date.now() + offset * 86_400_000));

test.beforeEach(async ({ context, request, page }) => {
  errors.length = 0;
  page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
  page.on("pageerror", (e) => errors.push(String(e)));
  await page.route("**/api/v1/advisor/**", (route) => route.fulfill({ json: [] }));
  if (!tokens) {
    const r = await request.post(`${API}/api/v1/auth/login`, { data: { email: EMAIL, password: PASSWORD } });
    expect(r.ok()).toBeTruthy();
    tokens = await r.json();
  }
  await context.addInitScript((t) => {
    localStorage.setItem("access_token", t.access_token);
    localStorage.setItem("refresh_token", t.refresh_token);
    if (!sessionStorage.getItem("b166-init")) {
      localStorage.removeItem("niy-skin");
      localStorage.removeItem("niy-cal-zoom");
      localStorage.removeItem("niy-cal-collapse-sleep");
      localStorage.removeItem("niy-calendar-view");
      localStorage.setItem("niy-theme", "light");
      sessionStorage.setItem("b166-init", "1");
    }
  }, tokens!);
});
test.afterEach(() => { expect(errors, "browser console errors").toEqual([]); });

async function addItem(request: APIRequestContext, body: Record<string, unknown>) {
  const r = await request.post(`${V}/items`, { headers: headers(), data: body });
  expect(r.ok(), await r.text()).toBeTruthy();
  return r.json() as Promise<{ id: number; title: string }>;
}

async function deleteById(request: APIRequestContext, ids: number[]) {
  for (const id of ids) {
    await request.delete(`${V}/items/${id}`, { headers: headers() }).catch(() => undefined);
  }
}

async function deleteByPrefix(request: APIRequestContext, prefixes: string[]) {
  const r = await request.get(`${V}/items?from=${isoIn(-6)}&to=${isoIn(6)}`, { headers: headers() });
  expect(r.ok(), await r.text()).toBeTruthy();
  const dated = ((await r.json()).items ?? []) as { id: number; title: string; kind: string }[];
  for (const item of dated) {
    if (item.kind === "task" && prefixes.some((p) => item.title.includes(p))) {
      await request.delete(`${V}/items/${item.id}`, { headers: headers() }).catch(() => undefined);
    }
  }
  for (const p of prefixes) {
    const a = await request.get(`${V}/archive?q=${encodeURIComponent(p)}`, { headers: headers() });
    const arch = ((await a.json()).items ?? []) as { id: number; title: string }[];
    for (const item of arch) {
      if (item.title.includes(p)) {
        await request.delete(`${V}/items/${item.id}`, { headers: headers() }).catch(() => undefined);
      }
    }
  }
}

test("dedicated top nav (7 tabs) & g-chord navigation including g f, g o, g c, g h, g a", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/");
  await expect(page.locator("[data-desk]")).toBeVisible({ timeout: 30_000 });
  const nav = page.getByRole("navigation", { name: "Main" }).first();
  await expect(nav.getByRole("link")).toHaveText(["Focus", "Calendar", "Plan", "Habits", "Map", "Progress", "Stash"]);

  const pressChord = async (key: string) => {
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await page.keyboard.press("g");
    await page.keyboard.press(key);
  };

  await pressChord("c");
  await expect(page).toHaveURL(/\/calendar$/);
  await expect(page.locator("[data-cal-view]")).toBeVisible({ timeout: 30_000 });

  await pressChord("h");
  await expect(page).toHaveURL(/\/habits$/);
  await expect(page.getByTestId("habits-today-strip")).toBeVisible();

  await pressChord("a");
  await expect(page).toHaveURL(/\/stash$/);
  await expect(page.getByTestId("stash-page")).toBeVisible();

  await pressChord("f");
  await expect(page).toHaveURL(/\/$/);
  await expect(page.locator("[data-desk]")).toBeVisible();

  await pressChord("p");
  await expect(page).toHaveURL(/\/plan$/);
  await pressChord("o");
  await expect(page).toHaveURL(/\/$/);
  await expect(page.locator("[data-desk]")).toBeVisible();
});

test("/calendar: full-page zero distraction, top-bar create, grid click-create, edit/archive/Undo, collapsible sleep & zoom", async ({ page, request }) => {
  const today = isoIn(0);
  const topTitle = uniq("TopBar Design Review");
  const slotTitle = uniq("Grid Slot Sync");
  const editedTitle = `${slotTitle} Updated`;
  const cleanupTitles = [topTitle, slotTitle, editedTitle];
  try {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/calendar");
    await expect(page.locator("[data-cal-view='week-grid']")).toBeVisible({ timeout: 30_000 });

    // 100% distraction-free: no left sidebar (This week / DayPreview) and no Habits panel underneath.
    await expect(page.getByRole("region", { name: "This week" })).toHaveCount(0);
    await expect(page.locator("[data-ring-preview]")).toHaveCount(0);
    await expect(page.getByRole("region", { name: "Habits" })).toHaveCount(0);

    // Top-bar Quick Create sits AT THE TOP (never underneath the calendar!).
    const calBar = page.locator("[data-cal-bar]");
    const scroller = page.getByTestId("week-grid-scroller");
    const barBox = (await calBar.boundingBox())!;
    const gridBox = (await scroller.boundingBox())!;
    const inputBox = (await page.locator("#quick-add-title").boundingBox())!;
    expect(inputBox.y, "Quick Create input is inside the top bar").toBeLessThan(gridBox.y);
    expect(barBox.y + barBox.height, "top bar sits directly above the grid").toBeLessThanOrEqual(gridBox.y + 4);

    // Collapsible Sleep is ON by default with 26px collapsed strips -> expands to 24h -> collapses back.
    const sleepToggle = page.getByTestId("cal-sleep-toggle");
    await expect(sleepToggle).toHaveAttribute("aria-pressed", "true");
    await expect(sleepToggle).toContainText("Sleep hidden");
    const strips = page.locator("[data-sleep-strip]");
    expect(await strips.count()).toBeGreaterThanOrEqual(1);
    const firstStripBox = (await strips.first().boundingBox())!;
    expect(Math.round(firstStripBox.height)).toBe(26);
    const collapsedScrollH = await scroller.evaluate((el) => el.scrollHeight);

    // Create an event right from the top-bar inline Quick Create (with stream parsed cleanly via day word).
    await page.locator("#quick-add-title").fill(`${topTitle} today 11:00-12:00 @studio`);
    await page.locator("#quick-add-title").press("Enter");
    const topCard = page.locator(`[data-grid-day="${today}"] [data-item^="t:"]`, { hasText: topTitle });
    await expect(topCard).toBeVisible({ timeout: 15_000 });

    // Capture b166-a-calendar-week.png (full-page Google Calendar week grid with collapsed sleep + top-bar create!)
    await shot(page, "b166-a-calendar-week.png", false);

    // Clicking the collapsed sleep strip expands all 24 hours (total scrollHeight increases cleanly).
    await strips.first().click();
    await expect(sleepToggle).toHaveAttribute("aria-pressed", "false");
    await expect(sleepToggle).toContainText("24h");
    await expect(page.locator("[data-sleep-strip]")).toHaveCount(0);
    const expandedScrollH = await scroller.evaluate((el) => el.scrollHeight);
    expect(expandedScrollH).toBeGreaterThan(collapsedScrollH);

    // Toggle sleep back ON and verify Zoom In / Out visibly changes pixel height per hour.
    await sleepToggle.click();
    await expect(sleepToggle).toHaveAttribute("aria-pressed", "true");
    const hourRow = page.locator(`[data-grid-day="${today}"] [data-hour-row="12"]`);
    const hStd = (await hourRow.boundingBox())!.height;
    expect(Math.round(hStd)).toBe(48);

    await page.getByTestId("cal-zoom").getByRole("button", { name: "Zoom in" }).click();
    await expect(page.getByTestId("cal-zoom-label")).toHaveText("Roomy");
    expect(Math.round((await hourRow.boundingBox())!.height)).toBe(68);

    // Hotkeys ] and [ zoom in/out cleanly
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await page.keyboard.press("]");
    await expect(page.getByTestId("cal-zoom-label")).toHaveText("Detail");
    expect(Math.round((await hourRow.boundingBox())!.height)).toBe(96);

    await page.keyboard.press("[");
    await page.keyboard.press("[");
    await expect(page.getByTestId("cal-zoom-label")).toHaveText("Standard");
    expect(Math.round((await hourRow.boundingBox())!.height)).toBe(48);

    // Click an empty slot on the grid -> opens anchored Create Event Popover -> Enter saves immediately!
    const col = page.locator(`[data-grid-day="${today}"]`);
    const colBox = (await col.boundingBox())!;
    const h15 = (await col.locator('[data-hour-row="15"]').boundingBox())!;
    await page.mouse.click(colBox.x + colBox.width / 2, h15.y + 12);
    const createPop = page.getByTestId("grid-create-popover");
    await expect(createPop).toBeVisible();
    const titleInput = createPop.getByRole("textbox", { name: "Event title" });
    await expect(titleInput).toBeFocused();
    await titleInput.fill(slotTitle);
    await titleInput.press("Enter");
    await expect(createPop).toHaveCount(0);
    const slotCard = col.locator('[data-item^="t:"]', { hasText: slotTitle });
    await expect(slotCard).toBeVisible({ timeout: 15_000 });

    // Switch to Day view, zoom to Roomy, click our new item to open anchored Event Inspector Popover!
    await page.getByTestId("cal-view-switcher").getByRole("button", { name: "Day", exact: true }).click();
    await expect(page.locator("[data-cal-view='day-grid']")).toBeVisible();
    await page.getByTestId("cal-zoom").getByRole("button", { name: "Zoom in" }).click();
    await expect(page.getByTestId("cal-zoom-label")).toHaveText("Roomy");
    const dayHour12 = page.locator('[data-testid="day-grid-scroller"] [data-hour-row="12"]');
    expect(Math.round((await dayHour12.boundingBox())!.height)).toBe(68);
    expect(await page.locator('[data-testid="day-grid-scroller"] [data-sleep-strip]').count()).toBeGreaterThanOrEqual(1);

    const dayCard = page.locator('[data-testid="day-grid-scroller"] [data-item^="t:"]', { hasText: slotTitle });
    await dayCard.scrollIntoViewIfNeeded();
    await dayCard.click();
    const inspector = page.getByTestId("item-inspector-popover");
    await expect(inspector).toBeVisible();

    // Capture b166-a-calendar-day-zoom.png (full-page Day grid zoomed in + event popover!)
    await shot(page, "b166-a-calendar-day-zoom.png", false);

    // Edit title inside the Event Inspector popover, then Archive + Undo via 5s toast!
    const titleBox = inspector.getByRole("textbox", { name: "Title" });
    await titleBox.fill(editedTitle);
    await titleBox.press("Enter");
    await expect(page.locator('[data-testid="day-grid-scroller"] [data-item^="t:"]', { hasText: editedTitle })).toBeVisible({ timeout: 10_000 });

    await inspector.getByRole("button", { name: "Archive" }).click();
    await expect(inspector).toHaveCount(0);
    await expect(page.getByTestId("undo-toast")).toContainText(`Archived: ${editedTitle}`);
    await expect(page.locator('[data-testid="day-grid-scroller"] [data-item^="t:"]', { hasText: editedTitle })).toHaveCount(0);

    // Undo brings it right back!
    const restored = page.waitForResponse((r) => r.url().includes("/vault/items/") && r.request().method() === "PATCH");
    await page.getByTestId("undo-toast").getByRole("button", { name: /Undo/ }).click();
    await restored;
    await expect(page.locator('[data-testid="day-grid-scroller"] [data-item^="t:"]', { hasText: editedTitle })).toBeVisible({ timeout: 10_000 });

    // Top-bar "+ Create" button opens anchored popover right under the top bar (NEVER at bottom!)
    await page.getByTestId("cal-create-btn").click();
    const topPop = page.getByTestId("topbar-create-popover");
    await expect(topPop).toBeVisible();
    const topPopBox = (await topPop.boundingBox())!;
    expect(topPopBox.y).toBeLessThan(180);
    await page.keyboard.press("Escape");
    await expect(topPop).toHaveCount(0);
  } finally {
    await deleteByPrefix(request, cleanupTitles);
  }
});

test("/: ultra-clean Focus tab with This Week moved forward on left rail and zero bottom clutter", async ({ page, request }) => {
  const weeklyTitle = uniq("Focus Weekly Pull");
  const overdueTitle = uniq("Focus Quiet Overdue");
  const madeOverdue = await addItem(request, { day: isoIn(-2), text: overdueTitle });
  try {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/");
    await expect(page.locator("[data-desk]")).toBeVisible({ timeout: 30_000 });

    // Zero clutter: no bottom drawers, no inline HabitsPanel, no DeskModeSwitch, no giant rollover table.
    await expect(page.getByTestId("desk-mode")).toHaveCount(0);
    await expect(page.getByRole("region", { name: "Habits" })).toHaveCount(0);
    await expect(page.getByRole("navigation", { name: "Drawers" })).toHaveCount(0);
    await expect(page.locator("[data-rollover-row]")).toHaveCount(0);

    // Full DayPreview clock view moved from Calendar's left bar with ALL features intact:
    // ‹ › day preview stepper, Today reset chip, RoutineRing + Fullscreen clock, NowCard, ModePicker + Stars!
    const ringPreview = page.locator("[data-ring-preview]");
    await expect(ringPreview).toBeVisible();
    await expect(ringPreview).toHaveAttribute("data-date", isoIn(0));
    await expect(page.locator("[data-ring-today]")).toHaveCount(0);
    await expect(page.getByRole("progressbar", { name: "Stars today" })).toBeVisible();
    await expect(page.getByRole("button", { name: /^Day mode:/ })).toBeVisible();

    // Step forward 1 day via › stepper: switches to preview mode + reveals Today reset chip
    await page.getByRole("button", { name: "Next day schedule" }).click();
    await expect(ringPreview).toHaveAttribute("data-date", isoIn(1));
    await expect(page.locator("[data-now-preview]")).toBeVisible();
    await expect(page.locator("[data-ring-today]")).toBeVisible();

    // Reset back to Today
    await page.locator("[data-ring-today]").click();
    await expect(ringPreview).toHaveAttribute("data-date", isoIn(0));
    await expect(page.locator("[data-ring-today]")).toHaveCount(0);

    // Fullscreen clock button opens full-viewport clock dialog with side labels & closes cleanly on Escape
    await page.getByTestId("clock-fullscreen-btn").click();
    const fsClock = page.getByTestId("fullscreen-clock");
    await expect(fsClock).toBeVisible();
    await expect(fsClock.getByRole("group", { name: "24-hour routine ring" })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(fsClock).toHaveCount(0);

    // Quiet 1-line overdue link points to /stash
    await expect(page.getByTestId("overdue-hint")).toContainText("overdue from earlier");
    await expect(page.getByTestId("overdue-hint").getByRole("link", { name: /Stash/ })).toHaveAttribute("href", "/stash?tab=overdue");

    // This Week is forward on the left rail with 1-click "+" add and "→ Today" pull!
    const thisWeek = page.getByTestId("focus-this-week");
    await expect(thisWeek).toBeVisible();
    const addWeekly = thisWeek.getByRole("textbox", { name: "Add to this week" });
    await addWeekly.fill(weeklyTitle);
    await addWeekly.press("Enter");
    const bucket = thisWeek.getByTestId("week-bucket");
    await expect(bucket).toContainText(weeklyTitle);

    // Capture b166-a-focus-clean.png (ultra-clean Focus tab with This Week forward on left rail!)
    await shot(page, "b166-a-focus-clean.png", false);

    // Pull it straight onto Today in 1 click!
    await bucket.getByRole("button", { name: `Today: ${weeklyTitle}` }).click();
    await expect(page.locator("li[data-desk-row]", { hasText: weeklyTitle })).toBeVisible();
    await expect(page.getByTestId("undo-toast")).toContainText(`Today: ${weeklyTitle}`);
  } finally {
    await deleteById(request, [madeOverdue.id]);
    await deleteByPrefix(request, [weeklyTitle]);
  }
});

test("Mac Capture extras: link, deadline_at, tracked_seconds & live timer_started_at on Focus and Calendar popover (with XSS rejection)", async ({ page, request }) => {
  const liveTitle = uniq("Mac Live Capture");
  const bankedTitle = uniq("Mac Banked Overdue");
  const badLinkTitle = uniq("Mac Unsafe Link");
  const now = Date.now();
  const startedIso = new Date(now - 5_000).toISOString();
  const futureDeadline = new Date(now + 2 * 3600_000).toISOString();
  const pastDeadline = new Date(now - 2 * 3600_000).toISOString();

  // Backend strictly rejects javascript: URLs too (422)
  const badRes = await request.post(`${V}/items`, {
    headers: headers(),
    data: { day: isoIn(0), text: "Reject me", link: "javascript:alert(1)" },
  });
  expect(badRes.status()).toBe(422);

  const liveItem = await addItem(request, {
    day: isoIn(0),
    text: liveTitle,
    stream: "studio",
    link: "https://github.com/niyyah/mac-capture/pull/42",
    deadline_at: futureDeadline,
    tracked_seconds: 2520, // 42m banked
    timer_started_at: startedIso,
  });
  const bankedItem = await addItem(request, {
    day: isoIn(0),
    text: bankedTitle,
    stream: "studio",
    deadline_at: pastDeadline,
    tracked_seconds: 4500, // 1h 15m banked, no running timer
  });
  const badLinkItem = await addItem(request, {
    day: isoIn(0),
    text: badLinkTitle,
  });

  try {
    // Defense-in-depth: even if a non-http(s) link ever reached the UI payload, Focus Desk must refuse to render it as an anchor.
    await page.route("**/api/v1/vault/items?*", async (route) => {
      const response = await route.fetch();
      const json = await response.json();
      if (Array.isArray(json.items)) {
        for (const it of json.items) {
          if (it.id === badLinkItem.id) it.link = "javascript:alert(1)";
        }
      }
      await route.fulfill({ response, json });
    });

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/");
    await expect(page.locator("[data-desk]")).toBeVisible({ timeout: 30_000 });

    const liveRow = page.locator(`li[data-desk-row="${liveItem.id}"]`);
    await expect(liveRow).toBeVisible();
    const link = liveRow.getByTestId("item-link");
    await expect(link).toHaveAttribute("href", "https://github.com/niyyah/mac-capture/pull/42");
    await expect(link).toHaveAttribute("target", "_blank");
    await expect(link).toHaveAttribute("rel", "noopener noreferrer");
    await expect(link).toContainText("github.com");

    const deadline = liveRow.getByTestId("item-deadline");
    await expect(deadline).toContainText(/^Due /);
    await expect(deadline).not.toHaveAttribute("data-overdue", "true");

    const tracked = liveRow.getByTestId("item-tracked");
    await expect(tracked).toHaveAttribute("data-live-timer", "true");
    await expect(tracked).toContainText("LIVE");
    const t0 = await tracked.innerText();
    await expect.poll(async () => tracked.innerText(), { timeout: 3_500 }).not.toBe(t0);

    // Banked-only task with past deadline shows 1h 15m (not LIVE) and overdue highlight
    const bankedRow = page.locator(`li[data-desk-row="${bankedItem.id}"]`);
    await expect(bankedRow.getByTestId("item-tracked")).toContainText("1h 15m");
    await expect(bankedRow.getByTestId("item-tracked")).not.toHaveAttribute("data-live-timer", "true");
    await expect(bankedRow.getByTestId("item-deadline")).toHaveAttribute("data-overdue", "true");

    // Injected javascript: link must NEVER render an anchor
    const badRow = page.locator(`li[data-desk-row="${badLinkItem.id}"]`);
    await expect(badRow).toBeVisible();
    await expect(badRow.getByTestId("item-link")).toHaveCount(0);
    await expect(badRow.locator("a")).toHaveCount(0);

    // Triage move + Undo preserves link, deadline_at, tracked_seconds, and timer_started_at!
    await liveRow.getByRole("button", { name: `Tomorrow: ${liveTitle}` }).click();
    await expect(page.getByTestId("undo-toast")).toContainText(`Tomorrow: ${liveTitle}`);
    await page.getByTestId("undo-toast").getByRole("button", { name: /Undo/ }).click();
    await expect(page.locator(`li[data-desk-row="${liveItem.id}"]`)).toBeVisible();

    await page.unroute("**/api/v1/vault/items?*");
    const check = await request.get(`${V}/items?from=${isoIn(0)}&to=${isoIn(0)}`, { headers: headers() });
    expect(check.ok()).toBeTruthy();
    const afterUndo = ((await check.json()).items as Record<string, unknown>[]).find((i) => i.id === liveItem.id);
    expect(afterUndo?.link).toBe("https://github.com/niyyah/mac-capture/pull/42");
    expect(afterUndo?.deadline_at).toBeTruthy();
    expect(afterUndo?.tracked_seconds).toBe(2520);
    expect(afterUndo?.timer_started_at).toBeTruthy();

    // On /calendar, clicking the Mac-captured task opens the Inspector Popover with link editing + deadline & live tracked time
    await page.goto("/calendar");
    await expect(page.locator("[data-cal-view]")).toBeVisible({ timeout: 30_000 });
    await page.getByRole("button", { name: "Day", exact: true }).click();
    await expect(page.locator('[data-cal-view="day-grid"]')).toBeVisible();
    const calItem = page.getByRole("button", { name: new RegExp(`Details: ${liveTitle}`) });
    await expect(calItem).toBeVisible({ timeout: 10_000 });
    await calItem.click();

    const details = page.getByRole("region", { name: "Item details" });
    await expect(details).toBeVisible();
    await expect(details.getByTestId("inspector-link")).toHaveAttribute("href", "https://github.com/niyyah/mac-capture/pull/42");
    await expect(details.getByTestId("inspector-deadline")).toContainText(/^Due /);
    await expect(details.getByTestId("inspector-tracked")).toHaveAttribute("data-live-timer", "true");
    await expect(details.getByTestId("inspector-tracked")).toContainText("LIVE");

    // Reject javascript: in inspector Link field cleanly with alert, then accept valid https:// edit
    const linkInput = details.getByRole("textbox", { name: "Link" });
    await linkInput.fill("javascript:alert(1)");
    await linkInput.press("Enter");
    await expect(details.getByRole("alert")).toContainText("http:// or https://");

    const updatedUrl = "https://linear.app/niyyah/issue/B-166";
    const patched = page.waitForResponse((r) => r.url().includes(`/vault/items/${liveItem.id}`) && r.request().method() === "PATCH" && r.status() === 200);
    await linkInput.fill(updatedUrl);
    await linkInput.press("Enter");
    await patched;
    await expect(details.getByTestId("inspector-link")).toHaveAttribute("href", updatedUrl);
    await expect(details.getByTestId("inspector-link")).toContainText("linear.app");
  } finally {
    await deleteById(request, [liveItem.id, bankedItem.id, badLinkItem.id]);
  }
});

test("/habits: dedicated single home with Today's check-in strip + Installing/Rails/Watching board", async ({ page, request }) => {
  const name = uniq("Morning Dhikr");
  const made = await request.post(`${V}/habits`, {
    headers: headers(),
    data: { name, block: "soul", stream: "studio", per_week: 7, minimum: "2 minutes" },
  });
  expect(made.ok(), await made.text()).toBeTruthy();
  const habitId = ((await made.json()).habits as { id: number; name: string }[]).find((h) => h.name === name)!.id;
  try {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/habits");
    const strip = page.getByTestId("habits-today-strip");
    await expect(strip).toBeVisible({ timeout: 30_000 });
    const countBefore = await page.getByTestId("habits-progress-count").innerText();
    const row = strip.locator(`[data-habit-checkin="${habitId}"]`);
    await expect(row).toBeVisible();
    await row.getByRole("button", { name: `Check ${name}` }).click();
    await expect(row.getByRole("button", { name: `Uncheck ${name}` })).toHaveAttribute("aria-pressed", "true");
    await expect(page.getByTestId("habits-progress-count")).not.toHaveText(countBefore);

    // Full Installing / On Rails / Watching board lives right beneath it in sync.
    const board = page.locator("#habits-board");
    await expect(board).toBeVisible();
    await expect(board).toContainText(name);
    await expect(board).toContainText("Installing");
  } finally {
    await request.delete(`${V}/habits/${habitId}`, { headers: headers() });
  }
});

test("/stash: Overdue & Carryover, Archived Vault, Daily Log & Evening Votes + Evening Sweep", async ({ page, request }) => {
  const overdueA = uniq("Stash Overdue A");
  const archivedB = uniq("Stash Archived B");
  const logNote = uniq("Stash Reflection Note");
  const itemA = await addItem(request, { day: isoIn(-2), text: overdueA, stream: "studio" });
  const itemB = await addItem(request, { day: isoIn(0), text: archivedB, stream: "studio" });
  await request.patch(`${V}/items/${itemB.id}`, { headers: headers(), data: { archived: true } });
  try {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/stash");
    await expect(page.getByTestId("stash-page")).toBeVisible({ timeout: 30_000 });

    // Tab 1: Overdue & Carryover
    const overduePanel = page.getByTestId("stash-overdue");
    await expect(overduePanel.locator("[data-rollover-row]", { hasText: overdueA })).toBeVisible();

    // Capture b166-a-stash.png (dedicated /stash page!)
    await shot(page, "b166-a-stash.png", false);

    await overduePanel.getByRole("button", { name: `Today: ${overdueA}` }).click();
    await expect(overduePanel.locator("[data-rollover-row]", { hasText: overdueA })).toHaveCount(0);
    await expect(page.getByTestId("undo-toast")).toContainText(`Today: ${overdueA}`);
    await page.getByTestId("undo-toast").getByRole("button", { name: /Undo/ }).click();
    await expect(overduePanel.locator("[data-rollover-row]", { hasText: overdueA })).toBeVisible();

    // Tab 2: Archived Vault
    await page.getByTestId("stash-tab-archive").click();
    const archivePanel = page.getByTestId("stash-archive");
    await archivePanel.getByRole("textbox", { name: "Search the archive" }).fill(archivedB);
    await expect(archivePanel.locator("[data-archive-row]", { hasText: archivedB })).toBeVisible();
    await archivePanel.getByRole("button", { name: `Restore to today: ${archivedB}` }).click();
    await expect(archivePanel.locator("[data-archive-row]", { hasText: archivedB })).toHaveCount(0);

    // Tab 3: Daily Log & Evening Votes + Evening Sweep
    await page.getByTestId("stash-tab-reflection").click();
    await expect(page.getByTestId("stash-votes")).toBeVisible();
    await expect(page.getByTestId("stash-log")).toBeVisible();
    const logInput = page.getByRole("textbox", { name: "Add a daily log entry" });
    await logInput.fill(logNote);
    await logInput.press("Enter");
    await expect(page.getByTestId("stash-log")).toContainText(logNote);
    // Clean up our log note via Remove button
    const entryLi = page.getByTestId("stash-log").locator("li", { hasText: logNote });
    await entryLi.getByRole("button", { name: "Remove log entry" }).click({ force: true });
    await expect(page.getByTestId("stash-log")).not.toContainText(logNote);

    await page.getByTestId("stash-sweep-btn").click();
    await expect(page.getByTestId("sweep")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("sweep")).toHaveCount(0);
  } finally {
    await deleteById(request, [itemA.id, itemB.id]);
  }
});

test("zero overflow & clean Damex light/dark across /, /calendar, /habits, /stash at 1440px and 390px", async ({ page }) => {
  for (const theme of ["light", "dark"] as const) {
    for (const vp of [{ width: 1440, height: 900 }, { width: 390, height: 844 }]) {
      await page.setViewportSize(vp);
      for (const path of ["/", "/calendar", "/habits", "/stash"]) {
        await page.goto(path);
        await page.evaluate((t) => document.documentElement.setAttribute("data-theme", t), theme);
        if (path === "/") await expect(page.locator("[data-desk]")).toBeVisible({ timeout: 30_000 });
        else if (path === "/calendar") await expect(page.locator("[data-cal-view]")).toBeVisible({ timeout: 30_000 });
        else if (path === "/habits") await expect(page.getByTestId("habits-today-strip")).toBeVisible({ timeout: 30_000 });
        else await expect(page.getByTestId("stash-page")).toBeVisible({ timeout: 30_000 });
        const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
        expect(overflow, `${path} ${theme} at ${vp.width}px`).toBeLessThanOrEqual(0);
      }
    }
  }
});
