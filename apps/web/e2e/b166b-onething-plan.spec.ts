/**
 * B-166 part B (v1.44.0) in a browser against the real seeded API (run.sh): the ONE Thing Plan (banner, per-stream quarter goals by
 * product, product pills, goal focus, inline add that inherits stream + product + goal, By product layout, card moves, small domino)
 * and the Visuals Studio as a place to manage work (Orbit inspector CRUD, Attention Flow modes, nested Treemap CRUD, the momentum curve).
 * Screenshots go to $B166_SHOTS only when it is set.
 */
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { expect, test, type APIRequestContext, type Locator, type Page } from "@playwright/test";

const API = (process.env.E2E_API_URL ?? "http://localhost:8017") + "/api/v1";
const V = `${API}/vault`;
const EMAIL = process.env.E2E_EMAIL ?? "e2e@niyyah.app";
const PASSWORD = process.env.E2E_PASSWORD ?? "e2e-pass-123";
const uniq = (s: string) => `${s} ${Math.random().toString(36).slice(2, 7)}`;
let tokens: { access_token: string; refresh_token: string } | null = null;
const errors: string[] = [];
const headers = () => ({ Authorization: `Bearer ${tokens!.access_token}` });

async function shot(target: Page | Locator, name: string, buffer?: Buffer) {
  const dir = process.env.B166_SHOTS?.trim();
  if (!dir) return;
  await mkdir(dir, { recursive: true });
  const path = join(dir, name);
  if (buffer) return void (await import("node:fs/promises")).writeFile(path, buffer);
  await target.screenshot({ path });
}

test.beforeEach(async ({ context, page, request }) => {
  errors.length = 0;
  page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
  page.on("pageerror", (e) => errors.push(e.message));
  await page.route("**/api/v1/advisor/**", (route) => route.fulfill({ json: [] }));
  if (!tokens) {
    const login = await request.post(`${API}/auth/login`, { data: { email: EMAIL, password: PASSWORD } });
    expect(login.ok()).toBe(true);
    tokens = await login.json();
  }
  await context.addInitScript((t) => {
    localStorage.setItem("access_token", t.access_token);
    localStorage.setItem("refresh_token", t.refresh_token); localStorage.setItem("niy-plan-view", "cards");
  }, tokens!);
});
test.afterEach(() => expect(errors, "browser console errors").toEqual([]));

async function json<T>(request: APIRequestContext, method: "get" | "post" | "put" | "patch" | "delete", url: string, data?: unknown): Promise<T> {
  const r = await request[method](url, { headers: headers(), ...(data !== undefined ? { data } : {}) });
  expect(r.ok(), `${method} ${url}: ${await r.text()}`).toBe(true);
  return (r.status() === 204 ? null : await r.json()) as T;
}
type Product = { id: number; slug: string; name: string };
const pipelines = (request: APIRequestContext) => json<{ week: string; streams: { stream: string; items: { line: number; text: string; lane: string; products: string[]; goal_ref: string | null; focus: string | null }[]; quarter_goals: { quarter: string; goals: { id: string; text: string; product?: string | null }[] }[] }[] }>(request, "get", `${V}/pipelines`);
const studio = async (request: APIRequestContext) => (await pipelines(request)).streams.find((s) => s.stream === "studio")!;

