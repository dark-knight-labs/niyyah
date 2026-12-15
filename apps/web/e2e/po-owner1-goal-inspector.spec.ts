/**
 * PO-OWNER-1 in a browser against the real seeded API (run.sh): every quarter goal opens the Goal Inspector (Matrix and Cards), a
 * click on another goal or item while it is open switches it at once; from the inspector a goal moves to another quarter, moves up
 * or down, and adds a month milestone in Next; a Next item goes back to Someday. Each change is checked against the API and again
 * after a reload.
 */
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
    localStorage.setItem("niy-plan-matrix-density-v1", "full");
  }, tokens!);
});
test.afterEach(() => expect(errors, "browser console errors").toEqual([]));

type Goal = { id: string; text: string; done: boolean; product?: string | null };
type Item = { line: number; hash: string; text: string; lane: string; goal_ref: string | null; label_month: string | null };
type Stream = { stream: string; items: Item[]; quarter_goals: { quarter: string; goals: Goal[] }[] };
const stream = async (request: APIRequestContext, id: string): Promise<Stream> => {
  const r = await request.get(`${V}/pipelines`, { headers: headers() });
  expect(r.ok()).toBe(true);
  return ((await r.json()).streams as Stream[]).find((s) => s.stream === id)!;
};
const studio = (request: APIRequestContext) => stream(request, "studio");
const goalsIn = async (request: APIRequestContext, q: string) => (await studio(request)).quarter_goals.find((x) => x.quarter === q)?.goals ?? [];
const putGoals = async (request: APIRequestContext, quarter: string, goals: Partial<Goal>[]) => {
  const r = await request.put(`${V}/plan/goals`, { headers: headers(), data: { stream: "studio", quarter, goals } });
  expect(r.ok(), await r.text()).toBe(true);
};
const nextQ = (q: string) => (q.endsWith("4") ? `${Number(q.slice(0, 4)) + 1}-Q1` : `${q.slice(0, 6)}${Number(q.slice(-1)) + 1}`);
const qTag = (q: string) => `${q.slice(2, 4)}'${q.slice(5)}`;
const strip = (g: Goal) => ({ id: g.id, text: g.text, done: g.done, ...(g.product ? { product: g.product } : {}) });
const inspector = (page: Page) => page.locator("aside[data-inspector]");
const studioBody = (page: Page) => page.locator('[data-matrix-stream="studio"]');

/**
 * Two fresh goals at the end of this quarter's Studio goals, each on a fresh product (B-178: one active goal per quarter and
 * product, so each is the active goal of its own slot); returns them and a restore for the end of the test.
 */
async function seedGoals(request: APIRequestContext) {
  const t = Date.now().toString(36).slice(-5);
  const quarter = (await (await request.get(`${V}/quarter`, { headers: headers() })).json()).quarter as string;
  const q1 = nextQ(quarter);
  const before = { [quarter]: (await goalsIn(request, quarter)).map(strip), [q1]: (await goalsIn(request, q1)).map(strip) };
  const a = `Goal A ${t}`, b = `Goal B ${t}`;
  const slugs: string[] = [];
  for (const name of [`SLOTA${t}`, `SLOTB${t}`]) {
    const r = await request.post(`${V}/products`, { headers: headers(), data: { block: "studio", name } });
    expect(r.ok(), await r.text()).toBe(true);
    slugs.push(((await r.json()).products as { slug: string; name: string }[]).find((p) => p.name === name)!.slug);
  }
  await putGoals(request, quarter, [...before[quarter], { text: a, done: false, product: slugs[0] }, { text: b, done: false, product: slugs[1] }]);
  const now = await goalsIn(request, quarter);
  const A = now.find((g) => g.text === a)!, B = now.find((g) => g.text === b)!;
  return {
    quarter, q1, A, B, t,
    restore: async () => {
      await putGoals(request, quarter, before[quarter]);
      await putGoals(request, q1, before[q1]);
      for (const id of ["studio", "shop"]) {
        for (const it of (await stream(request, id)).items.filter((i) => i.text.includes(t))) {
          await request.post(`${V}/pipeline/remove`, { headers: headers(), data: { stream: id, line: it.line, hash: it.hash } });
        }
      }
      const products = (await (await request.get(`${V}/products?block=studio`, { headers: headers() })).json()).products as { id: number; slug: string }[];
      for (const p of products.filter((x) => slugs.includes(x.slug))) await request.delete(`${V}/products/${p.id}`, { headers: headers() });
    },
  };
}

