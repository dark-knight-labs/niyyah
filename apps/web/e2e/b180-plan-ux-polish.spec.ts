/**
 * B-180 in a browser against the real seeded API (run.sh):
 * 1. Flush-left alignment of Pipeline, Done, and Later / Backlog trays on Someday rows (matching 26'Q4 / later).
 * 2. Clickable Quarter / LATER badge popover with strictly current + 3 next quarters + Later (plus cell + and Goal Inspector parity),
 *    supporting Goal -> quarter (WIP=1 aware), Goal -> Later (preserving nested goal_ref), LATER -> quarter (WIP=1 aware, no duplicate),
 *    and queued Later goal -> quarter / Later.
 * 3. Visible nested items on the /plan table by default when open nested items exist, plus quiet inline "+ nested" on 0-item goals.
 * 4. Full Product CRUD on /plan (Create, Inline Rename, Reorder ↑/↓, Delete with quiet inline confirmation) in Matrix & Cards.
 * 5. Spacious 2-tier CaptureBar (wide input >=80% on desktop, concise Now/Next/Someday pills, compact Type <select>, Stream & Product pickers).
 * 6. Two-way atomic Blocker <-> Task conversion from Matrix rows, Cards rows, NoteCard (with lane choice), and ItemCard (cleaning blocked_by refs).
 * Screenshots are written to $B180_SHOTS when set.
 */
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import { showTask } from "./plan-trays";

const API = (process.env.E2E_API_URL ?? "http://localhost:8017") + "/api/v1";
const V = `${API}/vault`;
const EMAIL = process.env.E2E_EMAIL ?? "e2e@niyyah.app";
const PASSWORD = process.env.E2E_PASSWORD ?? "e2e-pass-123";
let tokens: { access_token: string; refresh_token: string } | null = null;
const errors: string[] = [];
const headers = () => ({ Authorization: `Bearer ${tokens!.access_token}` });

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
    localStorage.setItem("refresh_token", t.refresh_token);
    localStorage.setItem("niy-plan-view", "matrix");
    localStorage.setItem("niy-plan-matrix-density-v1", "full");
  }, tokens!);
});
test.afterEach(() => expect(errors, "browser console errors").toEqual([]));

type Item = {
  line: number; hash: string; text: string; description: string; lane: string; done: boolean;
  products: string[]; goal_ref: string | null; label_month: string | null; blocked_by: string[];
};
type Goal = { id: string; text: string; done: boolean; product?: string | null };
type Product = { id: number; slug: string; name: string; position: number };
type Stream = { stream: string; items: Item[]; products: Product[]; quarter_goals: { quarter: string; goals: Goal[] }[] };
type Note = { line: number; id: string | null; hash: string; kind: string; title: string; body: string; open: boolean | null };

async function studio(request: APIRequestContext): Promise<Stream> {
  const r = await request.get(`${V}/pipelines`, { headers: headers() });
  expect(r.ok()).toBe(true);
  return (await r.json()).streams.find((s: Stream) => s.stream === "studio");
}
async function studioNotes(request: APIRequestContext): Promise<Note[]> {
  const r = await request.get(`${V}/notebooks`, { headers: headers() });
  expect(r.ok()).toBe(true);
  return (await r.json()).streams.find((s: { stream: string }) => s.stream === "studio").entries;
}
const nextQ = (q: string) => (q.endsWith("4") ? `${Number(q.slice(0, 4)) + 1}-Q1` : `${q.slice(0, 6)}${Number(q.slice(-1)) + 1}`);
const qTag = (q: string) => `${q.slice(2, 4)}'${q.slice(5)}`;
const goalsOf = async (request: APIRequestContext, q: string) => (await studio(request)).quarter_goals.find((x) => x.quarter === q)?.goals ?? [];
const itemOf = async (request: APIRequestContext, text: string) => (await studio(request)).items.find((i) => i.text === text);

async function shoot(page: Page, dir: string, name: string, opts: { fullPage?: boolean } = {}) {
  await page.mouse.move(5, 5);
  await page.screenshot({ path: join(dir, name), fullPage: opts.fullPage ?? false });
}

