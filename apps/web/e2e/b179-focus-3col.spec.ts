import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { expect, test, type Locator, type Page } from "@playwright/test";

const api = `${process.env.E2E_API_URL ?? "http://localhost:8119"}/api/v1`;
const shots = process.env.B179_SHOTS;
const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Dhaka" }).format(new Date());

async function fits(page: Page, panes: Locator[]) {
  const width = page.viewportSize()!.width;
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
  let right = 0;
  for (const pane of panes) {
    await expect(pane).toBeVisible();
    const box = (await pane.boundingBox())!;
    expect(box.x).toBeGreaterThanOrEqual(right);
    right = box.x + box.width;
    expect(right).toBeLessThanOrEqual(width);
  }
}

async function screenshot(page: Page, name: string) {
  if (!shots) return;
  await mkdir(shots, { recursive: true });
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.screenshot({ path: join(shots, name), animations: "disabled" });
}

test("weekly product task timeboxes into both clocks, calendar edits flow back, and all three panes fit", async ({ page, context, request }) => {
  const login = await request.post(`${api}/auth/login`, { data: { email: process.env.E2E_EMAIL ?? "e2e@niyyah.app", password: process.env.E2E_PASSWORD ?? "e2e-pass-123" } });
  expect(login.ok()).toBe(true);
  const tokens = await login.json();
  const headers = { Authorization: `Bearer ${tokens.access_token}` };
  await context.addInitScript(t => { localStorage.setItem("access_token", t.access_token); localStorage.setItem("refresh_token", t.refresh_token); }, tokens);
  const v = `${api}/vault`;
  const { week } = await (await request.get(`${v}/weekly-log`, { headers })).json();
  const name = "Release desk";
  const existing = (await (await request.get(`${v}/products?block=studio`, { headers })).json()).products.find((p: { name: string }) => p.name === name);
  const product = existing ? null : await request.post(`${v}/products`, { headers, data: { block: "studio", name } });
  if (product) expect(product.ok(), await product.text()).toBe(true);
  const { id: productId, slug } = existing ?? (await product!.json()).products.find((p: { name: string }) => p.name === name);
  const ids: number[] = [];
  const add = async (data: Record<string, unknown>) => {
    const r = await request.post(`${v}/items`, { headers, data });
    expect(r.ok(), await r.text()).toBe(true);
    const { id } = await r.json();
    ids.push(id);
    return id;
  };
  const errors: string[] = [];
  page.on("pageerror", e => errors.push(e.message));
  try {
    const title = "Review release checklist";
    const id = await add({ text: title, stream: "studio", products: [slug], est_minutes: 30, target_week: week });
    await add({ text: "Release walkthrough", stream: "studio", products: [slug], day: today, start_min: 630, end_min: 675 });
    await page.clock.setFixedTime(new Date(`${today}T09:05:00+06:00`));
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/");
    const desk = page.getByRole("region", { name: "Focus desk" });
    const agenda = page.getByRole("region", { name: "Weekly agenda" });
    const rail = page.getByRole("complementary", { name: "Today's clock" });
    const schedule = page.getByRole("region", { name: "Today schedule" });
    const ring = rail.locator("[data-ring-preview]");
    const row = agenda.getByRole("region", { name: "Studio" }).locator(`[data-agenda-product="${slug}"] [data-desk-row="${id}"]`);
    const block = schedule.locator(`[data-item="t:${id}:${today}"]`);
    await expect(row).toBeVisible();
    await fits(page, [rail, agenda, schedule]);
    await expect(rail.getByTestId("focus-this-week")).toHaveCount(0);

    // B-183: middle column matches right schedule surface framing, top alignment, typography tokens, and root font-size scaling.
    const deskBox = (await desk.boundingBox())!;
    const schedBox = (await schedule.boundingBox())!;
    expect(Math.abs(deskBox.y - schedBox.y)).toBeLessThanOrEqual(2);
    const alignment = await page.evaluate(() => {
      const mid = document.querySelector<HTMLElement>("[aria-label='Focus desk']")!;
      const right = document.querySelector<HTMLElement>("[aria-label='Today schedule']")!;
      const midTitle = mid.querySelector("h1")!;
      const rightTitle = right.querySelector("header p")!;
      const weeklyTitle = mid.querySelector("[aria-label='Weekly agenda'] h2")!;
      const ms = getComputedStyle(mid);
      const rs = getComputedStyle(right);
      const mts = getComputedStyle(midTitle);
      const rts = getComputedStyle(rightTitle);
      const wts = getComputedStyle(weeklyTitle);
      const beforeMid = parseFloat(mts.fontSize);
      const beforeRight = parseFloat(rts.fontSize);
      document.documentElement.style.fontSize = "18px";
      const afterMid = parseFloat(getComputedStyle(midTitle).fontSize);
      const afterRight = parseFloat(getComputedStyle(rightTitle).fontSize);
      document.documentElement.style.fontSize = "";
      return {
        midBg: ms.backgroundColor,
        rightBg: rs.backgroundColor,
        midBorder: ms.borderTopColor,
        rightBorder: rs.borderTopColor,
        midFont: mts.fontFamily,
        rightFont: rts.fontFamily,
        beforeMid,
        beforeRight,
        afterMid,
        afterRight,
        weeklySize: parseFloat(wts.fontSize),
      };
    });
    expect(alignment.midBg).toBe(alignment.rightBg);
    expect(alignment.midBorder).toBe(alignment.rightBorder);
    expect(alignment.midFont).toBe(alignment.rightFont);
    expect(alignment.beforeMid).toBe(alignment.beforeRight);
    expect(alignment.afterMid).toBeGreaterThan(alignment.beforeMid);
    expect(alignment.afterMid).toBe(alignment.afterRight);
    expect(alignment.weeklySize).toBeLessThanOrEqual(14);
    const before = Number(await ring.getAttribute("data-events"));
    await row.getByText(title).click();
    await page.keyboard.press("Shift+T");
    await expect(page.getByTestId("undo-toast")).toContainText("Timeboxed");
    await expect(block).toContainText(title);
    await expect(ring).toHaveAttribute("data-events", String(before + 1));
    await page.keyboard.press("Control+z");
    await expect(block).toHaveCount(0);
    await expect(ring).toHaveAttribute("data-events", String(before));
    await row.getByRole("button", { name: `Timebox: ${title}` }).click();
    await expect(block).toBeVisible();
    await block.click();
    const panel = page.getByTestId("item-inspector-popover");
    await panel.getByRole("group", { name: "Status" }).getByRole("button", { name: "Done" }).click();
    await expect(row).toHaveAttribute("data-status", "done");
    await expect(ring).toHaveAttribute("data-events", String(before));
    await panel.getByRole("button", { name: "Close details" }).click();
    await page.keyboard.press("Control+z");
    await expect(row).toHaveAttribute("data-status", "open");
    await expect(ring).toHaveAttribute("data-events", String(before + 1));
    await page.mouse.move(1, 1);
    await page.keyboard.press("Escape");
    for (const theme of ["light", "dark"] as const) {
      await page.emulateMedia({ colorScheme: theme });
      await page.evaluate(t => document.documentElement.setAttribute("data-theme", t), theme);
      await screenshot(page, `focus-3col-${theme}-1440.png`);
    }
    const panes = page.getByRole("navigation", { name: "Focus panes" });
    for (const width of [1024, 390]) {
      await page.setViewportSize({ width, height: 844 });
      await fits(page, width === 1024 ? [rail, agenda] : [agenda]);
      await expect(schedule).toBeHidden();
      await panes.getByRole("button", { name: "Schedule" }).click();
      await fits(page, width === 1024 ? [rail, schedule] : [schedule]);
      await expect(agenda).toBeHidden();
      await expect(block).toBeVisible();
      if (width === 390) {
        await panes.getByRole("button", { name: "Ring" }).click();
        await fits(page, [rail]);
        await expect(ring).toBeVisible();
      }
      await panes.getByRole("button", { name: "Agenda" }).click();
    }
    await page.evaluate(() => document.documentElement.setAttribute("data-theme", "light"));
    await screenshot(page, "focus-3col-mobile-390.png");
    expect(errors).toEqual([]);
  } finally {
    for (const id of ids) await request.delete(`${v}/items/${id}`, { headers });
    if (!existing) await request.delete(`${v}/products/${productId}`, { headers });
  }
});
