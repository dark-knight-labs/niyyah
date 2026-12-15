/**
 * B-167 (v1.46.0) in a browser against the real seeded API (run.sh): the Advisor on its own tab (/advisor, off /plan), mission & vision
 * merged into the Super Objectives banner with a Super Objective per identity, and the lean ONE Thing Matrix (empty quarters hidden,
 * one quiet + per cell, single-line rows with inline #tags in any script). Screenshots go to $B167_SHOTS only when it is set.
 */
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { expect, test, type APIRequestContext, type Page, type Route } from "@playwright/test";
import { showTask } from "./plan-trays";

const API = (process.env.E2E_API_URL ?? "http://localhost:8017") + "/api/v1";
const V = `${API}/vault`;
const EMAIL = process.env.E2E_EMAIL ?? "e2e@niyyah.app";
const PASSWORD = process.env.E2E_PASSWORD ?? "e2e-pass-123";
const tag = () => Math.random().toString(36).slice(2, 6);
let tokens: { access_token: string; refresh_token: string } | null = null;
const errors: string[] = [];
const headers = () => ({ Authorization: `Bearer ${tokens!.access_token}` });
const nextQ = (q: string) => (q.endsWith("4") ? `${Number(q.slice(0, 4)) + 1}-Q1` : `${q.slice(0, 6)}${Number(q.slice(-1)) + 1}`);
const qTag = (q: string) => `${q.slice(2, 4)}'${q.slice(5)}`;
const json = (route: Route, body: unknown) => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(body) });

async function shot(page: Page, name: string, clipBottom?: number) {
  const dir = process.env.B167_SHOTS?.trim();
  if (!dir) return;
  await mkdir(dir, { recursive: true });
  await page.mouse.move(2, 2);
  await page.evaluate(() => scrollTo(0, 0));
  const width = page.viewportSize()!.width;
  await page.screenshot({ path: join(dir, name), fullPage: true, ...(clipBottom ? { clip: { x: 0, y: 0, width, height: clipBottom } } : {}) });
}

test.beforeEach(async ({ context, page, request }) => {
  errors.length = 0;
  page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
  page.on("pageerror", (e) => errors.push(e.message));
  if (!tokens) {
    const login = await request.post(`${API}/auth/login`, { data: { email: EMAIL, password: PASSWORD } });
    expect(login.ok()).toBe(true);
    tokens = await login.json();
  }
  await context.addInitScript((t) => {
    localStorage.setItem("access_token", t.access_token);
    localStorage.setItem("refresh_token", t.refresh_token);
    localStorage.setItem("niy-plan-matrix-density-v1", "full");
  }, tokens!);
});
test.afterEach(() => expect(errors, "browser console errors").toEqual([]));

type Item = { line: number; text: string; lane: string; products: string[]; label_month: string | null };
type Stream = { stream: string; items: Item[]; quarter_goals: { quarter: string; goals: { id: string; text: string; done: boolean; product?: string | null }[] }[] };
async function studio(request: APIRequestContext): Promise<Stream> {
  const r = await request.get(`${V}/pipelines`, { headers: headers() });
  expect(r.ok()).toBe(true);
  return (await r.json()).streams.find((s: Stream) => s.stream === "studio");
}

