/**
 * B-166 part C (v1.45.0) in a browser against the real seeded API (run.sh): the ONE Thing Matrix as the default Plan view.
 * Stream | Someday (quarter goals, this quarter and the next four, per product) | Next (month milestones) | Now (work on this).
 * Inline + prod, a goal on a future quarter, → Next (a month milestone nested under the goal), "JAN - text" quick add, → Now and the
 * small domino, all checked against the API and again after a reload. Screenshots go to $B166_SHOTS only when it is set.
 */
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { expect, test, type APIRequestContext } from "@playwright/test";

const API = (process.env.E2E_API_URL ?? "http://localhost:8017") + "/api/v1";
const V = `${API}/vault`;
const EMAIL = process.env.E2E_EMAIL ?? "e2e@niyyah.app";
const PASSWORD = process.env.E2E_PASSWORD ?? "e2e-pass-123";
const tag = () => Math.random().toString(36).slice(2, 6);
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
    localStorage.setItem("niy-plan-matrix-density-v1", "full");
  }, tokens!);
});
test.afterEach(() => expect(errors, "browser console errors").toEqual([]));

type Item = { line: number; text: string; lane: string; products: string[]; goal_ref: string | null; focus: string | null; label_month: string | null };
type Stream = { stream: string; items: Item[]; products: { id: number; slug: string; name: string }[]; quarter_goals: { quarter: string; goals: { id: string; text: string; product?: string | null }[] }[] };
async function pipelines(request: APIRequestContext): Promise<{ week: string; streams: Stream[] }> {
  const r = await request.get(`${V}/pipelines`, { headers: headers() });
  expect(r.ok()).toBe(true);
  return r.json();
}
const studio = async (request: APIRequestContext) => (await pipelines(request)).streams.find((s) => s.stream === "studio")!;
const nextQ = (q: string) => (q.endsWith("4") ? `${Number(q.slice(0, 4)) + 1}-Q1` : `${q.slice(0, 6)}${Number(q.slice(-1)) + 1}`);
const qTag = (q: string) => `${q.slice(2, 4)}'${q.slice(5)}`;

