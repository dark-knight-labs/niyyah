import { expect, test } from "@playwright/test";

/** Overview's "This week" rail, Progress without a schedule, and the saved theme. Cleans up what it makes. */
const API = process.env.E2E_API_URL ?? "http://localhost:8017";
const EMAIL = process.env.E2E_EMAIL ?? "e2e@niyyah.app";
const PASSWORD = process.env.E2E_PASSWORD ?? "e2e-pass-123";

let tokens: { access_token: string; refresh_token: string } | null = null;
const errors: string[] = [];
test.beforeEach(async ({ context, request, page }) => {
  errors.length = 0;
  page.on("console", (m) => { if (m.type() === "error" && !m.text().includes("404")) errors.push(m.text()); });  // the stubbed /schedule 404 is logged by the browser
  page.on("pageerror", (e) => errors.push(String(e)));
  if (!tokens) { const r = await request.post(`${API}/api/v1/auth/login`, { data: { email: EMAIL, password: PASSWORD } }); expect(r.ok()).toBeTruthy(); tokens = await r.json(); }
  await context.addInitScript((t) => { localStorage.setItem("access_token", t.access_token); localStorage.setItem("refresh_token", t.refresh_token); localStorage.setItem("niy-plan-view", "cards"); }, tokens!);
});
test.afterEach(() => { expect(errors, "browser console errors").toEqual([]); });

const headers = () => ({ Authorization: `Bearer ${tokens!.access_token}` });

test("Progress opens for an account with no schedule: its zone and Sunday, no blank page", async ({ page }) => {
  await page.route("**/api/v1/vault/schedule", (r) => r.fulfill({ status: 404, contentType: "application/json", body: JSON.stringify({ detail: "No schedule yet" }) }));
  await page.goto("/progress");
  await expect(page.getByRole("region", { name: "Weekly report" })).toBeVisible();
  await expect(page.getByText("Could not load")).toHaveCount(0);
});

test("This week: edit the week goal, tick a Now item done, inspect an undated item", async ({ page, request }) => {
  const key = Date.now().toString(36);
  const text = `Rail item ${key}`;
  const before = (await (await request.get(`${API}/api/v1/vault/objectives`, { headers: headers() })).json()).items.find((i: { stream: string }) => i.stream === "studio");
  const goal = `Rail goal ${key}`;
  expect((await request.put(`${API}/api/v1/vault/objectives`, { headers: headers(), data: { stream: "studio", text: goal, done: false } })).ok()).toBeTruthy();
  expect((await request.post(`${API}/api/v1/vault/pipeline/studio/items`, { headers: headers(), data: { texts: [text], lane: "now" } })).ok()).toBeTruthy();

  await page.goto("/");
  const agenda = page.getByRole("region", { name: "Weekly agenda" });
  await expect(agenda).toBeVisible();
  // The week goal edits in place.
  await agenda.getByRole("button", { name: `Edit: ${goal}` }).click();
  await agenda.getByRole("textbox", { name: "Edit text" }).fill(`${goal} edited`);
  await agenda.getByRole("textbox", { name: "Edit text" }).press("Enter");
  await expect(agenda.getByRole("button", { name: `Edit: ${goal} edited` })).toBeVisible();
  // Inspect an undated Now item from its product group, then complete it.
  await agenda.getByRole("button", { name: `Actions: ${text}` }).click();
  await page.getByRole("menuitem", { name: "Inspect" }).click();
  await expect(page.getByTestId("item-inspector-popover")).toContainText("Unscheduled");
  await page.getByRole("button", { name: "Close details" }).click();
  await agenda.getByRole("checkbox", { name: `Done: ${text}` }).click();
  await expect(agenda.getByRole("checkbox", { name: `Done: ${text}` })).toBeChecked();

  const pipes = await (await request.get(`${API}/api/v1/vault/pipelines`, { headers: headers() })).json();
  const item = pipes.streams.find((s: { stream: string }) => s.stream === "studio").items.find((i: { text: string }) => i.text === text);
  expect(item.lane).toBe("done");
  // Put things back.
  await request.post(`${API}/api/v1/vault/pipeline/remove`, { headers: headers(), data: { stream: "studio", line: item.line, hash: item.hash } });
  await request.put(`${API}/api/v1/vault/objectives`, { headers: headers(), data: { stream: "studio", text: before?.text ?? "", done: before?.done ?? false } });
});

test("a saved theme opens in itself on the next load: dark and system-dark never flash light, light under a dark OS stays light", async ({ page, request }) => {
  const seen: string[] = [];
  await page.exposeFunction("themeSeen", (t: string) => seen.push(t));
  await page.addInitScript(() => new MutationObserver(() => (window as unknown as { themeSeen: (t: string) => void }).themeSeen(document.documentElement.getAttribute("data-theme") ?? ""))
    .observe(document, { attributes: true, subtree: true, attributeFilter: ["data-theme"] }));
  try {
    for (const [saved, os, shown] of [["light", "dark", "light"], ["system", "dark", "dark"], ["system", "light", "light"], ["dark", "light", "dark"], ["dark", "dark", "dark"]] as const) {
      await page.emulateMedia({ colorScheme: os });
      expect((await request.patch(`${API}/api/v1/settings`, { headers: headers(), data: { theme: saved } })).ok()).toBeTruthy();
      await page.goto("/plan");                                   // the first load on a device reads /settings and remembers the choice
      await expect(page.locator("html")).toHaveAttribute("data-theme", shown);
      await expect.poll(() => page.evaluate(() => localStorage.getItem("niy-theme"))).toBe(saved);
      seen.length = 0;
      await page.reload();                                        // the next load opens in it before /settings answers
      await expect(page.locator("html")).toHaveAttribute("data-theme", shown);
      expect(seen.length, "the theme is set before first paint").toBeGreaterThan(0);
      expect(seen, `saved ${saved} under a ${os} OS opens in ${shown} with no flash`).toEqual(seen.map(() => shown));
    }
  } finally {
    await request.patch(`${API}/api/v1/settings`, { headers: headers(), data: { theme: "system" } });
  }
});