test("Advisor is its own tab: off /plan, in the nav, g i opens it, approve and the back link work", async ({ page }) => {
  await page.route("**/api/v1/plugins", (route) => json(route, [{ name: "advisor", api_version: 1 }]));
  await page.route("**/api/v1/advisor/**", (route) => json(route, [{
    id: 1, kind: "note_add", payload: { text: "Record episode 4" }, text: "Record episode 4", summary: "Record episode 4",
    reason: "The GPT chat for it is half done", status: "pending", created_at: "2026-12-10T08:00:00", decided_at: null,
  }]));
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/plan");
  await expect(page.getByTestId("one-thing-banner")).toBeVisible();
  await page.waitForTimeout(400);
  await expect(page.getByRole("region", { name: "Advisor" })).toHaveCount(0);              // gone from Plan
  const nav = page.getByRole("navigation", { name: "Main" }).first();
  await expect(nav.getByRole("link", { name: "Advisor" })).toHaveAttribute("href", "/advisor");
  await expect(nav.getByRole("link", { name: "Advisor" })).toHaveAttribute("aria-keyshortcuts", "g i");
  await expect(nav.getByRole("link", { name: "Stash" })).toHaveAttribute("aria-keyshortcuts", "g a");  // no collision

  await page.mouse.click(5, 300);
  await page.keyboard.press("g");
  await page.keyboard.press("i");
  await expect(page).toHaveURL(/\/advisor$/);
  await expect(nav.getByRole("link", { name: "Advisor" })).toHaveAttribute("aria-current", "page");
  const panel = page.getByRole("region", { name: "Advisor" });
  await expect(panel).toBeVisible();
  await expect(panel.getByText("1 waiting")).toBeVisible();
  await expect(panel.getByLabel("Ask the advisor")).toBeVisible();
  const box = (await panel.boundingBox())!;
  expect(box.width).toBeGreaterThan(700);                                                   // full width on its own page
  await shot(page, "b167-advisor-tab.png");
  await page.getByRole("link", { name: "← Back to Plan" }).click();
  await expect(page).toHaveURL(/\/plan$/);
});

