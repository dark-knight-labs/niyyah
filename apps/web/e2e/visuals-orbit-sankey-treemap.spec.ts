import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { expect, test, type Locator } from "@playwright/test";

const api = (process.env.E2E_API_URL ?? "http://localhost:8017") + "/api/v1";
const EMAIL = process.env.E2E_EMAIL ?? "e2e@niyyah.app";
const PASSWORD = process.env.E2E_PASSWORD ?? "e2e-pass-123";
let session: { access_token: string; refresh_token: string };
const errors: string[] = [];

/** The Orbit finder (B-166): type in the search pill, then the node is an option of the "Orbit nodes" list. */
async function nodeOption(scope: Locator, label: string) {
  await scope.getByLabel("Find a node").fill(label);
  return scope.getByRole("listbox", { name: "Orbit nodes" }).getByRole("option", { name: label, exact: true });
}
async function pickNode(scope: Locator, label: string) {
  await (await nodeOption(scope, label)).click();
}

async function shot(lens: Locator, name: string) {
  const directory = process.env.B165_SHOTS?.trim();
  if (!directory) return;
  await mkdir(directory, { recursive: true });
  await lens.screenshot({ path: join(directory, "b165-i3-" + name + ".png") });
}

test.beforeEach(async ({ context, page, request }) => {
  errors.length = 0;
  page.on("console", (m) => {
    if (m.type() === "error") errors.push(m.text());
  });
  page.on("pageerror", (e) => errors.push(e.message));
  await page.route("**/api/v1/advisor/**", (route) => route.fulfill({ json: [] }));
  if (!session) {
    const login = await request.post(api + "/auth/login", {
      data: { email: EMAIL, password: PASSWORD },
    });
    expect(login.ok()).toBe(true);
    session = await login.json();
  }
  await context.addInitScript((s) => {
    localStorage.setItem("access_token", s.access_token);
    localStorage.setItem("refresh_token", s.refresh_token);
    localStorage.setItem("niy-plan-view", "cards");   // the stream cards (the Matrix default has its own spec)
    localStorage.setItem("niy-desk-mode", "focus");
  }, session);
});
test.afterEach(() => expect(errors).toEqual([]));

for (const [skin, theme] of [
  ["damex", "light"],
  ["damex", "dark"],
  ["paper", "light"],
]) {
  test("Desk Orbit paints, inspects and filters · " + skin + " " + theme, async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "reduce", colorScheme: theme === "dark" ? "dark" : "light" });
    await page.goto("/?skin=" + skin);
    await expect(page.locator("[data-orbit-trigger]")).toBeVisible();
    await page.evaluate((t) => document.documentElement.setAttribute("data-theme", t), theme);
    await page.keyboard.press("o");
    const dialog = page.getByRole("dialog", { name: "Niyyah Orbit" }),
      canvas = dialog.locator("canvas");
    await expect(canvas).toHaveAttribute("data-frames", /^[1-9]/);
    expect(
      await canvas.evaluate((el) => {
        const c = el.getContext("2d")!,
          bytes = c.getImageData(0, 0, el.width, el.height).data;
        for (let i = 4; i < bytes.length; i += 4) if (bytes[i] !== bytes[0]) return true;
        return false;
      }),
    ).toBe(true);
    const box = (await canvas.boundingBox())!;
    await canvas.click({ position: { x: box.width / 2, y: box.height / 2 } });
    await expect(dialog.getByLabel("Orbit inspector").getByText("sun", { exact: true })).toBeVisible();
    await pickNode(dialog, "Studio");
    await expect(dialog.getByRole("heading", { name: "Studio", exact: true })).toBeVisible();
    await expect(canvas).toHaveAttribute("data-animating", "false");
    const count = await canvas.getAttribute("data-frames");
    const scheduled = await page.evaluate(async () => {
      let calls = 0;
      const raf = window.requestAnimationFrame;
      window.requestAnimationFrame = (cb) => {
        calls++;
        return raf.call(window, cb);
      };
      try {
        await new Promise((resolve) => setTimeout(resolve, 180));
        return calls;
      } finally {
        window.requestAnimationFrame = raf;
      }
    });
    expect(scheduled).toBe(0);
    expect(await canvas.getAttribute("data-frames")).toBe(count);
    if (skin === "damex") await shot(dialog, "orbit-" + theme);
    await dialog.getByRole("link", { name: "Filter Plan to @studio" }).click();
    await expect(page.getByLabel("Block", { exact: true }).first()).toHaveValue("studio");
  });
}

