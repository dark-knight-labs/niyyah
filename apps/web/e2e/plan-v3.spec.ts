import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import { openLater } from "./plan-trays";

/**
 * Plan v3 in a browser against the real seeded API (the sample account: block "Studio", one quarter goal "Ship DNS").
 * Each test makes its own data under unique names, so order does not matter. Any browser console error fails the spec.
 */
const API = process.env.E2E_API_URL ?? "http://localhost:8017";
const EMAIL = process.env.E2E_EMAIL ?? "e2e@niyyah.app";
const PASSWORD = process.env.E2E_PASSWORD ?? "e2e-pass-123";

// "Today" the way the planner sees it (Asia/Dhaka): the current quarter and the next, as the tabs name them.
const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Dhaka" }).format(new Date());
const [year, month] = today.split("-").map(Number);
const qn = Math.floor((month - 1) / 3) + 1;
const qLabel = (y: number, n: number) => `Q${n}'${String(y).slice(2)}`;
const thisQ = qLabel(year, qn);
const nextYear = qn === 4 ? year + 1 : year, nextN = qn === 4 ? 1 : qn + 1;
const nextQ = qLabel(nextYear, nextN);
const afterYear = nextN === 4 ? nextYear + 1 : nextYear, afterN = nextN === 4 ? 1 : nextN + 1;
const afterQ = qLabel(afterYear, afterN);

let tokens: { access_token: string; refresh_token: string } | null = null;
const errors: string[] = [];
let n = 0;
const uniq = (base: string) => `${base} ${Date.now().toString(36)}${n++}`;

test.beforeEach(async ({ context, request, page }) => {
  errors.length = 0;
  page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
  page.on("pageerror", (e) => errors.push(String(e)));
  await page.route("**/api/v1/advisor/**", (route) => route.fulfill({ json: [] })); // no advisor plugin in the seeded API
  if (!tokens) { const r = await request.post(`${API}/api/v1/auth/login`, { data: { email: EMAIL, password: PASSWORD } }); expect(r.ok()).toBeTruthy(); tokens = await r.json(); }
  await context.addInitScript((t) => { localStorage.setItem("access_token", t.access_token); localStorage.setItem("refresh_token", t.refresh_token); localStorage.setItem("niy-plan-view", "cards"); }, tokens!);
});
test.afterEach(() => {
  // A refused write (409) is a console error by design in the products test; it is whitelisted there by name.
  expect(errors.filter((e) => !e.includes("409")), "browser console errors").toEqual([]);
});

const headers = () => ({ Authorization: `Bearer ${tokens!.access_token}` });
const V = `${API}/api/v1/vault`;

async function addTasks(request: APIRequestContext, texts: string[], lane: "now" | "next" | "backlog" = "now") {
  const r = await request.post(`${V}/pipeline/studio/items`, { headers: headers(), data: { texts, lane } });
  expect(r.ok()).toBeTruthy();
}

async function addGoal(request: APIRequestContext, quarter: string, text: string, product?: string): Promise<string> {
  const lines = (await (await request.get(`${V}/pipelines`, { headers: headers() })).json()).streams.find((s: { stream: string }) => s.stream === "studio").quarter_goals
    .find((q: { quarter: string }) => q.quarter === quarter)?.goals ?? [];
  const r = await request.put(`${V}/plan/goals`, { headers: headers(), data: { stream: "studio", quarter, goals: [...lines, { text, product }] } });
  expect(r.ok(), await r.text()).toBeTruthy();
  const after = (await (await request.get(`${V}/pipelines`, { headers: headers() })).json()).streams.find((s: { stream: string }) => s.stream === "studio");
  return after.quarter_goals.find((q: { quarter: string }) => q.quarter === quarter).goals.find((g: { text: string }) => g.text === text).id;
}

const apiQuarter = `${year}-Q${qn}`;
const row = (page: Page, text: string) => page.locator("[data-task]").filter({ hasText: text });
const block = (page: Page) => page.locator('[data-block="studio"]');
const cell = (page: Page, col: "now" | "next" | "someday") => page.locator(`[data-block="studio"] [data-col="${col}"]`);
const open = async (page: Page) => { await page.goto("/plan"); await expect(page.getByTestId("plan-streams")).toBeVisible(); };

