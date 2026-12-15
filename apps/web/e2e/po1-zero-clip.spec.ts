/**
 * PO-1 zero-clip pass in a browser against the real seeded API (run.sh): no text the user needs is cut at 390, 1024 or 1440.
 * The Matrix's Now and Next titles keep their width (the row actions float above the row, they take none), the Plan header's Label and
 * Stream selects fit their value as drawn (uppercase, tracking and the arrow), the Small Domino rows stay inside the banner,
 * and the phone tab bar keeps each label inside its own tab.
 */
import { expect, test, type APIRequestContext, type Locator, type Page } from "@playwright/test";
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

/** PO-8: the tabs this server shows; Advisor only when the advisor plugin is installed. */
async function mainTabCount(request: APIRequestContext): Promise<number> {
  const r = await request.get(`${API}/plugins`, { headers: headers() });
  const advisor = r.ok() && ((await r.json()) as { name: string }[]).some((p) => p.name === "advisor");
  return advisor ? 8 : 7;
}

type Item = { line: number; hash: string; text: string; lane: string; focus: string | null };
async function studioItems(request: APIRequestContext): Promise<Item[]> {
  const r = await request.get(`${V}/pipelines`, { headers: headers() });
  expect(r.ok()).toBe(true);
  return ((await r.json()).streams as { stream: string; items: Item[] }[]).find((s) => s.stream === "studio")!.items;
}

/** The overflow of an element's text box: > 0 when the drawn text is cut (by width or by its line clamp). */
const clipped = (el: Locator) => el.evaluate((n) => Math.max(n.scrollWidth - n.clientWidth, n.scrollHeight - n.clientHeight - 1));

/** How much wider a select must be to show its value as drawn: text with its transform and tracking, the padding, the arrow. */
async function selectShortfall(sel: Locator): Promise<number> {
  return sel.evaluate((el: HTMLSelectElement) => {
    const cs = getComputedStyle(el);
    const probe = document.createElement("span");
    for (const p of ["fontFamily", "fontSize", "fontWeight", "fontStyle", "letterSpacing", "textTransform", "fontFeatureSettings"] as const) probe.style[p] = cs[p];
    probe.style.whiteSpace = "pre";
    probe.style.position = "absolute";
    probe.style.visibility = "hidden";
    probe.textContent = el.selectedOptions[0].textContent ?? "";
    document.body.append(probe);
    const text = probe.getBoundingClientRect().width;
    probe.remove();
    const ARROW = 14;   // the native arrow box Chromium draws inside the padding-right edge
    const need = text + parseFloat(cs.paddingLeft) + parseFloat(cs.paddingRight) + parseFloat(cs.borderLeftWidth) + parseFloat(cs.borderRightWidth) + ARROW;
    return need - el.getBoundingClientRect().width;
  });
}

const overflow = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

test("Matrix Now and Next titles are not cut at 1024 or 1440; the row actions float above them and stay reachable", async ({ page, request }) => {
  // Realistic titles (before PO-1 a 15-character Now title already read "Wire…" at 1024px); a 2-line clamp is the limit.
  const id = Date.now().toString(36).slice(-4);
  const nowText = `Write copy for 20 SKUs ${id}`;
  const nextText = `Payment gateway sandbox ${id}`;
  for (const [text, lane] of [[nowText, "now"], [nextText, "next"]] as const) {
    const r = await request.post(`${V}/pipeline/studio/items`, { headers: headers(), data: { texts: [text], lane } });
    expect(r.ok(), await r.text()).toBe(true);
  }
  try {
    for (const width of [1024, 1440]) {
      await page.setViewportSize({ width, height: 900 });
      await page.goto("/plan");
      await expect(page.getByTestId("plan-matrix")).toBeVisible();
      for (const [text, col] of [[nowText, "now"], [nextText, "next"]] as const) {
        // B-178: behind the active station the item may wait in the collapsed Pipeline
        const row = await showTask(page.locator(`[data-col="${col}"]`), text);
        await expect(row).toBeVisible();
        const title = row.getByRole("button", { name: text, exact: true });
        expect(await clipped(title), `${col} title cut at ${width}px`).toBeLessThanOrEqual(0);
        // The actions take no width from the title: the title spans the row up to the cell's + gutter.
        const [t, r] = [await title.boundingBox(), await row.boundingBox()];
        expect(r!.x + r!.width - (t!.x + t!.width), `${col} title width at ${width}px`).toBeLessThan(24);
        // Hidden until hover or focus, then on top and clickable.
        const action = row.getByRole("button", { name: col === "now" ? `Back to Next: ${text}` : `To Now: ${text}` });
        const bar = action.locator("xpath=..");
        await expect(bar).toHaveCSS("opacity", "0");
        await row.hover();
        await expect(bar).toHaveCSS("opacity", "1");
        // The bar never covers the title: the title's own centre still takes the click.
        const hit = await title.evaluate((el) => { const b = el.getBoundingClientRect(); const x = document.elementFromPoint(b.x + b.width / 2, b.y + b.height / 2); return !!x && el.contains(x); });
        expect(hit, `${col} title covered by its actions at ${width}px`).toBe(true);
        await page.mouse.move(0, 0);
        await expect(bar).toHaveCSS("opacity", "0");
        await title.focus();
        await page.keyboard.press("Tab");                      // keyboard focus on the first action keeps the bar up
        await expect(bar).toHaveCSS("opacity", "1");
        await page.keyboard.press("Shift+Tab");
        await title.blur();
      }
      expect(await overflow(page)).toBeLessThanOrEqual(0);
    }
    // Touch widths keep the actions visible in the row.
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/plan");
    const row = await showTask(page.locator('[data-col="now"]'), nowText);
    await expect(row.getByRole("button", { name: `Back to Next: ${nowText}` }).locator("xpath=..")).toHaveCSS("opacity", "1");
    expect(await clipped(row.getByRole("button", { name: nowText, exact: true })), "now title cut at 390px").toBeLessThanOrEqual(0);
  } finally {
    for (const it of (await studioItems(request)).filter((i) => i.text === nowText || i.text === nextText)) {
      await request.post(`${V}/pipeline/remove`, { headers: headers(), data: { stream: "studio", line: it.line, hash: it.hash } });
    }
  }
});

