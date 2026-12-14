import { expect, test, type Page, type Route } from "@playwright/test";

/**
 * The Advisor on its own tab (/advisor, B-167) with every /api/v1/advisor/* call mocked (page.route), so it needs no plugin: hidden when the probe
 * is refused, ask and answer, error messages, approve (reloads the plan) and reject. The rest of Plan runs against the seeded API (run.sh).
 */
const API = process.env.E2E_API_URL ?? "http://localhost:8017";
const EMAIL = process.env.E2E_EMAIL ?? "e2e@niyyah.app";
const PASSWORD = process.env.E2E_PASSWORD ?? "e2e-pass-123";
const OUT = "e2e/out";

let tokens: { access_token: string; refresh_token: string } | null = null;
test.beforeEach(async ({ context, request }) => {
  if (!tokens) { const r = await request.post(`${API}/api/v1/auth/login`, { data: { email: EMAIL, password: PASSWORD } }); expect(r.ok()).toBeTruthy(); tokens = await r.json(); }
  await context.addInitScript((t) => { localStorage.setItem("access_token", t.access_token); localStorage.setItem("refresh_token", t.refresh_token); localStorage.setItem("niy-plan-view", "cards"); }, tokens!);
});

const proposal = (id: number, over: Record<string, unknown> = {}) => ({
  id, kind: "note_add", payload: { text: "Call the electrician" }, text: "Call the electrician", summary: "Call the electrician",
  reason: "It blocks the router work", status: "pending", created_at: "2026-11-07T08:00:00", decided_at: null, ...over,
});
const json = (route: Route, status: number, body: unknown) => route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });

interface Mock { asks: string[]; askBodies: { question: string; model?: string }[]; pipelinesLoads: number; decisions: string[]; proposalGets: number }

/** Mock the advisor routes; `behave` overrides any route by "METHOD /path". */
async function mockAdvisor(page: Page, behave: Record<string, (route: Route) => Promise<void> | void> = {}): Promise<Mock> {
  await page.route("**/api/v1/plugins", (route) => json(route, 200, [{ name: "advisor", api_version: 1 }]));
  const seen: Mock = { asks: [], askBodies: [], pipelinesLoads: 0, decisions: [], proposalGets: 0 };
  let list = [proposal(1), proposal(2, { kind: "stream_checkpoint_set", payload: { text: "Router live" }, text: "Router live", summary: "Router live", reason: null }), proposal(9, { status: "rejected", summary: "Old idea", text: "Old idea" })];
  page.on("request", (r) => { if (new URL(r.url()).pathname.endsWith("/vault/pipelines")) seen.pipelinesLoads++; });
  await page.route("**/api/v1/advisor/**", async (route) => {
    const req = route.request();
    const path = new URL(req.url()).pathname.replace(/^.*\/api\/v1\/advisor/, "");
    const key = `${req.method()} ${path}`;
    if (behave[key]) return behave[key](route);
    if (key === "GET /proposals") { seen.proposalGets++; return json(route, 200, list); }
    if (key === "POST /ask") {
      const body = req.postDataJSON() as { question: string; model?: string };
      seen.asks.push(body.question);
      seen.askBodies.push(body);
      return json(route, 200, { answer: "## Week\n\nYou kept **three** streams moving.\n\n- Router: on track\n- Shop: <script>window.__xss=1</script>\n\n[bad](javascript:void) [ok](https://example.com)", proposals_pending: 2, filtered: true, removed: 2 });
    }
    const m = path.match(/^\/proposals\/(\d+)\/(approve|reject)$/);
    if (req.method() === "POST" && m) {
      seen.decisions.push(`${m[2]} ${m[1]}`);
      const status = m[2] === "approve" ? "approved" : "rejected";
      list = list.map((p) => (p.id === Number(m[1]) ? { ...p, status } : p));
      return json(route, 200, { ...list.find((p) => p.id === Number(m[1])) });
    }
    return json(route, 404, { detail: "Not found" });
  });
  return seen;
}

const panel = (page: Page) => page.getByRole("region", { name: "Advisor" });
const openPlan = async (page: Page) => { await page.goto("/advisor"); await expect(page.getByTestId("advisor-page")).toBeVisible(); };

