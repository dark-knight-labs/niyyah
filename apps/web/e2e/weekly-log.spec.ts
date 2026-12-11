import { expect, test } from "@playwright/test";

/** A task captured by a device token under a stream shows in the Plan page's Weekly log, on today, under that stream. */
const API = process.env.E2E_API_URL ?? "http://localhost:8017";
const EMAIL = process.env.E2E_EMAIL ?? "e2e@niyyah.app";
const PASSWORD = process.env.E2E_PASSWORD ?? "e2e-pass-123";

const errors: string[] = [];
let expectedRefusal = false; // a test that makes the server say no on purpose sets this, so that 422 is not counted as an error
test.beforeEach(({ page }) => {
  errors.length = 0;
  expectedRefusal = false;
  // The Plan page's advisor panel asks for /advisor/proposals, which this seeded account answers with 404 (not part of this section):
  // failed requests are listed by URL so that one is skipped and any other, the weekly log's own included, still fails the test.
  page.on("console", (m) => { if (m.type() === "error" && !m.text().includes("status of 404") && !(expectedRefusal && m.text().includes("status of 422"))) errors.push(m.text()); });
  page.on("pageerror", (e) => errors.push(String(e)));
  page.on("response", (r) => { if (r.status() >= 400 && !r.url().includes("/advisor/proposals") && !(expectedRefusal && r.status() === 422)) errors.push(`${r.status()} ${r.url()}`); });
});
test.afterEach(() => { expect(errors, "browser console errors").toEqual([]); });

// One sign-in for the whole file: the sign-in route is rate limited per address, and the full browser run signs in once per test.
let session: { tokens: { access_token: string; refresh_token: string }; as: { Authorization: string } } | null = null;
async function login(request: import("@playwright/test").APIRequestContext) {
  if (session) return session;
  const response = await request.post(`${API}/api/v1/auth/login`, { data: { email: EMAIL, password: PASSWORD } });
  expect(response.ok()).toBeTruthy();
  const tokens = await response.json();
  session = { tokens, as: { Authorization: `Bearer ${tokens.access_token}` } };
  return session;
}

test("weekly log: a captured task appears under its stream, and finishing it counts", async ({ page, context, request }) => {
  const { tokens, as } = await login(request);
  const made = await request.post(`${API}/api/v1/devices/tokens`, { headers: as, data: { name: `e2e weekly log ${Date.now().toString(36)}` } });
  expect(made.status()).toBe(201);
  const device = await made.json();
  const asDevice = { Authorization: `Bearer ${device.token}` };
  try {
    const options = await (await request.get(`${API}/api/v1/capture/options`, { headers: asDevice })).json();
    const stream = options.streams[0];
    test.skip(!stream, "the e2e account has no stream to file under");
    const text = `weekly log e2e ${Date.now().toString(36)}`;
    const key = crypto.randomUUID();
    const created = await request.post(`${API}/api/v1/vault/items`, { headers: asDevice, data: { text, stream: stream.slug, client_id: key } });
    expect(created.status()).toBe(201);

    await context.addInitScript((t) => { localStorage.setItem("access_token", t.access_token); localStorage.setItem("refresh_token", t.refresh_token); localStorage.setItem("niy-plan-view", "cards"); localStorage.setItem("niy-desk-mode", "calendar"); }, tokens);
    await page.goto("/plan");
    const log = page.locator("#plan-weekly-log");
    await expect(log.getByRole("heading", { name: /Weekly log/ })).toBeVisible();
    await expect(log.getByText(text)).toBeVisible();
    await expect(log.getByRole("list", { name: "Finished per stream" })).toContainText(stream.name);

    const patched = await request.patch(`${API}/api/v1/capture/tasks/${key}`, { headers: asDevice, data: { done: true } });
    expect(patched.ok()).toBeTruthy();
    await page.reload();
    await expect(log.getByText(text)).toBeVisible();
    await expect(log.locator("li:has(> .sr-only)", { hasText: text }).getByText("Finished:")).toHaveCount(1);
  } finally {
    await request.delete(`${API}/api/v1/devices/tokens/${device.id}`, { headers: as });
  }
});