test("Super Objectives banner: mission & vision edit in place, a Super Objective per identity, + Identity, all after a reload", async ({ page, request }) => {
  const t = tag();
  const name = `Host ${t}`, objective = `Calm podcast host ${t}`, eventually = `A trusted voice ${t}`, mission = `Serve with questions ${t}. Then more.`;
  try {
    await page.setViewportSize({ width: 1440, height: 1000 });
    await page.goto("/plan");
    const banner = page.getByTestId("one-thing-banner");
    await expect(banner).toContainText("Someday · Super Objective");
    await expect(page.getByRole("region", { name: "Compass" })).toHaveCount(0);           // no separate strip any more
    await expect(banner).toContainText(/Quarter · Q\d'\d\d/);
    await expect(banner).toContainText("Small domino");

    // mission & vision, edited right inside the banner
    const mv = banner.getByRole("group", { name: "Mission & vision" });
    await mv.getByRole("button", { name: "Edit mission & vision" }).click();
    await mv.getByRole("textbox", { name: "Mission" }).fill(mission);
    await mv.getByRole("textbox", { name: "Vision" }).fill(`A calm life ${t}`);
    await mv.getByRole("textbox", { name: "Horizon" }).fill("2046");
    await mv.getByRole("button", { name: "Save" }).click();
    await expect(mv).toContainText(`Serve with questions ${t}.`);

    // + Identity with its Super Objective, then eventually and the block edited in place
    const ids = banner.getByRole("region", { name: "Identities" });
    await ids.getByRole("button", { name: "+ Identity" }).click();
    await ids.getByLabel("Identity name").fill(name);
    await ids.getByLabel("Super Objective for the new identity").fill(objective);
    await ids.getByRole("button", { name: "Add" }).click();
    const added = ids.locator("[data-identity]").filter({ hasText: name });
    await expect(added.locator("[data-identity-objective]")).toHaveText(objective);
    // B-182: in edit mode the name sits in a textbox (no text match), so pin the row by its persona id.
    const row = ids.locator(`[data-identity="${await added.getAttribute("data-identity")}"]`);
    await row.getByRole("button", { name: `Edit Super Objective of ${name}` }).click();
    await row.getByLabel(`Eventually for ${name}`).fill(eventually);
    await row.getByLabel(`Block for ${name}`).selectOption("studio");
    await row.getByRole("button", { name: "Save" }).click();
    await expect(row).toContainText(`Eventually · ${eventually}`);
    await expect(row).toContainText("Studio");

    await page.reload();
    const row2 = page.getByTestId("one-thing-banner").locator("[data-identity]").filter({ hasText: name });
    await expect(row2.locator("[data-identity-objective]")).toHaveText(objective);
    await expect(row2).toContainText(`Eventually · ${eventually}`);
    await expect(row2).toContainText("Studio");
    await expect(page.getByTestId("one-thing-banner").getByRole("group", { name: "Mission & vision" })).toContainText(`Serve with questions ${t}.`);
    const saved = (await (await request.get(`${API}/personas`, { headers: headers() })).json()).find((p: { name: string }) => p.name === name);
    expect([saved.one_thing, saved.eventually, saved.stream]).toEqual([objective, eventually, "studio"]);
    const compass = await (await request.get(`${API}/compass`, { headers: headers() })).json();
    expect([compass.mission, compass.vision_horizon]).toEqual([mission, "2046"]);
  } finally {
    const all = await (await request.get(`${API}/personas`, { headers: headers() })).json();
    for (const p of all.filter((x: { name: string }) => x.name === name)) await request.delete(`${API}/personas/${p.id}`, { headers: headers() });
  }
});

test("lean ONE Thing Matrix: empty quarters hidden, one quiet + per cell, single-line rows with inline #tags (Bengali too)", async ({ page, request }) => {
  const t = tag();
  const quarter = (await (await request.get(`${V}/quarter`, { headers: headers() })).json()).quarter as string;
  const q2 = nextQ(nextQ(quarter));
  const today = new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Dhaka" });
  const MON = ["JAN", "FEB", "MAR", "APR", "MAY", "JUN", "JUL", "AUG", "SEP", "OCT", "NOV", "DEC"][Number(today.slice(5, 7)) - 1];
  const goalText = `Recommended Books ${t} #alamin-thinks #podcast`;
  const nextText = `Questions Preparations ${t}`;
  const nowText = `Finish the GPT Chat ${t}`;
  try {
    await page.setViewportSize({ width: 1440, height: 1000 });
    await page.goto("/plan");
    const matrix = page.getByRole("table", { name: "ONE Thing Matrix" });
    await expect(matrix).toBeVisible();
    // lean chrome: no "01 / ONE Thing Matrix" strip, no This week grid or toggle (the week lives on /calendar), the Matrix starts within the first screen
    await expect(page.getByText("01 / ONE Thing Matrix")).toHaveCount(0);
    await expect(page.getByTestId("plan-week-matrix")).toHaveCount(0);
    await expect(page.getByRole("button", { name: /^This week · W\d+/ })).toHaveCount(0);
    expect((await matrix.boundingBox())!.y).toBeLessThan(1000);
    // no permanent inputs or "+ goal" spam
    await expect(matrix.locator("input:not([type=checkbox])")).toHaveCount(0);
    await expect(matrix.getByRole("button", { name: /^Add a .* goal in/ })).toHaveCount(0);

    const s = matrix.locator('[data-matrix-stream="studio"] [data-matrix-row="stream"]');
    await expect(s.locator(`[data-quarter="${q2}"]`)).toHaveCount(0);                     // an empty quarter is hidden

    // Someday: the + opens a quarter picker and one line; a goal on q2 reveals q2
    await s.getByRole("button", { name: "Add to Someday in Studio" }).click();
    await s.getByRole("group", { name: "Quarter for the new Someday in Studio" }).getByRole("button", { name: qTag(q2), exact: true }).click();
    await s.getByRole("textbox", { name: "New Someday in Studio" }).fill(goalText);
    await s.getByRole("textbox", { name: "New Someday in Studio" }).press("Enter");
    const q2Row = s.locator(`[data-quarter="${q2}"]`);
    await expect(q2Row).toContainText(`Recommended Books ${t}`);
    await expect(q2Row).toContainText(qTag(q2));
    await expect(q2Row.locator('[data-tag="alamin-thinks"]')).toHaveText("#alamin-thinks");
    await expect(q2Row.locator('[data-tag="podcast"]')).toBeVisible();
    await s.getByRole("textbox", { name: "New Someday in Studio" }).press("Escape");
    await expect(s.locator("[data-cell-add]")).toHaveCount(0);

    // Next: "MON - text #বাংলা" lands on one line with the month inline and the Bengali tag as a pill
    const next = s.locator('[data-col="next"]');
    await next.getByRole("button", { name: "Add to Next in Studio" }).click();
    await next.getByLabel("New Next in Studio").fill(`${MON} - ${nextText} #প্রশ্নবিদ্যা`);
    await next.getByLabel("New Next in Studio").press("Enter");
    // B-178: WIP=1, so behind an active Next item the new one waits in the collapsed Pipeline
    await showTask(next, nextText);
    const nextRow = next.locator("[data-task]").filter({ hasText: nextText });
    await expect(nextRow).toContainText(MON);
    await expect(nextRow.locator('[data-tag="প্রশ্নবিদ্যা"]')).toHaveText("#প্রশ্নবিদ্যা");
    expect((await nextRow.boundingBox())!.height).toBeLessThan(36);                        // a single line
    await next.getByLabel("New Next in Studio").press("Escape");

    // Now: the + opens "work on this"
    const now = s.locator('[data-col="now"]');
    await now.getByRole("button", { name: "Add to Now in Studio" }).click();
    await now.getByLabel("New Now in Studio").fill(nowText);
    await now.getByLabel("New Now in Studio").press("Enter");
    await showTask(now, nowText);
    await expect(now.locator("[data-task]").filter({ hasText: nowText })).toBeVisible();
    await now.getByLabel("New Now in Studio").press("Escape");

    // persisted, and after a reload only quarters with goals show
    await expect.poll(async () => (await studio(request)).quarter_goals.find((q) => q.quarter === q2)?.goals.some((g) => g.text === goalText) ?? false).toBe(true);
    await expect.poll(async () => (await studio(request)).items.find((i) => i.text.startsWith(nextText))?.label_month?.slice(5) ?? null).toBe(today.slice(5, 7));
    await page.reload();
    const s2 = page.locator('[data-matrix-stream="studio"] [data-matrix-row="stream"]');
    await expect(s2.locator(`[data-quarter="${q2}"]`)).toContainText(`Recommended Books ${t}`);
    expect(await s2.locator("[data-quarter]").count()).toBe(await s2.locator("[data-quarter]:has([data-goal])").count());
    await showTask(s2.locator('[data-col="now"]'), nowText);
    await expect(s2.locator('[data-col="now"] [data-task]').filter({ hasText: nowText })).toBeVisible();

    // Show empty quarters lists the concise 4-quarter stack (current + 3 next); Active quarters only is the default again after a toggle back
    await page.getByRole("group", { name: "Matrix options" }).getByRole("button", { name: "Show empty quarters" }).click();
    await expect(s2.locator("[data-quarter]")).toHaveCount(4);
    await page.getByRole("group", { name: "Matrix options" }).getByRole("button", { name: "Active quarters only" }).click();

    // no This week grid under Cards either
    const lensPicker = page.getByRole("group", { name: "Plan lens" });
    await lensPicker.getByRole("button", { name: "Cards", exact: true }).click();
    await expect(page.getByTestId("plan-streams")).toBeVisible();
    await expect(page.getByTestId("plan-week-matrix")).toHaveCount(0);
    await expect(page.getByRole("button", { name: /^This week · W\d+/ })).toHaveCount(0);
    await lensPicker.getByRole("button", { name: "Matrix", exact: true }).click();
    await expect(matrix).toBeVisible();

    const bottom = await page.locator("#plan-work").evaluate((el) => el.getBoundingClientRect().bottom + scrollY + 16);
    await shot(page, "b167-plan-lean-matrix.png", Math.min(bottom, 2400));
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await page.setViewportSize({ width: 390, height: 844 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  } finally {
    const st = await studio(request);
    for (const i of st.items.filter((x) => x.text.startsWith(nextText) || x.text === nowText)) await request.delete(`${V}/items/${i.line}`, { headers: headers() });
    const lines = st.quarter_goals.find((q) => q.quarter === q2)?.goals ?? [];
    if (lines.some((g) => g.text === goalText)) await request.put(`${V}/plan/goals`, { headers: headers(), data: { stream: "studio", quarter: q2, goals: lines.filter((g) => g.text !== goalText) } });
  }
});