test("a core-only installation never requests advisor proposals", async ({ page }) => {
  const seen = await mockAdvisor(page);
  await page.route("**/api/v1/plugins", (route) => json(route, 200, []));
  const discovery = page.waitForResponse((r) => r.url().endsWith("/api/v1/plugins"));
  await openPlan(page);
  await discovery;
  await expect(panel(page)).toHaveCount(0);
  await expect(page.getByTestId("advisor-off")).toHaveAttribute("data-advisor-state", "missing");
  await expect(page.getByRole("navigation", { name: "Main" }).first().getByRole("link", { name: "Advisor" })).toHaveCount(0);
  expect(seen.proposalGets).toBe(0);
});

// PO-8: a refusal shows the off-state card (what Advisor does, why it is off, how to turn it on); the nav drops the tab only on a clear
// "off" (404 missing, 401/403 denied), never on a 5xx or a network failure.
for (const [status, state, tab] of [[401, "denied", 0], [403, "denied", 0], [404, "missing", 0], [500, "unknown", 1]] as const) {
  test(`hidden when the advisor routes answer ${status}: the ${state} card, the nav tab ${tab ? "kept" : "hidden"}`, async ({ page }) => {
    await mockAdvisor(page, { "GET /proposals": (r) => json(r, status, { detail: "nope" }) });
    await openPlan(page);
    const off = page.getByTestId("advisor-off");
    await expect(off).toBeVisible();
    await expect(off).toHaveAttribute("data-advisor-state", state);
    await expect(off).toContainText("How to turn it on");
    await expect(panel(page)).toHaveCount(0);
    await expect(page.getByRole("main").getByText("Advisor", { exact: true })).toHaveCount(0);
    await expect(page.getByRole("navigation", { name: "Main" }).first().getByRole("link", { name: "Advisor" })).toHaveCount(tab);
  });
}

test("hidden when the network fails: the card offers Try again, the tab stays", async ({ page }) => {
  await mockAdvisor(page, { "GET /proposals": (r) => r.abort("failed") });
  await openPlan(page);
  await expect(page.getByTestId("advisor-off")).toHaveAttribute("data-advisor-state", "unknown");
  await expect(page.getByTestId("advisor-off").getByRole("button", { name: "Try again" })).toBeVisible();
  await expect(panel(page)).toHaveCount(0);
  await expect(page.getByRole("navigation", { name: "Main" }).first().getByRole("link", { name: "Advisor" })).toHaveCount(1);
});

test("ask, answer rendered safely, filtered note, proposals refreshed, chips fill without sending", async ({ page }) => {
  const seen = await mockAdvisor(page);
  await openPlan(page);
  await expect(panel(page)).toBeVisible();
  await expect(panel(page).getByText("2 waiting")).toBeVisible();
  await expect(panel(page).getByText("Call the electrician")).toBeVisible();
  await expect(panel(page).getByText("Why: It blocks the router work")).toBeVisible();

  await panel(page).getByRole("button", { name: "Review my week" }).click();
  await expect(panel(page).getByLabel("Ask the advisor")).toHaveValue("Review my week");
  expect(seen.asks).toEqual([]);

  await panel(page).getByLabel("Ask the advisor").press("Control+Enter");
  const convo = panel(page).getByRole("list", { name: "Conversation" });
  await expect(convo.getByRole("strong")).toHaveText("three");
  await expect(convo.getByRole("heading", { name: "Week" })).toHaveCount(0); // headings render as styled paragraphs, not h-tags
  await expect(convo.getByText("1 passage")).toHaveCount(0);
  await expect(convo.getByText("2 passages removed: quotes and references are shown only from the verified set")).toBeVisible();
  await expect(convo.getByText("<script>window.__xss=1</script>", { exact: false })).toBeVisible(); // shown as text
  expect(await page.evaluate(() => (window as unknown as { __xss?: number }).__xss)).toBeUndefined();
  await expect(convo.getByRole("link", { name: "ok" })).toHaveAttribute("href", "https://example.com");
  await expect(convo.getByRole("link", { name: "bad" })).toHaveCount(0);
  expect(seen.asks).toEqual(["Review my week"]);
  await page.screenshot({ path: `${OUT}/advisor-panel.png`, fullPage: false });
});