test("weekly log: previous and next are disabled at the supported year boundaries", async ({ page, context, request }) => {
  const { tokens, as } = await login(request);
  await context.addInitScript((t) => { localStorage.setItem("access_token", t.access_token); localStorage.setItem("refresh_token", t.refresh_token); localStorage.setItem("niy-plan-view", "cards"); }, tokens);
  let edge = "2000-W01";
  await page.route(/\/api\/v1\/vault\/weekly-log(?:\?.*)?$/, async (route) => {
    if (new URL(route.request().url()).searchParams.has("week")) return route.continue();
    const response = await request.get(`${API}/api/v1/vault/weekly-log`, { headers: as, params: { week: edge } });
    expect(response.ok()).toBeTruthy();
    return route.fulfill({ response });
  });

  await page.goto("/plan");
  const log = page.locator("#plan-weekly-log");
  await expect(log).toContainText("2000-W01");
  await expect(log.getByRole("button", { name: "Previous week" })).toBeDisabled();
  await expect(log.getByRole("button", { name: "Next week" })).toBeEnabled();
  await log.getByRole("button", { name: "Next week" }).click();
  await expect(log).toContainText("2000-W02");

  edge = "2100-W52";
  await page.reload();
  await expect(log).toContainText("2100-W52");
  await expect(log.getByRole("button", { name: "Previous week" })).toBeEnabled();
  await expect(log.getByRole("button", { name: "Next week" })).toBeDisabled();
  await log.getByRole("button", { name: "Previous week" }).click();
  await expect(log).toContainText("2100-W51");
});