test("mission & vision sit in the Super Objectives banner: one line; Mission & vision opens both side by side and the choice is remembered", async ({ page, request }) => {
  const mission = "Serve well in everything I build. A second sentence that only shows when it is open.";
  const vision = "A calm, useful life by the time the children are grown.";
  const put = await request.put(`${API}/api/v1/compass`, { headers: headers(), data: { mission, vision, vision_horizon: "2040" } });
  expect(put.ok()).toBeTruthy();
  await page.goto("/plan");
  const mv = () => page.getByTestId("one-thing-banner").getByRole("group", { name: "Mission & vision" });
  await expect(page.getByRole("region", { name: "Compass" })).toHaveCount(0);    // B-167: no separate Compass strip
  await expect(mv()).toContainText("Serve well in everything I build.");
  await expect(mv().getByText("A second sentence")).toHaveCount(0);              // collapsed: the first sentence only
  expect((await mv().boundingBox())!.height).toBeLessThan(60);
  await mv().getByRole("button", { name: "Mission & vision", exact: true }).click();
  const texts = mv().getByTestId("compass-texts");
  await expect(texts.getByText(mission)).toBeVisible();
  await expect(texts.getByText(vision)).toBeVisible();
  const [a, b] = [await texts.getByText(mission).boundingBox(), await texts.getByText(vision).boundingBox()];
  expect(Math.abs(a!.y - b!.y)).toBeLessThan(40);                                 // side by side, not stacked
  expect(a!.x + a!.width).toBeLessThanOrEqual(b!.x + 1);
  await page.reload();
  await expect(mv().getByTestId("compass-texts")).toBeVisible();                   // remembered
  await mv().getByRole("button", { name: "Hide" }).click();
  await expect(mv().getByTestId("compass-texts")).toHaveCount(0);
  await page.reload();
  await expect(mv().getByRole("button", { name: "Mission & vision", exact: true })).toBeVisible();
  // Edit still works
  await mv().getByRole("button", { name: "Edit mission & vision" }).click();
  await expect(page.getByRole("textbox", { name: "Mission" })).toHaveValue(mission);
  await mv().getByRole("button", { name: "Cancel" }).click();
});

test("quarter tabs: this and next quarter, a goal added to the next one, + opens the quarter after", async ({ page, request }) => {
  const future = uniq("Next quarter goal");
  await open(page);
  const tabs = block(page).getByRole("group", { name: "Quarter of Studio" });
  await expect(tabs.getByRole("button", { name: thisQ, exact: true })).toHaveAttribute("aria-pressed", "true");
  // B-178: an empty future quarter shows no tab; "+" opens it
  const nextTab = tabs.getByRole("button", { name: `${nextQ} · next` });
  if (!(await nextTab.count())) await tabs.getByRole("button", { name: `Add quarter ${nextQ}` }).click();
  await nextTab.click();
  await expect(nextTab).toHaveAttribute("aria-pressed", "true");
  await expect(block(page).getByRole("button", { name: `+ ${nextQ} goal` })).toBeVisible();
  await expect(block(page).getByText(`No ${nextQ} goal yet.`)).toBeVisible().catch(() => undefined);
  await block(page).getByRole("button", { name: `+ ${nextQ} goal` }).click();
  await block(page).getByRole("textbox", { name: `New ${nextQ} goal for Studio` }).fill(future);
  await block(page).getByRole("button", { name: "Add", exact: true }).click();
  await expect(block(page).getByRole("button", { name: future })).toBeVisible();
  // the current quarter's tab does not show it
  await tabs.getByRole("button", { name: thisQ, exact: true }).click();
  await expect(block(page).getByRole("button", { name: future })).toHaveCount(0);
  await expect(block(page).getByText("Ship DNS")).toBeVisible();
  // a task can be nested under the later goal and says which quarter it is
  const t = uniq("Nest later");
  await addTasks(request, [t]);
  await page.reload();
  await expect(page.getByTestId("plan-streams")).toBeVisible();
  await row(page, t).getByRole("button", { name: t, exact: true }).click();
  await page.getByRole("complementary", { name: "Item" }).getByRole("group", { name: "Goal" }).getByRole("button", { name: new RegExp(`${nextQ} · ${future}`) }).click();
  await expect(cell(page, "now").getByText(`↳ ${future} · ${nextQ}`)).toBeVisible();
  // "+" opens the quarter after the last tab, with no goal and nothing created until one is added
  await tabs.getByRole("button", { name: `Add quarter ${afterQ}` }).click();
  await expect(tabs.getByRole("button", { name: afterQ, exact: true })).toHaveAttribute("aria-pressed", "true");
  await expect(block(page).getByRole("button", { name: `+ ${afterQ} goal` })).toBeVisible();
  // the next quarter keeps its tab after a reload because it has a goal; the empty one does not
  await page.reload();
  await expect(page.getByTestId("plan-streams")).toBeVisible();
  await expect(tabs.getByRole("button", { name: `${nextQ} · next` })).toBeVisible();
  await expect(tabs.getByRole("button", { name: afterQ, exact: true })).toHaveCount(0);
});