test("ask errors: 429, 504, 502 each read clearly", async ({ page }) => {
  let status = 429;
  await mockAdvisor(page, { "POST /ask": (r) => json(r, status, { detail: "x" }) });
  await openPlan(page);
  const box = panel(page).getByLabel("Ask the advisor");
  const send = panel(page).getByRole("button", { name: "Send" });
  await box.fill("one"); await send.click();
  await expect(panel(page).getByRole("alert")).toContainText("hourly limit");
  status = 504;
  await box.fill("two"); await send.click();
  await expect(panel(page).getByRole("alert").first()).toContainText("too long");
  await expect(panel(page).getByRole("alert").first()).toContainText("narrower");
  status = 502;
  await box.fill("three"); await send.click();
  await expect(panel(page).getByRole("alert").first()).toContainText("Try again in a minute");
  status = 503;
  await box.fill("four"); await send.click();
  await expect(panel(page).getByRole("alert").first()).toContainText("Something went wrong");
  status = 403;
  await box.fill("five"); await send.click();
  await expect(panel(page).getByRole("alert").first()).toHaveText("The advisor is switched off right now.");
});

test("approve reloads the plan and moves the proposal to decisions; reject does not reload", async ({ page }) => {
  const seen = await mockAdvisor(page);
  await openPlan(page);
  await expect(panel(page).getByText("2 waiting")).toBeVisible();
  await expect(panel(page).getByRole("button", { name: "Approve: Call the electrician" })).toBeVisible();
  const before = seen.pipelinesLoads;
  expect(seen.proposalGets).toBe(1); // the probe, once
  await panel(page).getByRole("button", { name: /^Approve/ }).first().click();
  await expect(panel(page).getByText("1 waiting")).toBeVisible();
  expect(seen.decisions).toEqual(["approve 1"]);
  await expect.poll(() => seen.proposalGets).toBe(2); // refreshed by the same call, not a new probe on a remounted panel
  await expect.poll(() => seen.pipelinesLoads).toBeGreaterThan(before);
  const after = seen.pipelinesLoads;
  await panel(page).getByRole("button", { name: /^Reject/ }).click();
  await expect(panel(page).getByText(/^nothing waiting · /)).toBeVisible();
  expect(seen.decisions).toEqual(["approve 1", "reject 2"]);
  await page.waitForTimeout(500);
  expect(seen.pipelinesLoads).toBe(after);
  await panel(page).getByText(/Recent decisions · 3/).click();
  await expect(panel(page).getByText("approved", { exact: true })).toBeVisible();
});

test("approve refusals show the server's detail: 422 stays pending, stale 409 explains", async ({ page }) => {
  let refuse: { status: number; detail: string } = { status: 422, detail: "item not found" };
  await mockAdvisor(page, { "POST /proposals/1/approve": (r) => json(r, refuse.status, { detail: refuse.detail }) });
  await openPlan(page);
  await panel(page).getByRole("button", { name: /^Approve/ }).first().click();
  await expect(panel(page).getByRole("alert")).toContainText("item not found");
  await expect(panel(page).getByRole("alert")).toContainText("still waiting");
  await expect(panel(page).getByText("2 waiting")).toBeVisible();
  refuse = { status: 409, detail: "stale: the item moved" };
  await panel(page).getByRole("button", { name: /^Approve/ }).first().click();
  await expect(panel(page).getByRole("alert")).toContainText("the item moved");
  await expect(panel(page).getByRole("alert")).toContainText("not applied");
});

test("collapsed state is remembered", async ({ page }) => {
  await mockAdvisor(page);
  await openPlan(page);
  const toggle = panel(page).getByRole("button", { name: /Advisor/ });
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
  await toggle.click();
  await expect(panel(page).getByLabel("Ask the advisor")).toHaveCount(0);
  await page.reload();
  await expect(panel(page).getByRole("button", { name: /Advisor/ })).toHaveAttribute("aria-expanded", "false");
  await expect(panel(page).getByLabel("Ask the advisor")).toHaveCount(0);
});