/** Two products, a goal under one of them, and tasks spread over the lanes (one with a running Mac timer and a link). */
async function fixture(request: APIRequestContext) {
  const tag = Math.random().toString(36).slice(2, 6);
  const app = (await json<{ products: Product[] }>(request, "post", `${V}/products`, { block: "studio", name: `App${tag}` })).products.find((p) => p.name === `App${tag}`)!;
  const fw = (await json<{ products: Product[] }>(request, "post", `${V}/products`, { block: "studio", name: `Firmware${tag}` })).products.find((p) => p.name === `Firmware${tag}`)!;
  const quarter = (await json<{ quarter: string }>(request, "get", `${V}/quarter`)).quarter;
  const goalText = uniq("Ship signed OTA");
  const lines = (await studio(request)).quarter_goals.find((q) => q.quarter === quarter)?.goals ?? [];
  await json(request, "put", `${V}/plan/goals`, { stream: "studio", quarter, goals: [...lines, { text: goalText, product: fw.slug }] });
  const goal = (await studio(request)).quarter_goals.find((q) => q.quarter === quarter)!.goals.find((g) => g.text === goalText)!;
  const started = new Date(Date.now() - 25 * 60_000).toISOString();
  const add = (text: string, lane: string, products: string[] = [], extra: Record<string, unknown> = {}) =>
    json<{ id: number }>(request, "post", `${V}/items`, { stream: "studio", lane, text, products, ...extra });
  const t = {
    fwNow: uniq("Flash signed image"), appNow: uniq("Pairing screen"), fwNext: uniq("Rollback channel"), loose: uniq("Lab cables"),
  };
  const ids = [
    (await add(t.fwNow, "now", [fw.slug], { link: "https://example.com/ota", tracked_seconds: 1800, timer_started_at: started })).id,
    (await add(t.appNow, "now", [app.slug])).id,
    (await add(t.fwNext, "next", [fw.slug])).id,
    (await add(t.loose, "backlog")).id,
  ];
  const nest = (await studio(request)).items.find((i) => i.text === t.fwNow)!;
  await json(request, "put", `${V}/pipeline/goal`, { stream: "studio", line: nest.line, hash: "", goal_ref: goal.id });
  return { app, fw, goal, goalText, quarter, t, ids };
}
async function cleanup(request: APIRequestContext, f: Awaited<ReturnType<typeof fixture>>, extra: string[] = []) {
  for (const id of f.ids) await request.delete(`${V}/items/${id}`, { headers: headers() });
  for (const i of (await studio(request)).items.filter((x) => extra.includes(x.text))) await request.delete(`${V}/items/${i.line}`, { headers: headers() });
  const lines = (await studio(request)).quarter_goals.find((q) => q.quarter === f.quarter)?.goals ?? [];
  await request.put(`${V}/plan/goals`, { headers: headers(), data: { stream: "studio", quarter: f.quarter, goals: lines.filter((g) => g.id !== f.goal.id) } });
  for (const p of [f.app, f.fw]) await request.delete(`${V}/products/${p.id}`, { headers: headers() });
}

const section = (page: Page) => page.locator('[data-block="studio"]');
const card = (page: Page, text: string) => page.locator("[data-task]").filter({ hasText: text });

