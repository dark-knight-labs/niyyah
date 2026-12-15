/**
 * B-190 in a browser against the real seeded API (run.sh):
 * 1. /plan defaults to Compact 1-line density + Variant A (Row accordion), without rendering the classic expanded table.
 * 2. Expanding a product row opens the inline 4-zone accordion drawer ([data-accordion-row]) showing nested items, upcoming
 *    quarters, Next Backlog, Now Queue, and Product CRUD; clicking again collapses it.
 * 3. /settings -> Appearance ("Plan table layout") defaults to Row accordion; switching to Stream groups persists and renders
 *    Variant D (horizontal stream headers + 2-pane tabbed Quarter Timeline Rail) on /plan.
 * 4. /plan?variant=a overrides read-only to Variant A without overwriting the stored "stream-groups" preference.
 * 5. Clicking Full expanded switches cleanly to the classic ONE Thing Matrix table.
 */
import { expect, test, type APIRequestContext } from "@playwright/test";

const API = (process.env.E2E_API_URL ?? "http://localhost:8017") + "/api/v1";
const V = `${API}/vault`;
const EMAIL = process.env.E2E_EMAIL ?? "e2e@niyyah.app";
const PASSWORD = process.env.E2E_PASSWORD ?? "e2e-pass-123";
const VARIANT_KEY = "niy-plan-matrix-variant-v1";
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
  // Keep matrix density & variant unset in localStorage so fresh-device B-190 defaults are exercised.
  await context.addInitScript((t) => {
    localStorage.setItem("access_token", t.access_token);
    localStorage.setItem("refresh_token", t.refresh_token);
  }, tokens!);
});
test.afterEach(() => expect(errors, "browser console errors").toEqual([]));

type Goal = { id: string; text: string; done: boolean; product?: string | null };
type Item = { line: number; hash: string; text: string; lane: string; products: string[]; goal_ref: string | null };
type Stream = {
  stream: string;
  items: Item[];
  products: { id: number; slug: string; name: string }[];
  quarter_goals: { quarter: string; goals: Goal[] }[];
};

const nextQ = (q: string) => (q.endsWith("4") ? `${Number(q.slice(0, 4)) + 1}-Q1` : `${q.slice(0, 6)}${Number(q.slice(-1)) + 1}`);
async function studio(request: APIRequestContext): Promise<Stream> {
  const r = await request.get(`${V}/pipelines`, { headers: headers() });
  expect(r.ok()).toBe(true);
  return (await r.json()).streams.find((s: Stream) => s.stream === "studio");
}
const goalsOf = async (request: APIRequestContext, q: string) =>
  (await studio(request)).quarter_goals.find((x) => x.quarter === q)?.goals ?? [];