test("weekly log: a long unbroken title wraps inside its row on mobile; nothing clips, the actions stay on its first line", async ({ page, context, request }) => {
  const { tokens, as } = await login(request);
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Dhaka", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
  const text = `overflow-check-${"x".repeat(250)}`;
  const created = await request.post(`${API}/api/v1/vault/items`, { headers: as, data: { text, day: today, stream: "studio" } });
  expect(created.status()).toBe(201);
  await context.addInitScript((t) => { localStorage.setItem("access_token", t.access_token); localStorage.setItem("refresh_token", t.refresh_token); localStorage.setItem("niy-plan-view", "cards"); }, tokens);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/plan");
  const log = page.locator("#plan-weekly-log");
  const entry = log.locator("li:has(> .sr-only)", { hasText: text });
  await expect(entry).toBeVisible();
  // PO-8: the title wraps (no scroll box, no clipping) and the actions stay in reach on the title's first line.
  const sizes = await entry.locator("[data-log-text]").evaluate((el) => ({ client: el.clientWidth, scroll: el.scrollWidth, lines: Math.round(el.getBoundingClientRect().height / parseFloat(getComputedStyle(el).lineHeight)), top: el.getBoundingClientRect().top + parseFloat(getComputedStyle(el).lineHeight) / 2 }));
  expect(sizes.scroll).toBeLessThanOrEqual(sizes.client + 1);
  expect(sizes.lines).toBeGreaterThan(1);
  const actions = await entry.locator("[data-log-actions]").boundingBox();
  expect(Math.abs(actions!.y + actions!.height / 2 - sizes.top)).toBeLessThanOrEqual(2);
  expect(actions!.x + actions!.width).toBeLessThanOrEqual(390);
  await expect(entry.getByRole("button", { name: /^Edit overflow-check-/ })).toBeVisible();
  expect(await log.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBeTruthy();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBeTruthy();
});

test("Settings, Plan and Overview agree with the API for each week start", async ({ page, context, request }) => {
  const { as } = await login(request);
  await signIn(context, request);
  const base = `${API}/api/v1/vault`;
  const saved = await (await request.get(`${base}/schedule`, { headers: as })).json();
  try {
    // Nothing saved is Sunday (6): the page shows it and the log starts there. Then Monday and Saturday, and Sunday again, saved.
    // The week start cannot be unset through the API (an older client's save keeps the choice), so the account ends on a saved Sunday.
    for (const [index, first] of [6, 0, 5, 6].entries()) {
      await page.goto("/settings");
      const select = page.getByLabel("First day of the week");
      if (index === 0 && !("week_start" in saved.meta)) await expect(select).toHaveValue("6");
      else {
        await select.selectOption(String(first));
        const wrote = page.waitForResponse((r) => r.url().endsWith("/config/schedule") && r.request().method() === "PUT");
        await page.getByRole("button", { name: "Save settings" }).click();
        expect((await wrote).ok()).toBeTruthy();
      }
      const log = await (await request.get(`${base}/weekly-log`, { headers: as })).json();
      expect((new Date(log.start + "T12:00:00Z").getUTCDay() + 6) % 7).toBe(first);
      await page.goto("/plan");
      const view = page.getByTestId("weekly-log");
      await expect(view.locator("p[aria-live]")).toContainText(log.week);
      await expect(view.locator("li[data-day]").first()).toHaveAttribute("data-day", log.start);
      await expect(view.locator("li[data-day]").last()).toHaveAttribute("data-day", log.end);
      await expect(page.getByTestId("one-thing-banner")).toContainText(`This week · ${log.week.slice(5)} ·`);   // the ONE Thing banner names the same week
      const items = page.waitForRequest((r) => {
        const url = new URL(r.url());
        return url.pathname.endsWith("/vault/items") && url.searchParams.get("from") === log.start && url.searchParams.get("to") === log.end;
      });
      await page.goto("/calendar");
      await items;
    }
  } finally {
    const restored = await request.put(`${base}/config/schedule`, { headers: as, data: { meta: saved.meta, ...saved.days } });
    expect(restored.ok()).toBeTruthy();
  }
});

// --- Create, edit, move, finish and delete from the log itself ---------------------------------------------------------------------
const dhakaToday = () => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Dhaka", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
const shift = (iso: string, n: number) => new Date(Date.parse(`${iso}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const weekday = (iso: string) => new Date(`${iso}T00:00:00Z`).getUTCDay(); // 0 = Sunday, the log's first day

async function signIn(context: import("@playwright/test").BrowserContext, request: import("@playwright/test").APIRequestContext) {
  const { tokens, as } = await login(request);
  await context.addInitScript((t) => { localStorage.setItem("access_token", t.access_token); localStorage.setItem("refresh_token", t.refresh_token); localStorage.setItem("niy-plan-view", "cards"); localStorage.setItem("niy-desk-mode", "calendar"); }, tokens);
  return as;
}

/** Walk the log, from the week it shows now, to the week that holds `iso`, with the Previous / Next buttons. */
async function showWeek(log: import("@playwright/test").Locator, _today: string, iso: string) {
  const shown = (await log.locator("li[data-day]").first().getAttribute("data-day")) as string;
  const startOfWeek = shift(iso, -weekday(iso));
  const weeks = Math.round((Date.parse(`${startOfWeek}T00:00:00Z`) - Date.parse(`${shown}T00:00:00Z`)) / (7 * 86_400_000));
  const button = log.getByRole("button", { name: weeks < 0 ? "Previous week" : "Next week" });
  for (let i = 0; i < Math.abs(weeks); i++) {
    const label = await log.locator("p[aria-live]").innerText();
    await button.click();
    await expect(log.locator("p[aria-live]")).not.toHaveText(label);
  }
  await expect(log.locator(`li[data-day="${iso}"]`)).toBeVisible();
}

async function addEntry(log: import("@playwright/test").Locator, page: import("@playwright/test").Page, iso: string, text: string, opts: { stream?: string; link?: string } = {}) {
  const row = log.locator(`li[data-day="${iso}"]`);
  await row.getByRole("button", { name: /^Add an entry on/ }).click();
  const form = row.getByRole("form", { name: "New entry" });
  await form.getByLabel("Text").fill(text);
  if (opts.stream) { await form.getByRole("button", { name: "Stream" }).click(); await page.getByRole("menuitemradio", { name: opts.stream }).click(); }
  if (opts.link) await form.getByLabel("Link").fill(opts.link);
  await form.getByLabel("Text").press("Enter"); // Enter in the text field saves: no pointer needed
  await expect(row.getByText(text, { exact: true })).toBeVisible();
  await expect(form).toHaveCount(0);
}

test("weekly log: add, edit, move, finish and delete on a past, the current and a future day, and under Unfiled", async ({ page, context, request }) => {
  const as = await signIn(context, request);
  const today = dhakaToday();
  const past = shift(today, -7);   // the oldest day a task can be planned on
  const future = shift(today, 14);
  const tag = Date.now().toString(36);
  const created: string[] = [];
  await page.goto("/plan");
  const log = page.locator("#plan-weekly-log");
  await expect(log.getByRole("heading", { name: /Weekly log/ })).toBeVisible();

  try {
    // current day: one Unfiled with a link, one under a stream
    const loose = `unfiled ${tag}`;
    const filed = `filed ${tag}`;
    await showWeek(log, today, today);
    await addEntry(log, page, today, loose, { link: "https://example.com/log" });
    await addEntry(log, page, today, filed, { stream: "Studio" });
    created.push(loose, filed);
    const todayRow = log.locator(`li[data-day="${today}"]`);
    await expect(todayRow.getByText("Unfiled", { exact: true })).toBeVisible();
    await expect(todayRow.getByRole("link", { name: `Open the link of ${loose}` })).toHaveAttribute("href", "https://example.com/log");
    await expect(log.getByRole("list", { name: "Finished per stream" })).toContainText("Unfiled");

    // read back from the server after a reload: nothing was only on screen
    await page.reload();
    await expect(log.locator(`li[data-day="${today}"]`).getByText(loose, { exact: true })).toBeVisible();

    // edit: text, then file the Unfiled one under a stream; Escape cancels an edit
    await todayRow.getByRole("button", { name: `Edit ${loose}`, exact: true }).click();
    await page.keyboard.press("Escape");
    await expect(todayRow.getByRole("form")).toHaveCount(0);
    await todayRow.getByRole("button", { name: `Edit ${loose}`, exact: true }).click();
    const edit = todayRow.getByRole("form", { name: `Edit ${loose}` });
    await edit.getByLabel("Text").fill(`${loose} renamed`);
    await edit.getByRole("button", { name: "Stream" }).click();
    await page.getByRole("menuitemradio", { name: "Studio" }).click();
    await edit.getByLabel("Minutes spent").fill("25");
    await edit.getByRole("button", { name: "Save" }).click();
    created[0] = `${loose} renamed`;
    await expect(todayRow.getByText(`${loose} renamed`)).toBeVisible();
    await expect(todayRow.getByText("25m")).toBeVisible();

    // move an open entry to the week's other end, finish it there, and it stays on that day
    const target = shift(today, weekday(today) === 6 ? -1 : 6 - weekday(today));
    await todayRow.getByRole("button", { name: `Edit ${filed}`, exact: true }).click();
    const move = todayRow.getByRole("form", { name: `Edit ${filed}` });
    await move.getByRole("button", { name: "Day" }).click();
    await page.getByRole("menuitemradio").nth(weekday(target)).click();
    await move.getByRole("button", { name: "Save" }).click();
    const targetRow = log.locator(`li[data-day="${target}"]`);
    await expect(targetRow.getByText(filed, { exact: true })).toBeVisible();
    await expect(todayRow.getByText(filed, { exact: true })).toHaveCount(0);
    await targetRow.getByRole("checkbox", { name: `Finish ${filed}` }).check({ force: true });
    await expect(targetRow.locator("li:has(> .sr-only)", { hasText: filed }).getByText("Finished:")).toHaveCount(1);
    await page.reload();
    await expect(log.locator(`li[data-day="${target}"]`).getByText(filed, { exact: true })).toBeVisible(); // a finished entry is still on its own day, not today
    // a finished entry moves too
    await log.locator(`li[data-day="${target}"]`).getByRole("button", { name: `Edit ${filed}`, exact: true }).click();
    const again = log.locator(`li[data-day="${target}"]`).getByRole("form", { name: `Edit ${filed}` });
    await again.getByRole("button", { name: "Day" }).click();
    await page.getByRole("menuitemradio").nth(weekday(today)).click();
    await again.getByRole("button", { name: "Save" }).click();
    await expect(log.locator(`li[data-day="${today}"]`).getByText(filed, { exact: true })).toBeVisible();

    // past day (an earlier week) and future day (two weeks on), both Unfiled; each can be edited, moved and deleted
    for (const [iso, label] of [[past, "past"], [future, "future"]] as const) {
      await showWeek(log, today, iso);
      const text = `${label} ${tag}`;
      await addEntry(log, page, iso, text);
      created.push(text);
      const row = log.locator(`li[data-day="${iso}"]`);
      await expect(row.getByText("Unfiled", { exact: true })).toBeVisible();
      await row.getByRole("button", { name: `Edit ${text}`, exact: true }).click();
      await row.getByRole("form", { name: `Edit ${text}` }).getByLabel("Text").fill(`${text} edited`);
      await row.getByRole("form").getByRole("button", { name: "Save" }).click();
      await expect(row.getByText(`${text} edited`)).toBeVisible();
      created[created.length - 1] = `${text} edited`;
      // move within the week to its first day, then delete (a confirmation first, which Keep cancels)
      const first = shift(iso, -weekday(iso));
      if (first !== iso && (label === "future" || first >= shift(today, -7))) {
        await row.getByRole("button", { name: `Edit ${text} edited`, exact: true }).click();
        await row.getByRole("form").getByRole("button", { name: "Day" }).click();
        await page.getByRole("menuitemradio").nth(0).click();
        await row.getByRole("form").getByRole("button", { name: "Save" }).click();
        await expect(log.locator(`li[data-day="${first}"]`).getByText(`${text} edited`)).toBeVisible();
      }
      const where = log.locator(`li:has-text("${text} edited")`);
      await where.getByRole("button", { name: `Delete ${text} edited`, exact: true }).click();
      await where.getByRole("button", { name: "Keep" }).click();
      await expect(where.getByText(`${text} edited`)).toBeVisible();
      await where.getByRole("button", { name: `Delete ${text} edited`, exact: true }).click();
      await where.getByRole("button", { name: new RegExp(`^Delete “${text}`) }).click();
      await expect(log.getByText(`${text} edited`)).toHaveCount(0);
      created.pop();
    }

    // the current-week entries: delete them from the log too
    await showWeek(log, today, today);
    for (const text of [...created]) {
      const where = log.locator(`li:has-text("${text}")`).last();
      await where.getByRole("button", { name: `Delete ${text}`, exact: true }).click();
      await where.getByRole("button", { name: new RegExp(`^Delete “${text.slice(0, 20)}`) }).click();
      await expect(log.getByText(text, { exact: true })).toHaveCount(0);
      created.splice(created.indexOf(text), 1);
    }
    await page.reload();
    await expect(log.getByText(tag)).toHaveCount(0); // gone on the server, not just on screen
  } finally {
    // whatever a failed run left behind: any item of this run, found through the log's own week reads
    for (const iso of [today, past, future]) {
      const days = await (await request.get(`${API}/api/v1/vault/items`, { headers: as, params: { from: iso, to: iso } })).json();
      for (const item of days.items ?? []) if (item.kind === "task" && String(item.title).includes(tag)) await request.delete(`${API}/api/v1/vault/items/${item.id}`, { headers: as });
    }
  }
});

test("weekly log: a refused change is rolled back and says why; the keyboard reaches every control", async ({ page, context, request }) => {
  const as = await signIn(context, request);
  const today = dhakaToday();
  const text = `rollback ${Date.now().toString(36)}`;
  const made = await request.post(`${API}/api/v1/vault/items`, { headers: as, data: { text, day: today, stream: "studio" } });
  expect(made.status()).toBe(201);
  const id = (await made.json()).id as number;
  try {
    await page.goto("/plan");
    const log = page.locator("#plan-weekly-log");
    const row = log.locator(`li[data-day="${today}"]`);
    await expect(row.getByText(text, { exact: true })).toBeVisible();

    expectedRefusal = true;
    await page.route(new RegExp(`/api/v1/vault/items/${id}$`), (route) => route.request().method() === "PATCH"
      ? route.fulfill({ status: 422, contentType: "application/json", body: JSON.stringify({ detail: "unknown stream" }) }) : route.continue());
    // rename + refile: refused, so the old text and group come back and the reason shows
    await row.getByRole("button", { name: `Edit ${text}`, exact: true }).focus();
    await page.keyboard.press("Enter");
    const edit = row.getByRole("form", { name: `Edit ${text}` });
    await expect(edit.getByLabel("Text")).toBeFocused();
    await edit.getByLabel("Text").fill("should not stick");
    await page.keyboard.press("Enter");
    await expect(log.getByRole("alert")).toContainText("unknown stream");
    await page.unroute(new RegExp(`/api/v1/vault/items/${id}$`));
    await page.reload();
    await expect(log.locator(`li[data-day="${today}"]`).getByText(text, { exact: true })).toBeVisible();
    await expect(log.getByText("should not stick")).toHaveCount(0);

    // the tick box is a real checkbox: Space finishes it
    const box = log.locator(`li[data-day="${today}"]`).getByRole("checkbox", { name: `Finish ${text}` });
    await box.focus();
    await page.keyboard.press("Space");
    await expect(log.locator(`li[data-day="${today}"] li:has(> .sr-only)`, { hasText: text }).getByText("Finished:")).toHaveCount(1);
  } finally {
    await request.delete(`${API}/api/v1/vault/items/${id}`, { headers: as });
  }
});

test("weekly log: add several entries at once, then give each a stream and products by the menus and by #tags", async ({ page, context, request }) => {
  const as = await signIn(context, request);
  const today = dhakaToday();
  const tag = Date.now().toString(36);
  const names = [`Item-1 ${tag}`, `Item-2 ${tag}`, `Item-3 ${tag}`];
  const prodA = `pa${tag}`;
  const prodB = `pb${tag}`;
  const productIds: number[] = [];
  for (const name of [prodA, prodB]) {
    const made = await request.post(`${API}/api/v1/vault/products`, { headers: as, data: { block: "studio", name } });
    expect(made.ok()).toBeTruthy();
    productIds.push(...((await made.json()).products as { id: number; slug: string }[]).filter((p) => p.slug === name).map((p) => p.id));
  }
  try {
    await page.goto("/plan");
    const log = page.locator("#plan-weekly-log");
    const row = log.locator(`li[data-day="${today}"]`);
    await expect(log.getByRole("heading", { name: /Weekly log/ })).toBeVisible();
    await showWeek(log, today, today);

    // bulk: markers are trimmed, no stream, Ctrl+Enter adds, the box closes
    await row.getByRole("button", { name: /^Add an entry on/ }).click();
    await row.getByRole("button", { name: "Add several" }).click();
    const bulk = row.getByRole("form", { name: "Add several entries" });
    await bulk.getByLabel("Entries, one per line").fill(`${names[0]}\n- ${names[1]}\n\n3. ${names[2]}`);
    await expect(bulk).toContainText("3 of 50 lines");
    await bulk.getByLabel("Entries, one per line").press("Control+Enter");
    for (const n of names) await expect(row.getByText(n, { exact: true })).toBeVisible();
    await expect(bulk).toHaveCount(0);
    await page.reload();
    const unfiled = log.locator(`li[data-day="${today}"] >> text=Unfiled`).first();
    await expect(unfiled).toBeVisible();
    for (const n of names) await expect(row.getByText(n, { exact: true })).toBeVisible();

    // edit 1: stream and product from the menus
    await row.getByRole("button", { name: `Edit ${names[0]}`, exact: true }).click();
    const one = row.getByRole("form", { name: `Edit ${names[0]}` });
    await expect(one.getByRole("button", { name: "Products" })).toBeDisabled(); // products need a stream
    await one.getByRole("button", { name: "Stream" }).click();
    await page.getByRole("menuitemradio", { name: "Studio" }).click();
    await one.getByRole("button", { name: "Products" }).click();
    await page.getByRole("menuitemcheckbox", { name: prodA }).click();
    await page.keyboard.press("Escape");
    await one.getByRole("button", { name: "Save" }).click();
    await expect(row.locator("li", { hasText: names[0] }).getByTitle("Product")).toHaveText(`#${prodA}`);

    // edit 2: the same by typing a #tag (it files the entry and becomes a chip; an unknown tag stays text with a hint)
    await row.getByRole("button", { name: `Edit ${names[1]}`, exact: true }).click();
    const two = row.getByRole("form", { name: `Edit ${names[1]}` });
    await two.getByLabel("Text").fill(`${names[1]} #${prodB} #nosuchproduct`);
    await expect(two).toContainText("#nosuchproduct is not a product");
    await two.getByRole("button", { name: "Save" }).click();
    const second = row.locator("li", { hasText: names[1] });
    await expect(second.getByTitle("Product")).toHaveText(`#${prodB}`);
    await expect(second).toContainText("#nosuchproduct");
    await expect(second).toContainText(`${names[1]} #nosuchproduct`);
    // PO-7: the parser hint lives in the composer only; a saved entry never prints it.
    await expect(second).not.toContainText("is not a product");

    // server agrees after a reload; entry 3 is still Unfiled and has no product
    await page.reload();
    await expect(row.locator("li", { hasText: names[0] }).getByTitle("Product")).toHaveText(`#${prodA}`);
    await expect(row.locator("li", { hasText: names[1] }).getByTitle("Product")).toHaveText(`#${prodB}`);
    await expect(row.locator("li", { hasText: names[2] }).getByTitle("Product")).toHaveCount(0);
    await expect(row.getByText("Studio", { exact: true })).toBeVisible();
    await expect(row.getByText("Unfiled", { exact: true })).toBeVisible();
  } finally {
    const days = await (await request.get(`${API}/api/v1/vault/items`, { headers: as, params: { from: today, to: today } })).json();
    for (const item of days.items ?? []) if (item.kind === "task" && String(item.title).includes(tag)) await request.delete(`${API}/api/v1/vault/items/${item.id}`, { headers: as });
    for (const id of productIds) await request.delete(`${API}/api/v1/vault/products/${id}`, { headers: as });
  }
});