test("one ask at a time: Send is disabled in flight and a second Ctrl+Enter sends nothing", async ({ page }) => {
  let release: () => void = () => undefined;
  const gate = new Promise<void>((r) => { release = r; });
  let asks = 0;
  await mockAdvisor(page, { "POST /ask": async (r) => { asks++; await gate; await json(r, 200, { answer: "done", proposals_pending: 0, filtered: false, removed: 0 }); } });
  await openPlan(page);
  const box = panel(page).getByLabel("Ask the advisor");
  await box.fill("first");
  await box.press("Control+Enter");
  await expect(panel(page).getByRole("status")).toContainText("Thinking");
  await expect(panel(page).getByRole("button", { name: "Send" })).toBeDisabled();
  await box.fill("second");
  await box.press("Control+Enter");
  await page.waitForTimeout(300);
  expect(asks).toBe(1);
  release();
  await expect(panel(page).getByText("done", { exact: true })).toBeVisible();
});

test("leaving the page aborts an ask in flight", async ({ page }) => {
  let aborted = false;
  page.on("requestfailed", (r) => { if (r.url().includes("/advisor/ask")) aborted = true; });
  await mockAdvisor(page, { "POST /ask": async () => { await new Promise(() => undefined); } });
  await openPlan(page);
  await panel(page).getByLabel("Ask the advisor").fill("slow");
  await panel(page).getByRole("button", { name: "Send" }).click();
  await expect(panel(page).getByRole("status")).toBeVisible();
  await page.getByRole("link", { name: "Focus" }).first().click();
  await expect.poll(() => aborted).toBe(true);
});

test("model type selector defaults to Auto, persists selection, sends model in POST /ask, and shows served/fallback tag", async ({ page }) => {
  const bodies: { question: string; model?: string }[] = [];
  let reply: { answer: string; proposals_pending: number; filtered: boolean; removed: number; model?: string | null; switched?: boolean } = {
    answer: "Deep analysis complete.",
    proposals_pending: 0,
    filtered: false,
    removed: 0,
    model: "ag:neon-high",
    switched: false,
  };
  await mockAdvisor(page, {
    "POST /ask": (route) => {
      bodies.push(route.request().postDataJSON() as { question: string; model?: string });
      return json(route, 200, reply);
    },
  });
  await openPlan(page);

  const select = panel(page).getByLabel("Model type");
  await expect(select).toBeVisible();
  await expect(select).toHaveValue("auto");

  await select.selectOption("deep");
  await expect(select).toHaveValue("deep");
  await page.reload();
  await expect(panel(page).getByLabel("Model type")).toHaveValue("deep");

  await panel(page).getByLabel("Ask the advisor").fill("Audit my quarter");
  await panel(page).getByRole("button", { name: "Send" }).click();
  await expect(panel(page).getByText("Deep analysis complete.")).toBeVisible();
  await expect(panel(page).getByTestId("advisor-model-tag").first()).toHaveText("Deep · Gemini 4 Neon (High)");
  expect(bodies[0]).toEqual({ question: "Audit my quarter", model: "deep" });

  // Switched fallback renders "Fallback · <model>"
  reply = {
    answer: "Answered via fallback.",
    proposals_pending: 0,
    filtered: false,
    removed: 0,
    model: "claude:sonnet",
    switched: true,
  };
  await panel(page).getByLabel("Ask the advisor").fill("Second question");
  await panel(page).getByRole("button", { name: "Send" }).click();
  await expect(panel(page).getByText("Answered via fallback.")).toBeVisible();
  await expect(panel(page).getByTestId("advisor-model-tag").first()).toHaveText("Fallback · Claude Sonnet 5.5");

  // Negative control: bogus localStorage value falls back to "auto" and omitted model renders no tag
  await page.evaluate(() => localStorage.setItem("niyyah.advisor.model", "invalid-model-xyz"));
  await page.reload();
  await expect(panel(page).getByLabel("Model type")).toHaveValue("auto");
  reply = { answer: "Legacy answer.", proposals_pending: 0, filtered: false, removed: 0 };
  await panel(page).getByLabel("Ask the advisor").fill("Legacy check");
  await panel(page).getByRole("button", { name: "Send" }).click();
  await expect(panel(page).getByText("Legacy answer.")).toBeVisible();
  await expect(panel(page).getByTestId("advisor-model-tag")).toHaveCount(0);
  expect(bodies[2]).toEqual({ question: "Legacy check", model: "auto" });
});