for (const width of [768, 1024, 1280, 1440]) {
  test(`Plan Label and Stream selects show their value as drawn at ${width}px (uppercase, tracking, arrow)`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.goto("/plan");
    await expect(page.getByTestId("plan-matrix")).toBeVisible();
    for (const name of ["Label", "Block"]) {
      const sel = page.locator(`select[aria-label="${name}"]`);
      await expect(sel).toBeVisible();
      expect(await selectShortfall(sel), `${name} select at ${width}px`).toBeLessThanOrEqual(0);
    }
    // The controls never squeeze the nav: the last tab and the controls do not overlap.
    const stash = page.getByRole("navigation", { name: "Main" }).first().getByRole("link", { name: "Stash" });
    if (await stash.isVisible()) {
      const [s, c] = [await stash.boundingBox(), await page.getByTestId("plan-controls").boundingBox()];
      if (c!.y < 44) expect(c!.x, "controls start after the nav").toBeGreaterThanOrEqual(s!.x + s!.width);
    }
    expect(await overflow(page)).toBeLessThanOrEqual(0);
  });
}

for (const width of [390, 1024, 1440]) {
  test(`Small Domino rows stay inside the banner at ${width}px`, async ({ page, request }) => {
    // Seed a long-titled domino so the test never depends on what earlier specs left; restore studio's domino and objective after.
    const text = `Ship the long overdue onboarding email sequence for the studio ${Date.now().toString(36).slice(-4)}`;
    const objs = await (await request.get(`${V}/objectives`, { headers: headers() })).json();
    const prevObj = (objs.items as { stream: string; text: string; done: boolean; checkpoint: string | null }[]).find((o) => o.stream === "studio");
    const prevFocus = (await studioItems(request)).find((i) => i.focus === objs.week);
    const add = await request.post(`${V}/pipeline/studio/items`, { headers: headers(), data: { texts: [text], lane: "now" } });
    expect(add.ok(), await add.text()).toBe(true);
    const mine = (await studioItems(request)).find((i) => i.text === text)!;
    const focus = await request.put(`${V}/pipeline/focus`, { headers: headers(), data: { stream: "studio", line: mine.line, hash: mine.hash } });
    expect(focus.ok(), await focus.text()).toBe(true);
    try {
      await page.setViewportSize({ width, height: 900 });
      await page.goto("/plan");
      const banner = page.getByTestId("one-thing-banner");
      await expect(banner.locator("[data-domino-pick]").filter({ hasText: text })).toBeVisible();
      const card = (await banner.getByRole("list", { name: "Small dominoes" }).boundingBox())!;
      for (const pick of await banner.locator("[data-domino-pick]").all()) {
        const b = (await pick.boundingBox())!;
        expect(b.x + b.width, `domino row right edge at ${width}px`).toBeLessThanOrEqual(card.x + card.width + 0.5);
        const chip = pick.locator("span").last();
        expect(await clipped(chip), "stream chip cut").toBeLessThanOrEqual(0);
      }
    } finally {
      for (const it of (await studioItems(request)).filter((i) => i.text === text)) {
        await request.post(`${V}/pipeline/remove`, { headers: headers(), data: { stream: "studio", line: it.line, hash: it.hash } });
      }
      const back = prevFocus && (await studioItems(request)).find((i) => i.text === prevFocus.text);
      if (back) await request.put(`${V}/pipeline/focus`, { headers: headers(), data: { stream: "studio", line: back.line, hash: back.hash } });
      if (prevObj) {
        await request.put(`${V}/objectives`, { headers: headers(), data: { stream: "studio", text: prevObj.text, done: prevObj.done, checkpoint: prevObj.checkpoint ?? "" } });
      }
    }
  });
}

for (const width of [360, 390]) {
  test(`phone tab bar at ${width}px: every label inside its own tab, none cut, no page overflow`, async ({ page, request }) => {
    await page.setViewportSize({ width, height: 844 });
    await page.goto("/habits");
    const bar = page.getByRole("navigation", { name: "Main" }).last();
    await expect(bar).toBeVisible();
    await expect(bar.getByRole("link")).toHaveCount(await mainTabCount(request));
    const links = await bar.getByRole("link").all();
    const barBox = (await bar.boundingBox())!;
    let prevRight = -Infinity;
    for (const link of links) {
      const l = (await link.boundingBox())!;
      const label = link.locator("span");
      const t = (await label.boundingBox())!;
      expect(t.x, `${await label.textContent()} starts inside its tab`).toBeGreaterThanOrEqual(l.x - 0.5);
      expect(t.x + t.width, `${await label.textContent()} ends inside its tab`).toBeLessThanOrEqual(l.x + l.width + 0.5);
      expect(t.x, "labels do not overlap").toBeGreaterThanOrEqual(prevRight - 0.5);
      expect(await clipped(label), `${await label.textContent()} is cut`).toBeLessThanOrEqual(0);
      expect(l.x + l.width, "every tab fits the bar").toBeLessThanOrEqual(barBox.x + barBox.width + 0.5);
      prevRight = t.x + t.width;
    }
    expect(await overflow(page)).toBeLessThanOrEqual(0);
  });
}