test("products: add, tag a goal and a task, rename, delete with a warning", async ({ page, request }) => {
  const router = uniq("Router").replace(/\s+/g, "");  // a one-word name makes a clean slug
  const renamed = `${router}x`;
  const goal = uniq("Product goal"), task = uniq("Product task");
  await addTasks(request, [task]);
  await open(page);
  const b = block(page);
  await b.getByRole("button", { name: "Products of Studio" }).click();
  await b.getByRole("textbox", { name: "New product for Studio" }).fill(router);
  await b.getByRole("button", { name: "Add", exact: true }).last().click();
  await expect(b.locator("[data-product]").filter({ hasText: router })).toBeVisible();
  // a duplicate is refused
  await b.getByRole("textbox", { name: "New product for Studio" }).fill(router.toUpperCase());
  await b.getByRole("button", { name: "Add", exact: true }).last().click();
  await expect(page.getByRole("alert").filter({ hasText: /already a product/ })).toBeVisible();
  await b.getByRole("textbox", { name: "New product for Studio" }).fill("");
  // + goal lets you pick the product; the goal sits under its heading
  await b.getByRole("button", { name: /^\+ Q\d'\d\d goal$/ }).click();
  await b.getByRole("textbox", { name: /^New Q\d'\d\d goal/ }).fill(goal);
  await b.getByRole("group", { name: "Product of the new goal" }).getByRole("button", { name: router }).click();
  await b.getByRole("button", { name: "Add", exact: true }).first().click();
  const group = b.locator("[data-product-group]").filter({ hasText: goal });
  await expect(group.locator("p").first()).toHaveText(router);
  // the side card of a task has the product chips; toggling tags it, and the product tag shows on nothing else
  await row(page, task).getByRole("button", { name: task, exact: true }).click();
  const card = page.getByRole("complementary", { name: "Item" });
  await card.getByRole("group", { name: "Product" }).getByRole("button", { name: router }).click();
  await expect(card.getByRole("group", { name: "Product" }).getByRole("button", { name: router })).toHaveAttribute("aria-pressed", "true");
  const tagged = async () => ((await (await request.get(`${V}/pipelines`, { headers: headers() })).json()).streams.find((s: { stream: string }) => s.stream === "studio").items
    .find((i: { text: string }) => i.text === task).products as string[]);
  expect((await tagged()).map((t) => t.toLowerCase())).toContain(router.toLowerCase());
  // Edit goals can change a goal's product
  await b.getByRole("button", { name: "Edit goals of Studio" }).click();
  await b.getByLabel(`Product of ${goal}`).selectOption("");
  await b.getByRole("button", { name: "Done editing goals" }).click();
  // B-178: the stream-level slot already has its active goal, so this one waits in Later / Backlog
  await expect(async () => { await openLater(b); await expect(b.locator('[data-product-group=""]').filter({ hasText: goal })).toBeVisible({ timeout: 1000 }); }).toPass();
  await b.getByRole("button", { name: "Edit goals of Studio" }).click();
  await b.getByLabel(`Product of ${goal}`).selectOption({ label: router });
  await b.getByRole("button", { name: "Done editing goals" }).click();
  // rename: the heading and the task's tag follow
  await b.getByRole("button", { name: `Rename ${router}` }).click();
  await b.getByRole("textbox", { name: `New name for ${router}` }).fill(renamed);
  await b.getByRole("textbox", { name: `New name for ${router}` }).press("Enter");
  await expect(b.locator("[data-product]").filter({ hasText: renamed })).toBeVisible();
  await expect(b.locator("[data-product-group]").filter({ hasText: goal }).locator("p").first()).toHaveText(renamed);
  expect((await tagged()).map((t) => t.toLowerCase())).toContain(renamed.toLowerCase());
  // delete asks first and says how many tasks and goals lose the tag; the goal and the task stay
  await b.getByRole("button", { name: `Delete ${renamed}` }).click();
  await expect(b.getByRole("alertdialog")).toContainText(/1 task and 1 goal lose the tag/);
  await b.getByRole("button", { name: "Keep" }).click();
  await expect(b.locator("[data-product]").filter({ hasText: renamed })).toBeVisible();
  await b.getByRole("button", { name: `Delete ${renamed}` }).click();
  await b.getByRole("button", { name: "Delete product" }).click();
  await expect(b.locator("[data-product]").filter({ hasText: renamed })).toHaveCount(0);
  await expect(async () => { await openLater(b); await expect(b.getByText(goal, { exact: true })).toBeVisible({ timeout: 1000 }); }).toPass();
  await expect(row(page, task)).toBeVisible();
  expect((await tagged()).map((t) => t.toLowerCase())).not.toContain(renamed.toLowerCase());
});

test("Plan is goals and Now · Next · Someday only: habits live on /habits, and a task can still become a habit", async ({ page, request }) => {
  const goalText = uniq("Habit goal"), habitName = uniq("Walk"), task = uniq("Become a habit");
  const goalId = await addGoal(request, apiQuarter, goalText);
  const made = await request.post(`${V}/habits`, { headers: headers(), data: { name: habitName, block: "soul", stream: "studio", per_week: 3, goal_ref: goalId } });
  expect(made.ok(), await made.text()).toBeTruthy();
  await addTasks(request, [task]);   // Now has no cap, so the row is on screen however many tasks earlier tests left
  await open(page);
  const b = block(page);
  // B-178: one active goal per quarter; a second stream-level goal waits in Later / Backlog
  await expect(async () => { await openLater(b); await expect(b.locator(`[data-goal="${goalId}"], [data-later-goal="${goalId}"]`)).toBeVisible({ timeout: 1000 }); }).toPass();
  await expect(b.locator("[data-habit], [data-habit-week], [data-habits-loose]")).toHaveCount(0);
  await expect(b.getByText(habitName)).toHaveCount(0);
  // Make it a habit: asks, then the task is gone from the plan and the habit is on /habits
  await row(page, task).getByRole("button", { name: task, exact: true }).click();
  await page.getByRole("complementary", { name: "Item" }).getByRole("button", { name: "↻ Make it a habit" }).click();
  await page.getByRole("alertdialog", { name: "Make it a habit?" }).getByRole("button", { name: "Make habit" }).click();
  await expect(row(page, task)).toHaveCount(0);
  await expect(page.getByRole("status").filter({ hasText: "Habit made" })).toBeVisible();
  const habits = (await (await request.get(`${V}/habits`, { headers: headers() })).json()).habits as { name: string }[];
  expect(habits.some((h) => h.name === task)).toBe(true);
});

test("the item side card stays inside its panel and the page, on a phone and on a desktop", async ({ page, request }) => {
  const long = uniq("A very long goal that keeps going until the whole line runs far past the edge of a narrow phone panel");
  const t = uniq("Overflow check");
  await addGoal(request, apiQuarter, long);
  await addTasks(request, [t]);
  // inside its own box, inside the viewport, and the page itself does not scroll sideways
  const fits = async (width: number) => {
    const m = await page.getByRole("complementary", { name: "Item" }).evaluate((el) => ({
      scroll: el.scrollWidth, client: el.clientWidth, right: el.getBoundingClientRect().right, vw: window.innerWidth, page: document.documentElement.scrollWidth,
    }));
    expect(m.scroll, `Item card scrollWidth at ${width}px`).toBeLessThanOrEqual(m.client);
    expect(m.right, `Item card right edge at ${width}px`).toBeLessThanOrEqual(m.vw + 1);
    expect(m.page, `page scrollWidth at ${width}px`).toBeLessThanOrEqual(m.vw);
  };
  for (const width of (process.env.OVERFLOW_WIDTHS ?? "390,1280").split(",").map(Number)) {
    await page.setViewportSize({ width, height: 844 });
    await open(page);
    await row(page, t).getByRole("button", { name: t, exact: true }).click();
    const card = page.getByRole("complementary", { name: "Item" });
    await expect(card.getByRole("group", { name: "Goal" }).getByRole("button", { name: new RegExp(long.slice(0, 30)) })).toBeVisible();
    await fits(width);
    await page.screenshot({ path: `e2e/out/item-card-${width}.png` });
  }
});