/** Seed one isolated Studio product with active & upcoming goals, nested items, and active + queued Next/Now items. */
async function seedCompactRow(request: APIRequestContext) {
  const t = tag();
  const prodName = `CORE${t}`.toUpperCase();
  const quarter = (await (await request.get(`${V}/quarter`, { headers: headers() })).json()).quarter as string;
  const q1 = nextQ(quarter);
  const gCurr = `Core Q0 goal ${t}`;
  const gNext = `Core Q1 goal ${t}`;
  const nestedA = `Nested step A ${t}`;
  const nestedB = `Nested step B ${t}`;
  const nextA = `Next active ${t}`;
  const nextB = `Next queued ${t}`;
  const nowA = `Now active ${t}`;
  const nowB = `Now queued ${t}`;

  expect((await request.post(`${V}/products`, { headers: headers(), data: { block: "studio", name: prodName } })).ok()).toBe(true);
  const slug = (await studio(request)).products.find((p) => p.name === prodName)!.slug;
  const beforeQ0 = await goalsOf(request, quarter);
  const beforeQ1 = await goalsOf(request, q1);
  expect((await request.put(`${V}/plan/goals`, {
    headers: headers(),
    data: { stream: "studio", quarter, goals: [...beforeQ0, { text: gCurr, done: false, product: slug }] },
  })).ok()).toBe(true);
  expect((await request.put(`${V}/plan/goals`, {
    headers: headers(),
    data: { stream: "studio", quarter: q1, goals: [...beforeQ1, { text: gNext, done: false, product: slug }] },
  })).ok()).toBe(true);
  const gCurrId = (await goalsOf(request, quarter)).find((g) => g.text === gCurr)!.id;

  // Create 2 nested backlog items under gCurr, plus 2 Next and 2 Now items.
  for (const text of [nestedA, nestedB]) {
    const res = await request.post(`${V}/items`, { headers: headers(), data: { text, lane: "backlog", stream: "studio", products: [slug] } });
    expect(res.ok()).toBe(true);
    const created = (await res.json()) as { id: number };
    const link = await request.put(`${V}/pipeline/goal`, {
      headers: headers(),
      data: { stream: "studio", line: created.id, hash: "", goal_ref: gCurrId },
    });
    expect(link.ok()).toBe(true);
  }
  for (const [text, lane] of [[nextA, "next"], [nextB, "next"], [nowA, "now"], [nowB, "now"]] as const) {
    const res = await request.post(`${V}/items`, { headers: headers(), data: { text, lane, stream: "studio", products: [slug] } });
    expect(res.ok()).toBe(true);
  }

  return {
    t, prodName, slug, quarter, q1, gCurr, gNext, nestedA, nestedB, nextA, nextB, nowA, nowB,
    cleanup: async () => {
      const st = await studio(request);
      for (const i of st.items.filter((x) => x.text.endsWith(t))) {
        await request.delete(`${V}/items/${i.line}`, { headers: headers() });
      }
      for (const q of [quarter, q1]) {
        const lines = st.quarter_goals.find((x) => x.quarter === q)?.goals ?? [];
        if (lines.some((g) => g.text.endsWith(t))) {
          await request.put(`${V}/plan/goals`, {
            headers: headers(),
            data: { stream: "studio", quarter: q, goals: lines.filter((g) => !g.text.endsWith(t)) },
          });
        }
      }
      for (const p of st.products.filter((x) => x.name === prodName)) {
        await request.delete(`${V}/products/${p.id}`, { headers: headers() });
      }
    },
  };
}