test("every goal opens the Goal Inspector, and a click on another goal or an item switches it at once (Matrix and Cards)", async ({ page, request }) => {
  const f = await seedGoals(request);
  try {
    await page.setViewportSize({ width: 1440, height: 1000 });
    await page.goto("/plan");
    const body = studioBody(page);
    await body.locator(`[data-goal="${f.A.id}"]`).getByRole("button", { name: f.A.text, exact: true }).click();
    await expect(inspector(page)).toHaveAttribute("data-inspector", `goal:studio:${f.quarter}:${f.A.id}`);
    await expect(inspector(page).getByRole("textbox", { name: "Title" })).toHaveValue(f.A.text);
    // A title typed into A saves when it is left (like the item card), and B opens with its own title, not A's draft.
    await inspector(page).getByRole("textbox", { name: "Title" }).fill(`${f.A.text} edited`);
    await body.locator(`[data-goal="${f.B.id}"]`).getByRole("button", { name: f.B.text, exact: true }).click();
    await expect(inspector(page)).toHaveAttribute("data-inspector", `goal:studio:${f.quarter}:${f.B.id}`);
    await expect(inspector(page).getByRole("textbox", { name: "Title" })).toHaveValue(f.B.text);
    await expect(body.locator(`[data-goal="${f.B.id}"]`)).toHaveAttribute("data-picked", "true");
    await expect.poll(async () => (await goalsIn(request, f.quarter)).find((g) => g.id === f.A.id)!.text).toBe(`${f.A.text} edited`);
    await expect(inspector(page).getByRole("textbox", { name: "Title" })).toHaveValue(f.B.text);
    f.A.text = `${f.A.text} edited`;
    // An item click while the goal is open shows the item.
    // B-178: the active Now station of the Studio rows (the rest wait in a collapsed Pipeline)
    const nowLine = Number(await body.locator('[data-col="now"] [data-station="now"] [data-task]').first().getAttribute("data-task"));
    const itemText = (await studio(request)).items.find((i) => i.line === nowLine)!.text;
    await body.locator('[data-col="now"] [data-task]').filter({ hasText: itemText }).getByRole("button", { name: itemText, exact: true }).click();
    await expect(inspector(page)).toHaveAttribute("data-inspector", /^item:studio:/);
    await expect(inspector(page).getByRole("textbox", { name: "Title" })).toHaveValue(itemText);
    await expect(inspector(page).getByRole("group", { name: "Status" }).getByRole("button", { name: "Someday (Backlog)" })).toBeVisible();
    // and back to a goal
    await body.locator(`[data-goal="${f.A.id}"]`).getByRole("button", { name: f.A.text, exact: true }).click();
    await expect(inspector(page).getByRole("textbox", { name: "Title" })).toHaveValue(f.A.text);

    // Cards: the goal title opens the same inspector; the crosshair still focuses the board.
    await page.getByRole("group", { name: "Plan lens" }).getByRole("button", { name: "Cards", exact: true }).click();
    const goals = page.locator('[data-stream-goals="studio"]');
    await goals.locator(`[data-goal="${f.B.id}"]`).getByRole("button", { name: f.B.text, exact: true }).click();
    await expect(inspector(page)).toHaveAttribute("data-inspector", `goal:studio:${f.quarter}:${f.B.id}`);
    await goals.locator(`[data-goal="${f.A.id}"]`).getByRole("button", { name: f.A.text, exact: true }).click();
    await expect(inspector(page).getByRole("textbox", { name: "Title" })).toHaveValue(f.A.text);
    await goals.locator(`[data-goal="${f.A.id}"]`).getByRole("button", { name: "Focus nested work" }).click();
    await expect(page.getByRole("button", { name: "One goal ×" }).first()).toBeVisible();
  } finally {
    await f.restore();
  }
});