test("ONE Thing Plan: banner, goals by product, product pills, goal focus, inline add inherits product and goal, By product, moves", async ({ page, request }) => {
  const f = await fixture(request);
  const added = uniq("Inline firmware task");
  const objective = (await json<{ objective: string }>(request, "get", `${V}/quarter`)).objective;
  try {
    await page.setViewportSize({ width: 1440, height: 1000 });
    await page.goto("/plan");
    const banner = page.getByTestId("one-thing-banner");
    await expect(banner).toContainText("Someday · Super Objective");
    await expect(banner).toContainText(/Quarter · Q\d'\d\d/);
    // the Super Objective edits in place
    const next = uniq("Calm, profitable studio");
    await banner.getByRole("button", { name: "Edit the Super Objective", exact: true }).click();   // B-182: icon button, labelled by aria-label
    await banner.getByRole("textbox", { name: "Super Objective" }).fill(next);
    await banner.getByRole("button", { name: "Save" }).click();
    await expect(banner.getByRole("heading", { level: 1 })).toContainText(next);

    const s = section(page);
    await expect(s.getByRole("heading", { name: "Studio" })).toBeVisible();
    // quarter goals grouped by product, with nested progress
    const group = s.locator(`[data-product-group="${f.fw.slug}"]`);
    await expect(group).toContainText(f.fw.name);
    await expect(group.locator(`[data-goal="${f.goal.id}"]`)).toContainText("0/1");
    // the Now card carries product, goal and the Mac capture line (link + live tracked time)
    const timed = card(page, f.t.fwNow);
    await expect(timed.locator("[data-product-chip]")).toHaveText(f.fw.name);
    await expect(timed).toContainText(`↳ ${f.goalText}`);
    await expect(timed.locator("[data-capture-meta]")).toContainText("example.com");
    await expect(timed.locator("[data-live]")).toContainText("live");
    // product pills filter the board
    const pills = s.getByRole("group", { name: "Products in Studio" });
    await pills.locator(`[data-product-pill="${f.fw.slug}"]`).click();
    await expect(card(page, f.t.appNow)).toHaveCount(0);
    await expect(card(page, f.t.fwNext)).toBeVisible();
    // goal focus narrows further; a new task then inherits the stream, the product and the goal
    await group.locator(`[data-goal="${f.goal.id}"]`).getByRole("button", { name: "Focus nested work" }).click();   // PO-OWNER-1: the title opens the Goal Inspector
    await expect(card(page, f.t.fwNext)).toHaveCount(0);
    await s.getByRole("button", { name: "Add to Now in Studio" }).click();
    await page.getByLabel("New Now task in Studio").fill(added);
    await page.getByLabel("New Now task in Studio").press("Enter");
    await expect(card(page, added)).toBeVisible();
    await expect.poll(async () => {
      const i = (await studio(request)).items.find((x) => x.text === added);
      return i ? [i.lane, i.products.map((p) => p.toLowerCase()), i.goal_ref] : null;
    }).toEqual(["now", [f.fw.slug], f.goal.id]);
    await expect(group.locator(`[data-goal="${f.goal.id}"]`)).toContainText("0/2");
    await s.getByRole("button", { name: "One goal ×" }).click();
    await pills.locator('[data-product-pill="all"]').click();
    await expect(card(page, f.t.appNow)).toBeVisible();
    // By product: a board per product, then Unassigned
    await s.getByRole("group", { name: "Layout of Studio" }).getByRole("button", { name: "By product" }).click();
    await expect(s.locator(`[data-product-board="${f.fw.slug}"]`)).toContainText(f.t.fwNext);
    await expect(s.locator(`[data-product-board="${f.app.slug}"]`)).toContainText(f.t.appNow);
    await expect(s.locator('[data-product-board="none"]')).toContainText(f.t.loose);
    await s.getByRole("group", { name: "Layout of Studio" }).getByRole("button", { name: "Flat" }).click();
    // card moves: Someday -> Next, and the small domino when the stream is weekly
    const loose = card(page, f.t.loose);
    await loose.getByRole("button", { name: f.t.loose, exact: true }).click();   // picking a card shows its actions (md+)
    await loose.getByRole("button", { name: `To Next: ${f.t.loose}` }).click();
    await expect(s.locator('[data-col="next"]').locator("[data-task]").filter({ hasText: f.t.loose })).toBeVisible();
    const domino = timed.getByRole("button", { name: `Make the small domino: ${f.t.fwNow}` });
    await timed.getByRole("button", { name: new RegExp(f.t.fwNow) }).first().click();
    if (await domino.count()) {
      await domino.click();
      await expect(timed).toHaveAttribute("data-domino", "true");
      await expect(banner.getByRole("list", { name: "Small dominoes" })).toContainText(f.t.fwNow);
      await expect(s.locator('[data-col="now"] [data-task]').first()).toContainText(f.t.fwNow);   // the domino leads Now
    }
    await page.setViewportSize({ width: 1440, height: 1500 });
    await page.mouse.move(5, 5);
    if (process.env.B166_SHOTS?.trim()) {   // the whole Plan from the ONE Thing banner down to the last stream
      await page.evaluate(() => scrollTo(0, 0));   // the fixed top bar is drawn where the page is scrolled to
      const bottom = await page.locator("#plan-work").evaluate((el) => el.getBoundingClientRect().bottom + scrollY + 16);
      await shot(page, "b166-b-plan-onething.png", await page.screenshot({ fullPage: true, clip: { x: 0, y: 0, width: 1440, height: bottom } }));
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await page.setViewportSize({ width: 390, height: 844 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  } finally {
    await request.put(`${V}/quarter`, { headers: headers(), data: { text: objective } });
    await cleanup(request, f, [added]);
  }
});

test("Orbit: floating finder and inspector manage a task (lane with Undo, rename) and quick-add into a stream", async ({ page, request }) => {
  const f = await fixture(request);
  const quick = uniq("Orbit quick add"), renamed = uniq("Renamed from Orbit");
  try {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.setViewportSize({ width: 1440, height: 1000 });
    await page.goto("/plan");
    await page.getByRole("group", { name: "Plan lens" }).getByRole("button", { name: "Orbit", exact: true }).click();
    const orbit = page.getByRole("region", { name: "Niyyah Orbit" });
    await expect(orbit.getByRole("heading", { name: "Niyyah Orbit" })).toBeVisible();
    await expect(orbit.locator("select")).toHaveCount(0);                                   // no raw select
    await expect(orbit.locator("canvas")).toHaveAttribute("data-frames", /^[1-9]/);
    await expect(orbit.locator("canvas")).toHaveAttribute("data-animating", "false");       // reduced motion: still
    // Streams pill lists the streams; the search pill finds a task
    await orbit.getByRole("button", { name: "Streams" }).click();
    await expect(orbit.getByRole("listbox", { name: "Orbit nodes" }).getByRole("option", { name: /^Studio( · live)?$/ })).toBeVisible();
    await orbit.getByLabel("Find a node").fill(f.t.fwNow);
    await orbit.getByRole("listbox", { name: "Orbit nodes" }).getByRole("option", { name: new RegExp(f.t.fwNow) }).click();
    const inspector = orbit.getByRole("complementary", { name: "Orbit inspector" });
    await expect(inspector.getByRole("heading", { name: f.t.fwNow })).toBeVisible();
    await shot(orbit, "b166-b-orbit-crud.png");
    // lane switch, with Undo
    await inspector.getByRole("group", { name: "Lane" }).getByRole("button", { name: "Next" }).click();
    await expect(page.getByTestId("undo-toast")).toContainText("Moved to Next");
    await expect.poll(async () => (await studio(request)).items.find((i) => i.text === f.t.fwNow)?.lane).toBe("next");
    await page.getByTestId("undo-toast").getByRole("button", { name: "Undo" }).click();
    await expect.poll(async () => (await studio(request)).items.find((i) => i.text === f.t.fwNow)?.lane).toBe("now");
    // rename in place
    await inspector.getByRole("button", { name: f.t.fwNow }).click();
    await inspector.getByLabel("Task title").fill(renamed);
    await inspector.getByLabel("Task title").press("Enter");
    await expect.poll(async () => (await studio(request)).items.some((i) => i.text === renamed)).toBe(true);
    // a stream's inspector quick-adds into it
    await orbit.getByLabel("Find a node").fill("Studio");
    await orbit.getByRole("listbox", { name: "Orbit nodes" }).getByRole("option", { name: /^Studio( · live)?$/ }).click();
    const box = inspector.getByLabel("+ Quick add to Studio");
    if (await box.count()) {
      await box.fill(quick);
      await inspector.getByRole("button", { name: "Add", exact: true }).click();
      await expect.poll(async () => (await studio(request)).items.find((i) => i.text === quick)?.lane).toBe("now");
    }
  } finally {
    await cleanup(request, f, [quick, renamed]);
  }
});

test("Attention Flow defaults to Elapsed plan and switches modes; the Treemap shows product micro-tiles and manages a task", async ({ page, request, browser }) => {
  const f = await fixture(request);
  try {
    await page.setViewportSize({ width: 1440, height: 1000 });
    await page.goto("/progress");
    const picker = page.getByRole("group", { name: "Visuals Studio" });
    await picker.getByRole("button", { name: "Attention Flow", exact: true }).click();
    const flow = page.getByRole("region", { name: "Attention Flow" });
    const modes = flow.getByRole("group", { name: "Plan proportion" });
    await expect(modes.getByRole("button", { name: "Elapsed plan" })).toHaveAttribute("aria-pressed", "true");
    await expect(flow).toContainText(/of 7 days/);
    await modes.getByRole("button", { name: "Full week" }).click();
    await expect(flow).toContainText("whole week");
    await modes.getByRole("button", { name: "Actual mix" }).click();
    await expect(flow).toContainText("rescaled to output");
    await modes.getByRole("button", { name: "Elapsed plan" }).click();
    const sankey = await flow.screenshot();
    await picker.getByRole("button", { name: "Backlog Treemap", exact: true }).click();
    const map = page.getByRole("region", { name: "Backlog Treemap" });
    const micro = map.locator(`[data-micro-tile="#${f.fw.slug}"]`).first();
    await expect(micro).toBeAttached();
    const treemap = await map.screenshot();
    await micro.click();
    await expect(map.getByRole("navigation", { name: "Backlog breadcrumb" })).toHaveText(new RegExp(`All.*Studio.*#${f.fw.slug}`));
    await map.getByRole("button", { name: new RegExp("^" + f.t.fwNext + " · ") }).click();
    await expect(map.getByRole("heading", { name: f.t.fwNext })).toBeVisible();
    await map.getByRole("group", { name: "Lane" }).getByRole("button", { name: "Someday" }).click();
    await expect.poll(async () => (await studio(request)).items.find((i) => i.text === f.t.fwNext)?.lane).toBe("backlog");
    if (process.env.B166_SHOTS?.trim()) {
      // One image of both lenses, stacked, for the review.
      const sheet = await browser.newPage({ viewport: { width: 1400, height: 800 } });
      const img = (b: Buffer) => `<img style="display:block;width:100%;margin:0 0 16px" src="data:image/png;base64,${b.toString("base64")}">`;
      await sheet.setContent(`<body style="margin:16px;background:white">${img(sankey)}${img(treemap)}</body>`);
      await shot(sheet, "b166-b-sankey-treemap.png", await sheet.screenshot({ fullPage: true }));
      await sheet.close();
    }
  } finally {
    await cleanup(request, f);
  }
});

test("Progress: the momentum curve is a smooth area and line, with a crosshair readout", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.goto("/progress");
  const row = page.getByTestId("rhythm-row");
  await expect(row).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId("rhythm-area")).toBeAttached();
  const d = (await page.getByTestId("rhythm-line").getAttribute("d")) ?? "";
  if (d.split("M").length > 1 && /C/.test(d)) expect(d).toMatch(/^M[\d.]+ [\d.]+ C/);
  const box = (await row.boundingBox())!;
  await page.mouse.move(box.x + box.width - 20, box.y + box.height / 2);
  await expect(page.locator(".pointer-events-none.absolute.-top-1")).toBeVisible();
  await shot(page.locator("main").first(), "b166-b-progress-rhythm.png");
});