test("B-190 default /plan is Compact 1-line Variant A (accordion), expands/collapses inline, and switches to Full expanded", async ({ page, request }) => {
  const f = await seedCompactRow(request);
  try {
    await page.setViewportSize({ width: 1440, height: 960 });
    await page.goto("/plan");

    // Defaults: Compact 1-line pressed + Variant A accordion rendered (classic table absent)
    const densityGroup = page.getByRole("group", { name: "Matrix density" });
    await expect(densityGroup.getByRole("button", { name: "Compact 1-line", exact: true })).toHaveAttribute("aria-pressed", "true");
    await expect(densityGroup.getByRole("button", { name: "Full expanded", exact: true })).toHaveAttribute("aria-pressed", "false");
    await expect(page.locator('[data-matrix-density="compact"][data-matrix-variant="accordion"]')).toBeVisible();
    await expect(page.getByRole("table", { name: "ONE Thing Matrix" })).toHaveCount(0);

    // Collapsed 1-line row shows active goal, active Next, active Now, and hidden-depth badge (+N ▸)
    const row = page.locator(`[data-matrix-stream="studio"] [data-matrix-row="${f.slug}"]`);
    await expect(row).toContainText(f.gCurr);
    await expect(row.locator('[data-col="next"]')).toContainText(f.nextA);
    await expect(row.locator('[data-col="now"]')).toContainText(f.nowA);
    await expect(row.locator(`[data-accordion-row="${f.slug}"]`)).toHaveCount(0);

    const toggle = row.locator(`[data-workspace-toggle="${f.slug}"]:visible`);
    await expect(toggle).toHaveAttribute("aria-expanded", "false");
    await expect(toggle).toHaveText(/^\+\d+ ▸$/);

    // Expand inline row accordion -> reveals nested work, upcoming quarter goal, backlogs, and Product CRUD
    await toggle.click();
    await expect(toggle).toHaveAttribute("aria-expanded", "true");
    await expect(toggle).toHaveText("− ▾");
    const drawer = row.locator(`[data-accordion-row="${f.slug}"]`);
    await expect(drawer).toBeVisible();
    await expect(drawer).toContainText(f.nestedA);
    await expect(drawer).toContainText(f.nestedB);
    await expect(drawer).toContainText(f.gNext);
    await expect(drawer.locator('[data-backlog="next"]')).toContainText(f.nextB);
    await expect(drawer.locator('[data-backlog="now"]')).toContainText(f.nowB);
    await expect(drawer.locator(`[data-product-ops="${f.slug}"]`)).toBeVisible();

    // Collapse back to 1 clean line
    await toggle.click();
    await expect(toggle).toHaveAttribute("aria-expanded", "false");
    await expect(drawer).toHaveCount(0);

    // Full expanded density toggle renders the classic ONE Thing Matrix table
    await densityGroup.getByRole("button", { name: "Full expanded", exact: true }).click();
    await expect(densityGroup.getByRole("button", { name: "Full expanded", exact: true })).toHaveAttribute("aria-pressed", "true");
    await expect(page.getByRole("table", { name: "ONE Thing Matrix" })).toBeVisible();

    // Switch back to Compact 1-line and verify zero horizontal overflow on desktop & mobile
    await densityGroup.getByRole("button", { name: "Compact 1-line", exact: true }).click();
    await expect(page.locator('[data-matrix-density="compact"][data-matrix-variant="accordion"]')).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await page.setViewportSize({ width: 390, height: 844 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  } finally {
    await f.cleanup();
  }
});

test("B-190 /settings Appearance switches between Row accordion (A) and Stream groups (D), and ?variant=a overrides read-only", async ({ page, request }) => {
  const f = await seedCompactRow(request);
  try {
    await page.setViewportSize({ width: 1440, height: 960 });

    // /settings -> Appearance shows Row accordion pressed by default
    await page.goto("/settings");
    const layoutGroup = page.getByRole("group", { name: "Plan table layout" });
    await expect(layoutGroup.getByRole("button", { name: "Row accordion", exact: true })).toHaveAttribute("aria-pressed", "true");
    await expect(layoutGroup.getByRole("button", { name: "Stream groups", exact: true })).toHaveAttribute("aria-pressed", "false");

    // Pick Stream groups -> persists in localStorage and renders Variant D on /plan
    await layoutGroup.getByRole("button", { name: "Stream groups", exact: true }).click();
    await expect(layoutGroup.getByRole("button", { name: "Stream groups", exact: true })).toHaveAttribute("aria-pressed", "true");
    expect(await page.evaluate((k) => localStorage.getItem(k), VARIANT_KEY)).toBe("stream-groups");

    await page.goto("/plan");
    await expect(page.locator('[data-matrix-density="compact"][data-matrix-variant="stream-groups"]')).toBeVisible();
    const streamSection = page.locator('section[data-matrix-stream="studio"]');
    await expect(streamSection.locator(":scope > header")).toContainText(/studio/i);

    // Expand product row in Variant D -> 2-pane tabbed Quarter Timeline workspace
    const row = streamSection.locator(`[data-matrix-row="${f.slug}"]`);
    const toggle = row.locator(`[data-workspace-toggle="${f.slug}"]:visible`);
    await expect(toggle).toHaveText(/^More \d+ ▾$/);
    await toggle.click();
    await expect(toggle).toHaveText("Close ▴");
    const workspace = row.locator(`[data-workspace-drawer="${f.slug}"]`);
    await expect(workspace).toBeVisible();
    await expect(workspace.locator(`[data-rail-tab="${f.quarter}"]`)).toHaveAttribute("aria-selected", "true");
    await expect(workspace).toContainText(f.nestedA);
    await expect(workspace.locator('[data-backlog="next"]')).toContainText(f.nextB);
    await expect(workspace.locator('[data-backlog="now"]')).toContainText(f.nowB);
    await expect(workspace.locator(`[data-product-ops="${f.slug}"]`)).toBeVisible();

    // Switch Quarter Timeline Rail tab to upcoming quarter -> shows gNext
    await workspace.locator(`[data-rail-tab="${f.q1}"]`).click();
    await expect(workspace.locator(`[data-rail-tab="${f.q1}"]`)).toHaveAttribute("aria-selected", "true");
    await expect(workspace).toContainText(f.gNext);

    // Reload persists Variant D
    await page.reload();
    await expect(page.locator('[data-matrix-density="compact"][data-matrix-variant="stream-groups"]')).toBeVisible();

    // ?variant=a renders Variant A read-only without overwriting localStorage ("stream-groups")
    await page.goto("/plan?variant=a");
    await expect(page.locator('[data-matrix-density="compact"][data-matrix-variant="accordion"]')).toBeVisible();
    expect(await page.evaluate((k) => localStorage.getItem(k), VARIANT_KEY)).toBe("stream-groups");

    // Removing ?variant restores stored Variant D
    await page.goto("/plan");
    await expect(page.locator('[data-matrix-density="compact"][data-matrix-variant="stream-groups"]')).toBeVisible();
  } finally {
    await f.cleanup();
  }
});