for (const width of [1440, 390])
  test("Visuals Studio switches all four lenses at " + width, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.goto("/progress?skin=damex");
    const picker = page.getByRole("group", { name: "Visuals Studio" });
    for (const name of ["3D Orbit", "Attention Flow", "Backlog Treemap", "Rhythm"]) {
      await picker.getByRole("button", { name, exact: true }).click();
      if (name === "Rhythm") await expect(page.locator("[data-visual-lens]")).toHaveCount(0);
      else {
        const panel = page.locator(".vis-panel");
        await expect(panel.getByRole("heading", { name: name === "3D Orbit" ? "Niyyah Orbit" : name })).toBeVisible();
        if (name === "Attention Flow") {
          const ribbon = panel.locator("path[role=button]").first();
          await ribbon.focus();
          await ribbon.press("Enter");
          await expect(panel.getByRole("button", { name: "Show all" })).toBeVisible();
          if (width === 1440) await shot(panel, "sankey");
        }
        if (name === "Backlog Treemap" && width === 1440) await shot(panel, "treemap");
      }
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    }
  });

test("Plan treemap drills to a task, archives and undoes, then returns to Cards", async ({ page, request }) => {
  const headers = { Authorization: "Bearer " + session.access_token };
  const r = await request.post(api + "/vault/items", {
    headers,
    data: { stream: "studio", lane: "next", text: "Treemap archive proof" },
  });
  expect(r.ok(), await r.text()).toBe(true);
  const { id } = await r.json();
  try {
    await page.goto("/plan");
    const picker = page.getByRole("group", { name: "Plan lens" });
    await picker.getByRole("button", { name: "Orbit", exact: true }).click();
    await expect(page.getByRole("heading", { name: "Niyyah Orbit" })).toBeVisible();
    await picker.getByRole("button", { name: "Treemap" }).click();
    const map = page.locator(".vis-panel");
    // the stream card carries product/lane micro-tiles: open it by its header strip (top left), then drill as before
    await map.getByRole("button", { name: /^Studio · / }).click({ position: { x: 12, y: 10 } });
    for (const name of ["Next", "Treemap archive proof"])
      await map.getByRole("button", { name: new RegExp("^" + name + " · ") }).click();
    await expect(map.getByRole("navigation", { name: "Backlog breadcrumb" })).toHaveText(/All.*Studio.*Next/);
    await expect(map.getByRole("heading", { name: "Treemap archive proof" })).toBeVisible();
    await map.getByRole("button", { name: "Archive", exact: true }).click();
    await expect(page.getByTestId("undo-toast")).toContainText("Archived");
    await expect(map.getByRole("button", { name: /^Treemap archive proof ·/ })).toHaveCount(0);
    await page.keyboard.press("Control+z");
    await expect(map.getByLabel("Explore backlog").locator("option", { hasText: "Treemap archive proof" })).toHaveCount(1);
    await map.getByRole("button", { name: "All", exact: true }).click();
    await picker.getByRole("button", { name: "Cards", exact: true }).click();
    await expect(page.getByTestId("plan-streams")).toBeVisible();
  } finally {
    await request.delete(api + "/vault/items/" + id, { headers });
  }
});

test("Cold stream quick commitment appears on Desk and feeds the stream on completion", async ({ page, request }) => {
  const headers = { Authorization: "Bearer " + session.access_token },
    stream = "orbit-proof-" + Date.now().toString(36); // a fresh slug: re-runs against one DB never collide
  const created = await request.post(api + "/vault/quarter/stream", {
    headers,
    data: { stream, name: "Field notes", color: "teal" },
  });
  expect(created.ok(), await created.text()).toBe(true);
  const title = "Record the next observation";
  let taskId: number | undefined;
  try {
    await page.goto("/");
    await page.locator("[data-orbit-trigger]").click();
    const panel = page.locator(".vis-dialog");
    await pickNode(panel, "Field notes");
    await panel.getByLabel("Add 1 task today", { exact: false }).fill(title);
    await panel.getByRole("button", { name: "Add to Today", exact: true }).click();
    await expect(await nodeOption(panel, title)).toHaveCount(1);
    const data = await (await request.get(api + "/vault/visuals", { headers })).json();
    const task = data.items.find((i: { title: string }) => i.title === title);
    expect(task).toMatchObject({ stream, scheduled_on: data.today });
    taskId = task.id;
    await pickNode(panel, title);
    await panel.getByRole("button", { name: "Mark done" }).click();
    await expect(await nodeOption(panel, title)).toHaveCount(0);
    await pickNode(panel, "Field notes");
    await expect(panel.getByLabel("Orbit inspector")).toContainText("Active stream");
    await expect(panel.getByLabel("Orbit inspector")).toContainText("1 win in 14 days");
  } finally {
    if (taskId !== undefined) await request.delete(api + "/vault/items/" + taskId, { headers });
    await request.put(api + "/vault/quarter/stream", { headers, data: { stream, status: "archived" } });
  }
});