test("Goal Inspector: move to the next quarter, reorder, month milestone; Next → Someday; all survive a reload", async ({ page, request }) => {
  const f = await seedGoals(request);
  const nextText = `Demote me ${f.t}`;
  try {
    await page.setViewportSize({ width: 1440, height: 1000 });
    await page.goto("/plan");
    const body = studioBody(page);
    const open = (g: Goal) => body.locator(`[data-goal="${g.id}"]`).getByRole("button", { name: g.text, exact: true }).click();

    // Reorder: A moves down past B, in the API and after a reload.
    await open(f.A);
    await inspector(page).getByRole("button", { name: `Move goal down: ${f.A.text}` }).click();
    await expect.poll(async () => (await goalsIn(request, f.quarter)).map((g) => g.id).filter((id) => id === f.A.id || id === f.B.id)).toEqual([f.B.id, f.A.id]);
    await page.reload();
    await expect(body.locator(`[data-goal="${f.A.id}"]`)).toBeVisible();
    // A and B sit in their own product slots (B-178), so the new order shows in the inspector, not as two lines of one row.
    await open(f.A);
    const lines = await goalsIn(request, f.quarter);
    await expect(inspector(page)).toContainText(`· ${lines.findIndex((g) => g.id === f.A.id) + 1} of ${lines.length}`);

    // Month milestone: a Next item nested under A, labelled with the month picked.
    await open(f.A);
    await inspector(page).getByRole("group", { name: "Month milestone" }).getByRole("button").nth(1).click();
    await expect.poll(async () => {
      const i = (await studio(request)).items.find((x) => x.text === f.A.text);
      return i ? [i.lane, i.goal_ref, !!i.label_month] : null;
    }).toEqual(["next", f.A.id, true]);
    const made = (await studio(request)).items.find((x) => x.text === f.A.text)!;
    await expect(body.locator(`[data-col="next"] [data-month="${made.label_month}"]`)).toContainText(f.A.text);
    await expect(inspector(page).getByRole("group", { name: `Nested under ${f.A.text}` })).toContainText(f.A.text);

    // Quarter: A moves to next quarter with the same id, text and done; it follows in the inspector.
    await inspector(page).getByRole("group", { name: "Quarter" }).getByRole("button", { name: qTag(f.q1), exact: true }).click();
    // The card writes the target quarter first, then the source (a failure in between duplicates, never loses): poll both.
    await expect.poll(async () => [
      (await goalsIn(request, f.q1)).some((g) => g.id === f.A.id && g.text === f.A.text && !g.done),
      (await goalsIn(request, f.quarter)).some((g) => g.id === f.A.id),
    ]).toEqual([true, false]);
    await expect(inspector(page)).toHaveAttribute("data-inspector", `goal:studio:${f.q1}:${f.A.id}`);
    await page.reload();
    await expect(body.locator(`[data-quarter="${f.q1}"] [data-goal="${f.A.id}"]`)).toBeVisible();
    await expect(body.locator(`[data-quarter="${f.quarter}"] [data-goal="${f.A.id}"]`)).toHaveCount(0);

    // Next → Someday from the Matrix row (Shop: a short Someday, so the row is not behind "+N more").
    const r = await request.post(`${V}/pipeline/shop/items`, { headers: headers(), data: { texts: [nextText], lane: "next" } });
    expect(r.ok(), await r.text()).toBe(true);
    await page.reload();
    const shop = page.locator('[data-matrix-stream="shop"]');
    const row = await showTask(shop.locator('[data-col="next"]'), nextText);
    await row.hover();
    await row.getByRole("button", { name: `To Someday: ${nextText}` }).click();
    await expect.poll(async () => (await stream(request, "shop")).items.find((x) => x.text === nextText)?.lane).toBe("backlog");
    await page.reload();
    await expect(shop.locator('[data-col="next"] [data-task]').filter({ hasText: nextText })).toHaveCount(0);
    await expect(await showTask(shop, nextText)).toContainText(/backlog/i);
  } finally {
    await f.restore();
  }
});