test("ONE Thing Matrix is the default /plan: 4 columns, multi-quarter stack per stream and product, + prod, future goal, → Next, → Now, ★", async ({ page, request }) => {
  const t = tag();
  const prodName = `EDGE${t}`.toUpperCase();
  const goalText = `Edge goal ${t}`, janText = `Edge plan ${t}`;
  const quarter = (await (await request.get(`${V}/quarter`, { headers: headers() })).json()).quarter as string;
  const q1 = nextQ(quarter);
  const quarters = [quarter, q1, nextQ(q1), nextQ(nextQ(q1))];
  const today = new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Dhaka" });
  const thisMonth = today.slice(0, 7);
  const jan = `${Number(today.slice(0, 4)) + (today.slice(5, 7) === "01" ? 0 : 1)}-01`;
  const MON = ["JAN", "FEB", "MAR", "APR", "MAY", "JUN", "JUL", "AUG", "SEP", "OCT", "NOV", "DEC"][Number(thisMonth.slice(5)) - 1];
  try {
    await page.setViewportSize({ width: 1440, height: 1000 });
    await page.goto("/plan");
    // Matrix is the default lens, with the cascade banner above it
    await expect(page.getByTestId("one-thing-banner")).toContainText("Someday · Super Objective");
    await expect(page.getByRole("group", { name: "Plan lens" }).getByRole("button", { name: "Matrix", exact: true })).toHaveAttribute("aria-pressed", "true");
    const matrix = page.getByRole("table", { name: "ONE Thing Matrix" });
    await expect(matrix).toBeVisible();
    await expect(matrix.locator("thead th")).toHaveText([/^Stream$/, /^Someday/, /^Next/, /^Now/]);
    await expect(matrix.locator("thead")).toContainText(`${qTag(quarters[0])} → ${qTag(quarters[3])}`);
    // B-167: a stream with no products is one row, and it lists only the quarters that hold goals (no empty "add goal" lines)
    const s = matrix.locator('[data-matrix-stream="studio"]');
    await expect(s).toBeVisible();
    const plain = matrix.locator('[data-matrix-row="stream"]').first();
    await expect(plain.locator("[data-quarter]").first()).toBeVisible();
    expect(await plain.locator("[data-quarter]").count()).toBe(await plain.locator("[data-quarter]:has([data-goal])").count());

    // + prod creates a product row (inline input, no prompt)
    await s.getByRole("button", { name: "Add a product to Studio" }).click();
    await s.getByLabel("New product for Studio").fill(prodName);
    await s.getByLabel("New product for Studio").press("Enter");
    await expect.poll(async () => (await studio(request)).products.find((p) => p.name === prodName)?.slug ?? null).not.toBeNull();
    const slug = (await studio(request)).products.find((p) => p.name === prodName)!.slug;
    const row = s.locator(`[data-matrix-row="${slug}"]`);
    await expect(row.getByRole("button", { name: `${prodName} in Studio` })).toHaveAttribute("aria-expanded", "true");
    await expect(row.locator("[data-quarter]")).toHaveCount(0);                       // a new product shows no empty quarters
    await expect(row.locator("[data-cell-add]")).toHaveCount(0);                      // and no permanent inputs

    // a goal on the next quarter (27'Q1): the cell's one + opens a quarter picker and a line, tagged with the product
    await row.getByRole("button", { name: `Add to Someday in Studio · ${prodName}` }).click();
    const qPick = row.getByRole("group", { name: `Quarter for the new Someday in Studio · ${prodName}` });
    await expect(qPick.getByRole("button", { name: qTag(quarter), exact: true })).toHaveAttribute("aria-pressed", "true");
    await qPick.getByRole("button", { name: qTag(q1), exact: true }).click();
    await row.getByRole("textbox", { name: `New Someday in Studio · ${prodName}` }).fill(goalText);
    await row.getByRole("textbox", { name: `New Someday in Studio · ${prodName}` }).press("Enter");
    await expect(row.locator(`[data-quarter="${q1}"]`)).toContainText(goalText);
    await row.getByRole("textbox", { name: `New Someday in Studio · ${prodName}` }).press("Escape");
    await expect(row.locator("[data-quarter]")).toHaveText([new RegExp(`^${qTag(q1)}`)]);
    await expect.poll(async () => (await studio(request)).quarter_goals.find((q) => q.quarter === q1)?.goals.find((g) => g.text === goalText)?.product ?? null).toBe(slug);
    const goalId = (await studio(request)).quarter_goals.find((q) => q.quarter === q1)!.goals.find((g) => g.text === goalText)!.id;

    // → Next: a milestone of this month, nested under the goal, in the product
    const goalLine = row.locator(`[data-goal="${goalId}"]`);
    await goalLine.hover();
    await goalLine.getByRole("button", { name: `To Next: ${goalText}` }).click();
    const next = row.locator('[data-col="next"]');
    await expect(next.locator(`[data-month="${thisMonth}"]`)).toContainText(goalText);
    await expect(next.locator(`[data-month="${thisMonth}"]`)).toContainText(MON);
    await expect.poll(async () => {
      const i = (await studio(request)).items.find((x) => x.text === goalText);
      return i ? [i.lane, i.goal_ref, i.label_month, i.products.map((p) => p.toLowerCase())] : null;
    }).toEqual(["next", goalId, thisMonth, [slug]]);

    // "JAN - text" in the Next quick add lands under JAN
    await next.getByRole("button", { name: `Add to Next in Studio · ${prodName}` }).click();
    await next.getByLabel(`New Next in Studio · ${prodName}`).fill(`JAN - ${janText}`);
    await next.getByLabel(`New Next in Studio · ${prodName}`).press("Enter");
    // B-178 / B-181: Next holds one active milestone; the second one waits in the collapsed Backlog
    await next.getByRole("button", { name: "Backlog (1)" }).click();
    await expect(next.locator(`[data-backlog="next"] [data-month="${jan}"]`)).toContainText(janText);
    await expect.poll(async () => (await studio(request)).items.find((x) => x.text === janText)?.label_month ?? null).toBe(jan);

    // → Now, then the small domino pins it on top of Now
    const task = next.locator("[data-task]").filter({ hasText: goalText });
    await task.hover();
    await task.getByRole("button", { name: `To Now: ${goalText}` }).click();
    const now = row.locator('[data-col="now"]');
    const nowTask = now.locator("[data-task]").filter({ hasText: goalText });
    await expect(nowTask).toBeVisible();
    await expect.poll(async () => (await studio(request)).items.find((x) => x.text === goalText)?.lane).toBe("now");
    await nowTask.hover();
    await nowTask.getByRole("button", { name: `Make the small domino: ${goalText}` }).click();
    await expect(nowTask).toHaveAttribute("data-domino", "true");
    await expect(now.locator("[data-task]").first()).toContainText(goalText);
    const week = (await pipelines(request)).week;
    await expect.poll(async () => (await studio(request)).items.find((x) => x.text === goalText)?.focus).toBe(week);

    // a title opens the side inspector
    await nowTask.getByRole("button", { name: goalText, exact: true }).click();
    await expect(page.getByRole("complementary", { name: "Item" })).toBeVisible();
    await page.getByRole("complementary", { name: "Item" }).getByRole("button", { name: "Close" }).click();

    // everything persists across a reload
    await page.reload();
    const row2 = page.locator(`[data-matrix-stream="studio"] [data-matrix-row="${slug}"]`);
    await expect(row2.locator(`[data-quarter="${q1}"]`)).toContainText(goalText);
    await expect(row2.locator('[data-col="now"] [data-domino]')).toContainText(goalText);
    await expect(row2.locator(`[data-col="next"] [data-month="${jan}"]`)).toContainText(janText);
    await expect(row2.locator("[data-row-counts]")).toHaveText("1 goal · 1 next · 1 now");

    // Show empty quarters lists all four (current + 3 next); Active quarters only (the default) goes back to the one with a goal
    await page.getByRole("group", { name: "Matrix options" }).getByRole("button", { name: "Show empty quarters" }).click();
    await expect(row2.locator("[data-quarter]")).toHaveText(quarters.map((q) => new RegExp(`^${qTag(q)}`)));
    await page.getByRole("group", { name: "Matrix options" }).getByRole("button", { name: "Active quarters only" }).click();
    await expect(row2.locator("[data-quarter]")).toHaveText([new RegExp(`^${qTag(q1)}`)]);

    // keys still work on the Matrix: 1 picks the first Now task and opens it
    await page.mouse.click(5, 300);
    await page.keyboard.press("1");
    await expect(page.getByRole("complementary", { name: "Item" })).toBeVisible();
    await page.getByRole("complementary", { name: "Item" }).getByRole("button", { name: "Close" }).click();

    // Cards stays one click away
    await page.getByRole("group", { name: "Plan lens" }).getByRole("button", { name: "Cards", exact: true }).click();
    await expect(page.getByTestId("plan-streams")).toBeVisible();
    await page.getByRole("group", { name: "Plan lens" }).getByRole("button", { name: "Matrix", exact: true }).click();
    await expect(matrix).toBeVisible();

    await page.mouse.move(5, 5);
    const dir = process.env.B166_SHOTS?.trim();
    if (dir) {
      await mkdir(dir, { recursive: true });
      await page.evaluate(() => scrollTo(0, 0));
      const bottom = await page.locator("#plan-work").evaluate((el) => el.getBoundingClientRect().bottom + scrollY + 16);
      await page.screenshot({ path: join(dir, "b166-c-onething-matrix.png"), fullPage: true, clip: { x: 0, y: 0, width: 1440, height: bottom } });
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await page.setViewportSize({ width: 390, height: 844 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  } finally {
    const st = await studio(request);
    for (const i of st.items.filter((x) => [goalText, janText].includes(x.text))) await request.delete(`${V}/items/${i.line}`, { headers: headers() });
    const lines = st.quarter_goals.find((q) => q.quarter === q1)?.goals ?? [];
    if (lines.some((g) => g.text === goalText)) await request.put(`${V}/plan/goals`, { headers: headers(), data: { stream: "studio", quarter: q1, goals: lines.filter((g) => g.text !== goalText) } });
    for (const p of st.products.filter((x) => x.name === prodName)) await request.delete(`${V}/products/${p.id}`, { headers: headers() });
  }
});

test("the Plan view choice (Matrix or Cards) is remembered on the device", async ({ page }) => {
  await page.goto("/plan");
  const cards = page.getByRole("group", { name: "Plan lens" }).getByRole("button", { name: "Cards", exact: true });
  await expect(page.getByRole("table", { name: "ONE Thing Matrix" })).toBeVisible();
  await cards.click();
  await expect(page.getByTestId("plan-streams")).toBeVisible();
  await page.reload();
  await expect(page.getByTestId("plan-streams")).toBeVisible();
  await expect(cards).toHaveAttribute("aria-pressed", "true");
  await page.getByRole("group", { name: "Plan lens" }).getByRole("button", { name: "Matrix", exact: true }).click();
  await page.reload();
  await expect(page.getByRole("table", { name: "ONE Thing Matrix" })).toBeVisible();
});