test("B-180 reqs 1, 2, 3, 5: flush trays, Quarter/Later picker (3 next + Later), visible nested items, 2-tier CaptureBar", async ({ page, request }) => {
  test.setTimeout(180_000);
  const t = Math.random().toString(36).slice(2, 6);
  const prodName = `SLEEP${t}`.toUpperCase();
  const quarter = (await (await request.get(`${V}/quarter`, { headers: headers() })).json()).quarter as string;
  const q1 = nextQ(quarter), q2 = nextQ(q1), q3 = nextQ(q2), q4 = nextQ(q3);
  const gActive = `Sleep After Isha ${t}`;
  const gOccupied = `Existing Q2 Goal ${t}`;
  const gDone = `Finished Goal ${t}`;
  const lActive = `Active Later ${t}`, lPipe1 = `Pipe Later 1 ${t}`, lPipe2 = `Pipe Later 2 ${t}`;
  const books = [`Book One ${t}`, `Book Two ${t}`, `Book Three ${t}`];
  const shots = process.env.B180_SHOTS?.trim();
  const b181Shots = process.env.B181_SHOTS?.trim();
  if (shots) await mkdir(shots, { recursive: true });
  if (b181Shots) await mkdir(b181Shots, { recursive: true });

  // Seed product + active goal + done goal + occupied q2 goal + 3 loose Someday items (1 active + 2 in Pipeline)
  expect((await request.post(`${V}/products`, { headers: headers(), data: { block: "studio", name: prodName } })).ok()).toBe(true);
  const slug = (await studio(request)).products.find((p) => p.name === prodName)!.slug;
  const beforeQ0 = await goalsOf(request, quarter);
  const beforeQ2 = await goalsOf(request, q2);
  expect((await request.put(`${V}/plan/goals`, {
    headers: headers(),
    data: { stream: "studio", quarter, goals: [...beforeQ0, { text: gActive, done: false, product: slug }, { text: gDone, done: true, product: slug }] },
  })).ok()).toBe(true);
  expect((await request.put(`${V}/plan/goals`, {
    headers: headers(),
    data: { stream: "studio", quarter: q2, goals: [...beforeQ2, { text: gOccupied, done: false, product: slug }] },
  })).ok()).toBe(true);
  const gActiveId = (await goalsOf(request, quarter)).find((g) => g.text === gActive)!.id;
  for (const text of [lActive, lPipe1, lPipe2]) {
    expect((await request.post(`${V}/items`, { headers: headers(), data: { text, lane: "backlog", stream: "studio", products: [slug] } })).ok()).toBe(true);
  }

  try {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/plan");
    await page.getByLabel("Block", { exact: true }).selectOption("studio");

    // ---- Req 5: Spacious 2-tier CaptureBar (>=80% input width, concise Horizon pills, compact Kind <select>) ----
    const capBar = page.getByTestId("capture-bar");
    const capInput = page.locator("#plan-capture");
    await expect(capBar).toBeVisible();
    const [barBox, inputBox] = [await capBar.boundingBox(), await capInput.boundingBox()];
    expect(inputBox!.width / barBox!.width, "capture input share of bar width").toBeGreaterThanOrEqual(0.8);
    const kindSel = page.getByLabel("Kind", { exact: true });
    await expect(kindSel).toHaveValue("task");
    await expect(kindSel.locator("option")).toHaveText(["Task", "Blocker", "Idea", "Meeting", "Habit"]);
    const horizon = page.getByRole("group", { name: "Horizon" });
    await expect(horizon.getByRole("button")).toHaveText(["Now", "Next", "Someday"]);
    await expect(horizon.getByRole("button", { name: "Now", exact: true })).toHaveAttribute("title", "This week");
    await expect(horizon.getByRole("button", { name: "Now", exact: true })).toHaveAttribute("aria-pressed", "true");
    // Keyboard shortcut "/" focuses #plan-capture
    await page.mouse.click(5, 300);
    await page.keyboard.press("/");
    await expect(capInput).toBeFocused();
    await page.keyboard.press("Escape");

    // ---- Req 1: Flush-left Backlog and Done trays on Someday row ----
    const row = page.locator(`[data-matrix-stream="studio"] [data-matrix-row="${slug}"]`);
    await expect(row.locator(`[data-goal="${gActiveId}"]`)).toBeVisible();
    const goalBadgeBox = (await row.locator(`[data-goal="${gActiveId}"] [data-quarter-trigger]`).boundingBox())!;
    // B-191: NO loose Someday item sits above the Backlog tray; all 3 collapse into the single Backlog (3) tray
    await expect(row.locator('[data-station="someday"]')).toHaveCount(0);
    await expect(row.locator('[data-backlog="someday"] [data-task]')).toHaveCount(0);
    const pipeBtn = row.locator('[data-backlog="someday"]').getByRole("button", { name: "Backlog (3)" });
    const doneBtn = row.locator("[data-done-goals]").getByRole("button", { name: "Done (1)" });
    const pipeBtnBox = (await pipeBtn.boundingBox())!;
    const doneBtnBox = (await doneBtn.boundingBox())!;
    expect(Math.abs(pipeBtnBox.x - goalBadgeBox.x), "Backlog header flush with quarter tag").toBeLessThanOrEqual(4);
    expect(Math.abs(doneBtnBox.x - goalBadgeBox.x), "Done header flush with quarter tag").toBeLessThanOrEqual(4);
    await pipeBtn.click();
    await expect(row.locator('[data-backlog="someday"] [data-task]')).toHaveCount(3);
    const pipeChildBadgeBox = (await row.locator('[data-backlog="someday"] [data-task]').first().locator("[data-quarter-trigger]").boundingBox())!;
    expect(Math.abs(pipeChildBadgeBox.x - pipeBtnBox.x), "Backlog child row flush with Backlog header").toBeLessThanOrEqual(4);
    expect(Math.abs(pipeChildBadgeBox.x - goalBadgeBox.x), "Backlog child badge flush with quarter tag").toBeLessThanOrEqual(4);

    // ---- Req 3: Quiet inline "+ nested" on 0-item goal, then visibly expanded nested items on table by default ----
    const nestBtn = row.locator(`[data-goal="${gActiveId}"]`).getByRole("button", { name: `Nested work of ${gActive}: 0 of 0 done` });
    await expect(nestBtn).toHaveText("+ nested");
    expect(Number(await nestBtn.evaluate((el) => getComputedStyle(el).opacity))).toBeGreaterThan(0.3);
    // Clicking "+ nested" opens the inline nested textarea directly (1 click!)
    await nestBtn.click();
    const drawer = row.getByRole("group", { name: `Nested under ${gActive}` });
    await expect(drawer.getByRole("textbox")).toBeVisible();
    await drawer.getByRole("textbox").fill(books.join("\n"));
    await drawer.getByRole("button", { name: "Add 3 nested" }).click();
    await expect.poll(async () => (await studio(request)).items.filter((i) => i.goal_ref === gActiveId).length, { timeout: 20_000 }).toBe(3);
    await expect(drawer.locator("[data-nested-item]")).toHaveCount(3);
    await expect(row.getByRole("button", { name: `Nested work of ${gActive}: 0 of 3 done` })).toHaveAttribute("aria-expanded", "true");

    // Reload: nested items MUST stay visibly expanded on the table by default!
    await page.reload();
    await page.getByLabel("Block", { exact: true }).selectOption("studio");
    const rowAfterReload = page.locator(`[data-matrix-stream="studio"] [data-matrix-row="${slug}"]`);
    const drawerAfterReload = rowAfterReload.getByRole("group", { name: `Nested under ${gActive}` });
    await expect(drawerAfterReload).toBeVisible();
    await expect(drawerAfterReload.locator("[data-nested-item]")).toHaveCount(3);
    await expect(drawerAfterReload).toContainText(books[0]);
    // Open Someday Backlog too for crisp screenshot showing flush-left Backlog + visible nested items + spacious CaptureBar
    await rowAfterReload.locator('[data-backlog="someday"]').getByRole("button", { name: "Backlog (3)" }).click();

    if (shots) {
      await page.evaluate(() => scrollTo(0, 0));
      await shoot(page, shots, "b180-desktop-light.png");
      await page.evaluate(() => { document.documentElement.dataset.theme = "dark"; });
      await shoot(page, shots, "b180-desktop-dark.png");
      await page.evaluate(() => { document.documentElement.dataset.theme = "light"; });
    }

    // Collapse & re-expand nested toggle
    const toggle = rowAfterReload.getByRole("button", { name: `Nested work of ${gActive}: 0 of 3 done` });
    await toggle.click();
    await expect(toggle).toHaveAttribute("aria-expanded", "false");
    await expect(drawerAfterReload).toHaveCount(0);
    await toggle.click();
    await expect(toggle).toHaveAttribute("aria-expanded", "true");
    await expect(drawerAfterReload).toBeVisible();

    // ---- Req 2: Clickable Quarter / Backlog badge popover (current + strictly 3 next quarters + Backlog) ----
    // Also check cell "+" choices follow the same concise window
    await rowAfterReload.getByRole("button", { name: `Add to Someday in Studio · ${prodName}` }).click();
    const cellChoices = rowAfterReload.getByRole("group", { name: `Quarter for the new Someday in Studio · ${prodName}` }).getByRole("button");
    await expect(cellChoices).toHaveText([qTag(quarter), qTag(q1), qTag(q2), qTag(q3), "Backlog"]);
    await rowAfterReload.getByRole("textbox", { name: `New Someday in Studio · ${prodName}` }).press("Escape");

    // Open Quarter badge popover on gActive -> strictly 4 quarters + Backlog (NEVER q4!)
    const goalBadge = rowAfterReload.locator(`[data-goal="${gActiveId}"] [data-quarter-trigger]`);
    await goalBadge.click();
    const menu = page.locator("[data-quarter-menu]");
    await expect(menu).toBeVisible();
    const menuItems = menu.getByRole("menuitemradio");
    await expect(menuItems).toHaveText([qTag(quarter), qTag(q1), qTag(q2), qTag(q3), "Backlog"]);
    await expect(menu.getByRole("menuitemradio", { name: qTag(q4) })).toHaveCount(0);

    if (shots) {
      await shoot(page, shots, "b180-desktop-quarter-popover.png");
    }

    // Move Quarter Goal -> free quarter (q1): preserves id, text, product, and all 3 nested goal_ref tasks!
    await menu.getByRole("menuitemradio", { name: qTag(q1), exact: true }).click();
    await expect.poll(async () => (await goalsOf(request, q1)).some((g) => g.id === gActiveId && g.product === slug)).toBe(true);
    await expect.poll(async () => (await goalsOf(request, quarter)).some((g) => g.id === gActiveId)).toBe(false);
    await expect(rowAfterReload.locator(`[data-quarter="${q1}"] [data-goal="${gActiveId}"]`)).toBeVisible();
    await expect(rowAfterReload.getByRole("group", { name: `Nested under ${gActive}` }).locator("[data-nested-item]")).toHaveCount(3);

    // Goal Inspector also shows strictly 4 quarters + Backlog
    await rowAfterReload.locator(`[data-goal="${gActiveId}"]`).getByRole("button", { name: gActive, exact: true }).click();
    const inspector = page.locator("aside[data-inspector]");
    await expect(inspector.getByRole("group", { name: "Quarter" }).getByRole("button")).toHaveText([qTag(quarter), qTag(q1), qTag(q2), qTag(q3), "Backlog"]);
    await inspector.getByRole("button", { name: "Close" }).click();

    // Move Quarter Goal -> occupied quarter (q2): WIP=1 respected -> queues in the single Backlog tray with calm notice
    await rowAfterReload.locator(`[data-goal="${gActiveId}"] [data-quarter-trigger]`).click();
    await page.locator("[data-quarter-menu]").getByRole("menuitemradio", { name: qTag(q2), exact: true }).click();
    await expect(page.getByRole("status").filter({ hasText: "queued in Backlog" })).toContainText(qTag(q2));
    const q2Slot = rowAfterReload.locator(`[data-quarter="${q2}"]`);
    await expect(q2Slot.locator("[data-goal]")).toHaveCount(1);
    await expect(q2Slot.locator("[data-goal]")).toContainText(gOccupied);
    // B-181: ONE single consolidated Backlog tray per Someday cell (1 queued q2 goal + 3 loose Someday tasks = Backlog (4))
    await expect(rowAfterReload.locator('[data-col="someday"] [data-tray="Backlog"]')).toHaveCount(1);
    const backlogTray = rowAfterReload.locator('[data-backlog="someday"]');
    const backlogTrayBtn = backlogTray.getByRole("button", { name: "Backlog (4)" });
    const q2BadgeBox = (await q2Slot.locator("[data-goal] [data-quarter-trigger]").boundingBox())!;
    const backlogTrayBox = (await backlogTrayBtn.boundingBox())!;
    expect(Math.abs(backlogTrayBox.x - q2BadgeBox.x), "Backlog tray flush with quarter tag").toBeLessThanOrEqual(4);
    if ((await backlogTrayBtn.getAttribute("aria-expanded")) === "false") await backlogTrayBtn.click();
    await expect(backlogTray.locator(`[data-later-goal="${gActiveId}"]`)).toBeVisible();
    // Never renders legacy Later / Backlog or Pipeline ( copy
    await expect(page.getByText(/Later\s*\/\s*Backlog|Pipeline\s*\(/i)).toHaveCount(0);

    if (b181Shots) {
      await page.evaluate(() => scrollTo(0, 0));
      await shoot(page, b181Shots, "b181-desktop-light.png");
      await page.evaluate(() => { document.documentElement.dataset.theme = "dark"; });
      await shoot(page, b181Shots, "b181-desktop-dark.png");
      await page.evaluate(() => { document.documentElement.dataset.theme = "light"; });
    }

    // Switch queued Backlog goal back to q1 (free) via its clickable badge!
    await backlogTray.locator(`[data-later-goal="${gActiveId}"] [data-quarter-trigger]`).click();
    await page.locator("[data-quarter-menu]").getByRole("menuitemradio", { name: qTag(q1), exact: true }).click();
    await expect(rowAfterReload.locator(`[data-quarter="${q1}"] [data-goal="${gActiveId}"]`)).toBeVisible();

    // Demote Quarter Goal -> Backlog: moves out of q1 into loose BACKLOG keeping product & nested link intact!
    await rowAfterReload.locator(`[data-goal="${gActiveId}"] [data-quarter-trigger]`).click();
    await page.locator("[data-quarter-menu]").getByRole("menuitemradio", { name: "Backlog", exact: true }).click();
    await expect.poll(async () => (await goalsOf(request, q1)).some((g) => g.id === gActiveId)).toBe(false);
    await expect.poll(async () => (await itemOf(request, gActive))?.lane ?? null).toBe("backlog");
    const demotedRow = await showTask(rowAfterReload, gActive);
    await expect(demotedRow).toContainText(/backlog/i);
    // Nested 3 books still linked to gActiveId (zero data loss!)
    expect((await studio(request)).items.filter((i) => i.goal_ref === gActiveId)).toHaveLength(3);

    // Promote BACKLOG item back to free quarter (q1): re-attaches its 3 nested items and removes loose task (no duplicate)
    await demotedRow.locator("[data-quarter-trigger]").click();
    await page.locator("[data-quarter-menu]").getByRole("menuitemradio", { name: qTag(q1), exact: true }).click();
    await expect.poll(async () => (await goalsOf(request, q1)).some((g) => g.id === gActiveId && g.text === gActive)).toBe(true);
    await expect.poll(async () => (await itemOf(request, gActive)) ?? null).toBeNull();
    await expect(rowAfterReload.getByRole("group", { name: `Nested under ${gActive}` }).locator("[data-nested-item]")).toHaveCount(3);

    // Promote another loose BACKLOG item to occupied quarter (q1): queues in unified Backlog tray with calm notice, zero duplicate in loose Someday
    const looseRow = await showTask(rowAfterReload, lActive);
    await looseRow.locator("[data-quarter-trigger]").click();
    await page.locator("[data-quarter-menu]").getByRole("menuitemradio", { name: qTag(q1), exact: true }).click();
    await expect(page.getByRole("status").filter({ hasText: "queued in Backlog" })).toContainText(qTag(q1));
    await expect(rowAfterReload.locator('[data-col="someday"] [data-tray="Backlog"]')).toHaveCount(1);
    await expect(backlogTray.getByRole("button", { name: "Backlog (3)" })).toBeVisible();
    await expect(backlogTray.locator("[data-later-goal]").filter({ hasText: lActive })).toBeVisible();

    if (shots) {
      await page.setViewportSize({ width: 390, height: 844 });
      await page.evaluate(() => scrollTo(0, 0));
      await shoot(page, shots, "b180-mobile.png", { fullPage: true });
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      await page.setViewportSize({ width: 1440, height: 900 });
    }
  } finally {
    const st = await studio(request);
    for (const i of st.items.filter((x) => x.text.endsWith(t))) await request.delete(`${V}/items/${i.line}`, { headers: headers() });
    for (const q of [quarter, q1, q2]) {
      const lines = st.quarter_goals.find((x) => x.quarter === q)?.goals ?? [];
      if (lines.some((g) => g.text.endsWith(t))) {
        await request.put(`${V}/plan/goals`, { headers: headers(), data: { stream: "studio", quarter: q, goals: lines.filter((g) => !g.text.endsWith(t)) } });
      }
    }
    for (const p of st.products.filter((x) => x.name === prodName)) await request.delete(`${V}/products/${p.id}`, { headers: headers() });
  }
});

test("B-180 reqs 4 & 6: full Product CRUD on /plan (Matrix & Cards) and two-way Blocker <-> Task conversion", async ({ page, request }) => {
  test.setTimeout(180_000);
  const t = Math.random().toString(36).slice(2, 6);
  const prodA = `ALPHA${t}`.toUpperCase();
  const prodB = `BETA${t}`.toUpperCase();
  const prodRenamed = `GAMMA${t}`.toUpperCase();
  const taggedTask = `Tagged work ${t}`;
  const blockerTitle = `Legal signoff ${t}`;
  const blockerBody = `Waiting on NDA review ${t}`;
  const depTask = `Launch partner ${t}`;
  const shots = process.env.B180_SHOTS?.trim();
  const b181Shots = process.env.B181_SHOTS?.trim();
  if (shots) await mkdir(shots, { recursive: true });
  if (b181Shots) await mkdir(b181Shots, { recursive: true });

  try {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/plan");
    await page.getByLabel("Block", { exact: true }).selectOption("studio");
    const stBody = page.locator('[data-matrix-stream="studio"]');

    // ---- Req 4: Full Product CRUD on Matrix (Create, Reorder ↑/↓, Inline Rename, Delete with inline confirm) ----
    for (const name of [prodA, prodB]) {
      await stBody.getByRole("button", { name: "Add a product to Studio" }).click();
      await stBody.getByLabel("New product for Studio").fill(name);
      await stBody.getByLabel("New product for Studio").press("Enter");
      await expect.poll(async () => (await studio(request)).products.some((p) => p.name === name)).toBe(true);
    }
    const slugB = (await studio(request)).products.find((p) => p.name === prodB)!.slug;

    // Add a task under prodB so delete warning shows usage count and preserves the task
    expect((await request.post(`${V}/items`, { headers: headers(), data: { text: taggedTask, lane: "next", stream: "studio", products: [slugB] } })).ok()).toBe(true);
    await page.reload();
    await page.getByLabel("Block", { exact: true }).selectOption("studio");

    // Reorder: move prodB up above prodA
    const rowB = stBody.locator(`[data-matrix-row="${slugB}"]`);
    await rowB.getByRole("button", { name: `Move product up: ${prodB}` }).click();
    await expect.poll(async () => {
      const names = (await studio(request)).products.map((p) => p.name);
      return names.indexOf(prodB) < names.indexOf(prodA);
    }).toBe(true);

    // Inline Rename: prodB -> prodRenamed
    await rowB.getByRole("button", { name: `Rename product: ${prodB}` }).click();
    await stBody.getByRole("textbox", { name: `New name for ${prodB}` }).fill(prodRenamed);
    await stBody.getByRole("textbox", { name: `New name for ${prodB}` }).press("Enter");
    await expect.poll(async () => (await studio(request)).products.some((p) => p.name === prodRenamed)).toBe(true);
    const slugGamma = (await studio(request)).products.find((p) => p.name === prodRenamed)!.slug;
    const rowGamma = stBody.locator(`[data-matrix-row="${slugGamma}"]`);
    await expect(rowGamma).toBeVisible();

    // Delete with quiet inline confirm (zero prompt/alert): Keep first, then Delete product -> task preserved unassigned!
    await rowGamma.getByRole("button", { name: `Delete product: ${prodRenamed}` }).click();
    const confirm = rowGamma.getByRole("alertdialog", { name: `Delete ${prodRenamed}?` });
    await expect(confirm).toContainText("1 task and 0 goals lose the tag");
    await confirm.getByRole("button", { name: "Keep" }).click();
    await expect(confirm).toHaveCount(0);
    await rowGamma.getByRole("button", { name: `Delete product: ${prodRenamed}` }).click();
    await rowGamma.getByRole("alertdialog", { name: `Delete ${prodRenamed}?` }).getByRole("button", { name: "Delete product" }).click();
    await expect.poll(async () => (await studio(request)).products.some((p) => p.name === prodRenamed)).toBe(false);
    // Task is preserved (unassigned)
    expect((await itemOf(request, taggedTask))?.products).toEqual([]);

    // Cards view parity: ProductsEditor has reorder ↑/↓ buttons
    await page.getByRole("group", { name: "Plan lens" }).getByRole("button", { name: "Cards", exact: true }).click();
    const cardsBlock = page.locator('section[data-block="studio"]');
    await cardsBlock.getByRole("button", { name: "Products of Studio" }).click();
    await cardsBlock.getByRole("textbox", { name: "New product for Studio" }).fill(prodB);
    await cardsBlock.getByRole("button", { name: "Add", exact: true }).last().click();
    await expect.poll(async () => (await studio(request)).products.some((p) => p.name === prodB)).toBe(true);
    await cardsBlock.getByRole("button", { name: `Move product up: ${prodB}` }).click();
    await expect.poll(async () => {
      const names = (await studio(request)).products.map((p) => p.name);
      return names.indexOf(prodB) < names.indexOf(prodA);
    }).toBe(true);
    await page.getByRole("group", { name: "Plan lens" }).getByRole("button", { name: "Matrix", exact: true }).click();

    // ---- Req 6: Two-way Blocker <-> Task conversion ----
    // Create blocker via CaptureBar's Type <select> + Enter (title on line 1, body on line 2)
    await page.getByLabel("Kind", { exact: true }).selectOption("blocker");
    await page.locator("#plan-capture").fill(`${blockerTitle}\n${blockerBody}`);
    await page.locator("#plan-capture").press("Enter");
    await expect.poll(async () => (await studioNotes(request)).some((n) => n.title === blockerTitle && n.kind === "blocker")).toBe(true);
    const createdBlocker = (await studioNotes(request)).find((n) => n.title === blockerTitle)!;
    expect(createdBlocker.body).toBe(blockerBody);

    // Create a dependent task blocked by this blocker so we verify dangling blocked_by cleanup
    expect((await request.post(`${V}/pipeline/studio/items`, { headers: headers(), data: { texts: [depTask], lane: "now" } })).ok()).toBe(true);
    const depItem = (await itemOf(request, depTask))!;
    expect((await request.put(`${V}/pipeline/blocked-by`, {
      headers: headers(), data: { stream: "studio", line: depItem.line, hash: depItem.hash, ids: [createdBlocker.id] },
    })).ok()).toBe(true);

    await page.reload();
    await page.getByLabel("Block", { exact: true }).selectOption("studio");

    // Open blocker in NoteCard inspector & screenshot conversion UI
    const blockerRow = stBody.locator(`[data-note="${createdBlocker.id}"]`);
    await expect(blockerRow).toBeVisible();
    await blockerRow.getByRole("button", { name: blockerTitle, exact: true }).click();
    const noteCard = page.locator("aside[data-inspector]");
    await expect(noteCard.getByRole("button", { name: "Convert to task" })).toBeVisible();
    if (shots) {
      await page.evaluate(() => scrollTo(0, 0));
      await shoot(page, shots, "b180-desktop-inspector-convert.png");
    }

    // Blocker -> Task from Matrix row action ("→ Task") -> default Next, removes blocker, cleans blocked_by ref!
    await noteCard.getByRole("button", { name: "Close" }).click();
    await blockerRow.hover();
    await blockerRow.getByRole("button", { name: `Convert blocker to task: ${blockerTitle}` }).click();
    await expect.poll(async () => (await studioNotes(request)).some((n) => n.title === blockerTitle)).toBe(false);
    await expect.poll(async () => (await itemOf(request, blockerTitle))?.lane ?? null).toBe("next");
    expect((await itemOf(request, blockerTitle))!.description).toBe(blockerBody);
    expect((await itemOf(request, depTask))!.blocked_by).toEqual([]);

    // Task -> Blocker from ItemCard inspector ("⚠ Convert to blocker" right next to "Make it a habit")
    const taskRow = await showTask(stBody.locator('[data-col="next"]'), blockerTitle);
    await taskRow.getByRole("button", { name: blockerTitle, exact: true }).click();
    const itemCard = page.locator("aside[data-inspector]");
    await expect(itemCard.getByRole("button", { name: "↻ Make it a habit" })).toBeVisible();
    if (shots) {
      await itemCard.getByRole("button", { name: "⚠ Convert to blocker" }).scrollIntoViewIfNeeded();
      await shoot(page, shots, "b180-desktop-itemcard-convert.png");
    }
    await itemCard.getByRole("button", { name: "⚠ Convert to blocker" }).click();
    await expect.poll(async () => (await itemOf(request, blockerTitle)) ?? null).toBeNull();
    await expect.poll(async () => (await studioNotes(request)).find((n) => n.title === blockerTitle)?.open ?? null).toBe(true);
    expect((await studioNotes(request)).find((n) => n.title === blockerTitle)!.body).toBe(blockerBody);
    // Inspector smoothly switched to the new blocker NoteCard!
    await expect(page.locator("aside[data-inspector]").getByRole("button", { name: "Convert to task" })).toBeVisible();

    // Blocker -> Task from NoteCard inspector choosing "Now" lane!
    await page.locator("aside[data-inspector]").getByRole("group", { name: "Target lane" }).getByRole("button", { name: "Now", exact: true }).click();
    await page.locator("aside[data-inspector]").getByRole("button", { name: "Convert to task" }).click();
    await expect.poll(async () => (await itemOf(request, blockerTitle))?.lane ?? null).toBe("now");
    await expect.poll(async () => (await studioNotes(request)).some((n) => n.title === blockerTitle)).toBe(false);

    // Task -> Blocker from Matrix task row action ("⚠")
    await page.locator("aside[data-inspector]").getByRole("button", { name: "Close" }).click();
    const nowRow = await showTask(stBody.locator('[data-col="now"]'), blockerTitle);
    await nowRow.hover();
    await nowRow.getByRole("button", { name: `Convert to blocker: ${blockerTitle}` }).click();
    await expect.poll(async () => (await itemOf(request, blockerTitle)) ?? null).toBeNull();
    await expect.poll(async () => (await studioNotes(request)).some((n) => n.title === blockerTitle && n.open === true)).toBe(true);

    // Cards view parity: Blocker -> Task from Cards blocker row, then Task -> Blocker from Cards task row
    await page.getByRole("group", { name: "Plan lens" }).getByRole("button", { name: "Cards", exact: true }).click();
    const cards = page.locator('section[data-block="studio"]');
    await cards.getByRole("button", { name: `Convert blocker to task: ${blockerTitle}` }).click();
    await expect.poll(async () => (await itemOf(request, blockerTitle))?.lane ?? null).toBe("next");
    const cardTask = cards.locator("[data-task]").filter({ hasText: blockerTitle });
    await cardTask.getByRole("button", { name: blockerTitle, exact: true }).click();
    await cardTask.getByRole("button", { name: `Convert to blocker: ${blockerTitle}` }).click();
    await expect.poll(async () => (await studioNotes(request)).some((n) => n.title === blockerTitle && n.open === true)).toBe(true);
    await page.getByRole("group", { name: "Plan lens" }).getByRole("button", { name: "Matrix", exact: true }).click();
  } finally {
    const st = await studio(request);
    for (const i of st.items.filter((x) => x.text.endsWith(t))) await request.delete(`${V}/items/${i.line}`, { headers: headers() });
    for (const n of (await studioNotes(request)).filter((x) => x.title.endsWith(t))) {
      await request.post(`${V}/notebook/remove`, { headers: headers(), data: { stream: "studio", line: n.line, hash: n.hash } });
    }
    for (const p of st.products.filter((x) => [prodA, prodB, prodRenamed].includes(x.name))) {
      await request.delete(`${V}/products/${p.id}`, { headers: headers() });
    }
  }
});
