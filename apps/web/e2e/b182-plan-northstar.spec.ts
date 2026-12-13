/**
 * B-182: Redefined /plan First Section (OneThingBanner) — visual ordered Super Objectives cascade,
 * unlimited identities (no free-tier cap), full inline edit/reorder/delete/clear (zero prompt/alert),
 * live linked-stream telemetry, and light/dark/mobile overflow + screenshot verification.
 */
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";

const API = (process.env.E2E_API_URL ?? "http://localhost:8018") + "/api/v1";
const V = `${API}/vault`;
const EMAIL = process.env.E2E_EMAIL ?? "e2e@niyyah.app";
const PASSWORD = process.env.E2E_PASSWORD ?? "e2e-pass-123";
const tag = () => Math.random().toString(36).slice(2, 6);
let tokens: { access_token: string; refresh_token: string } | null = null;
const errors: string[] = [];
const dialogs: string[] = [];
const headers = () => ({ Authorization: `Bearer ${tokens!.access_token}` });

type PersonaRow = { id: number; name: string; one_thing: string | null; stream: string | null; color: string; order: number };
type PipelineItem = { line: number; hash: string; text: string; lane: string; focus: string | null };

async function listPersonas(request: APIRequestContext): Promise<PersonaRow[]> {
  const r = await request.get(`${API}/personas`, { headers: headers() });
  expect(r.ok()).toBe(true);
  return r.json();
}

async function studioItems(request: APIRequestContext): Promise<{ week: string; items: PipelineItem[] }> {
  const r = await request.get(`${V}/pipelines`, { headers: headers() });
  expect(r.ok()).toBe(true);
  const data = await r.json();
  return { week: data.week, items: data.streams.find((s: { stream: string }) => s.stream === "studio")?.items ?? [] };
}

async function saveShot(page: Page, filename: string) {
  const dir = process.env.B182_SHOTS?.trim();
  if (!dir) return;
  await mkdir(dir, { recursive: true });
  await page.mouse.move(4, 4);
  await page.evaluate(() => window.scrollTo(0, 0));
  const banner = page.getByTestId("one-thing-banner");
  const box = await banner.boundingBox();
  const vp = page.viewportSize()!;
  const clipHeight = box ? Math.min(Math.max(Math.ceil(box.y + box.height + 160), vp.height), 1400) : vp.height;
  await page.screenshot({ path: join(dir, filename), fullPage: true, clip: { x: 0, y: 0, width: vp.width, height: clipHeight } });
}

test.beforeEach(async ({ context, page, request }) => {
  errors.length = 0;
  dialogs.length = 0;
  page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("dialog", (d) => { dialogs.push(`${d.type()}: ${d.message()}`); void d.dismiss(); });
  await page.route("**/api/v1/advisor/**", (route) => route.fulfill({ json: [] }));
  if (!tokens) {
    const login = await request.post(`${API}/auth/login`, { data: { email: EMAIL, password: PASSWORD } });
    expect(login.ok()).toBe(true);
    tokens = await login.json();
  }
  await context.addInitScript((t) => {
    localStorage.setItem("access_token", t.access_token);
    localStorage.setItem("refresh_token", t.refresh_token);
  }, tokens!);
});

test.afterEach(() => {
  expect(dialogs, "zero browser prompt/alert/confirm dialogs").toEqual([]);
  expect(errors, "zero browser console errors").toEqual([]);
});

test("unlimited identities (4+), inline edit/reorder/delete, live telemetry, and light/dark/mobile visual check", async ({ page, request }) => {
  const t = tag();
  const createdNames: string[] = [];
  const specs = [
    { name: `Soul ${t}`, objective: "Hajj with my Mother", stream: "", color: "emerald" },
    { name: `Builder ${t}`, objective: "Ship Niyyah North Star", stream: "studio", color: "teal" },
    { name: `Merchant ${t}`, objective: "Launch Sustainable Store", stream: "shop", color: "amber" },
    { name: `Guardian ${t}`, objective: "Entrepreneurial Mindset at Home", stream: "", color: "violet" },
  ];
  const renamed = `Studio Lead ${t}`;
  const updatedObjective = `Zero-Friction Release ${t}`;
  const existingBefore = await listPersonas(request);
  const origCompass = await (await request.get(`${API}/compass`, { headers: headers() })).json();
  const origObjs = await (await request.get(`${V}/objectives`, { headers: headers() })).json();
  const prevObj = (origObjs.items as { stream: string; text: string; done: boolean; checkpoint: string | null }[]).find((o) => o.stream === "studio");
  const prevStudio = await studioItems(request);
  const prevFocus = prevStudio.items.find((i) => i.focus === prevStudio.week);

  try {
    // Give the screenshots rich, realistic Mission/Vision + an active Small Domino so light/dark/mobile inspection covers every band
    await request.put(`${API}/compass`, {
      headers: headers(),
      data: {
        mission: "Allah SWT's satisfaction. Pray with sincerity, build with excellence, recover with wisdom, compound for decades.",
        vision: "A family guided and close, a healthy body trained without injury, and an enduring AI-native studio with zero debt.",
        vision_horizon: "2040",
      },
    });
    const firstNow = prevStudio.items.find((i) => i.lane === "now");
    if (firstNow) {
      await request.put(`${V}/pipeline/focus`, { headers: headers(), data: { stream: "studio", line: firstNow.line, hash: firstNow.hash } });
    }
    const q0 = await (await request.get(`${V}/quarter`, { headers: headers() })).json();
    const firstGoal = q0.streams.find((s: { stream: string }) => s.stream === "studio")?.goal_checklist?.[0];
    if (firstGoal && !firstGoal.done) {
      await request.put(`${V}/quarter/stream/item`, { headers: headers(), data: { stream: "studio", scope: "goal", id: firstGoal.id, done: true } });
    }

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/plan");
    const banner = page.getByTestId("one-thing-banner");
    const ids = banner.getByRole("region", { name: "Identities" });
    await expect(ids).toBeVisible();

    // Add 4 identities inline (guaranteed 4+ total even on a free-tier user — zero free-tier cap!)
    for (const spec of specs) {
      await ids.getByRole("button", { name: "+ Identity" }).click();
      await ids.getByLabel("Identity name").fill(spec.name);
      await ids.getByLabel("Super Objective for the new identity").fill(spec.objective);
      if (spec.stream) await ids.getByLabel("Block for the new identity").selectOption(spec.stream);
      await ids.getByRole("group", { name: "Accent color for the new identity" }).getByRole("button", { name: `Accent ${spec.color}`, exact: true }).click();
      await ids.getByRole("button", { name: "Add", exact: true }).click();
      createdNames.push(spec.name);
      const row = ids.locator("[data-identity]").filter({ hasText: spec.name });
      await expect(row.locator("[data-identity-objective]")).toHaveText(spec.objective);
    }

    await expect(ids.getByText(/free tier/i)).toHaveCount(0);
    expect(await ids.locator("[data-identity]").count()).toBe(existingBefore.length + 4);

    // Live stream telemetry renders on stream-linked identity cards
    const builderRow = ids.locator("[data-identity]").filter({ hasText: specs[1].name });
    const builderId = await builderRow.getAttribute("data-identity");
    expect(builderId).toBeTruthy();
    const builderCard = ids.locator(`[data-identity="${builderId}"]`);
    await expect(builderCard.locator('[data-identity-telemetry="studio"]')).toBeVisible();
    await expect(builderCard.locator('[data-identity-telemetry="studio"]')).toContainText("goals");
    await expect(builderCard.locator('[data-identity-telemetry="studio"]')).toContainText("now");

    // Capture crisp screenshots at 1440x900 light, 1440x900 dark, and 390x844 mobile + assert zero overflow
    await page.evaluate(() => document.documentElement.setAttribute("data-theme", "light"));
    await page.waitForTimeout(150);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await saveShot(page, "b182-desktop-light.png");

    await page.evaluate(() => document.documentElement.setAttribute("data-theme", "dark"));
    await page.waitForTimeout(150);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await saveShot(page, "b182-desktop-dark.png");

    await page.evaluate(() => document.documentElement.setAttribute("data-theme", "light"));
    await page.setViewportSize({ width: 390, height: 844 });
    await page.waitForTimeout(150);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await saveShot(page, "b182-mobile.png");

    await page.setViewportSize({ width: 1440, height: 900 });

    // Edit an identity inline (name, super objective, accent color)
    await builderCard.getByRole("button", { name: `Edit Super Objective of ${specs[1].name}` }).click();
    await builderCard.getByLabel(`Name for ${specs[1].name}`).fill(renamed);
    await builderCard.getByLabel(`Super Objective for ${specs[1].name}`).fill(updatedObjective);
    await builderCard.getByRole("group", { name: `Accent color for ${specs[1].name}` }).getByRole("button", { name: "Accent rose", exact: true }).click();
    await builderCard.getByRole("button", { name: "Save" }).click();
    createdNames.push(renamed);
    await expect(builderCard).toContainText(renamed);
    await expect(builderCard.locator("[data-identity-objective]")).toHaveText(updatedObjective);

    // Reorder: move the 4th created identity (Guardian) up and verify reload persistence
    const guardianRow = ids.locator("[data-identity]").filter({ hasText: specs[3].name });
    const orderBefore = Number(await guardianRow.getAttribute("data-identity-order"));
    await guardianRow.getByRole("button", { name: `Move ${specs[3].name} up` }).click();
    await expect(guardianRow).toHaveAttribute("data-identity-order", String(orderBefore - 1));

    await page.reload();
    const ids2 = page.getByTestId("one-thing-banner").getByRole("region", { name: "Identities" });
    await expect(ids2.locator("[data-identity]").filter({ hasText: specs[3].name })).toHaveAttribute("data-identity-order", String(orderBefore - 1));
    await expect(ids2.locator("[data-identity]").filter({ hasText: renamed }).locator("[data-identity-objective]")).toHaveText(updatedObjective);

    // Delete with quiet inline confirm (Delete? Yes / No — test cancel No then confirm Yes)
    const delTarget = ids2.locator("[data-identity]").filter({ hasText: specs[3].name });
    await delTarget.getByRole("button", { name: `Delete ${specs[3].name}` }).click();
    await delTarget.getByRole("button", { name: "No", exact: true }).click();
    await expect(delTarget).toBeVisible();

    await delTarget.getByRole("button", { name: `Delete ${specs[3].name}` }).click();
    await delTarget.getByRole("button", { name: "Yes", exact: true }).click();
    await expect(ids2.locator("[data-identity]").filter({ hasText: specs[3].name })).toHaveCount(0);

    await page.reload();
    await expect(page.getByTestId("one-thing-banner").getByRole("region", { name: "Identities" }).locator("[data-identity]").filter({ hasText: specs[3].name })).toHaveCount(0);
  } finally {
    const all = await listPersonas(request);
    for (const p of all.filter((x) => createdNames.includes(x.name))) {
      await request.delete(`${API}/personas/${p.id}`, { headers: headers() });
    }
    const qReset = await (await request.get(`${V}/quarter`, { headers: headers() })).json();
    const gReset = qReset.streams.find((s: { stream: string }) => s.stream === "studio")?.goal_checklist?.[0];
    if (gReset?.done) {
      await request.put(`${V}/quarter/stream/item`, { headers: headers(), data: { stream: "studio", scope: "goal", id: gReset.id, done: false } });
    }
    await request.put(`${API}/compass`, {
      headers: headers(),
      data: { mission: origCompass.mission ?? "", vision: origCompass.vision ?? "", vision_horizon: origCompass.vision_horizon ?? "" },
    });
    const back = prevFocus && (await studioItems(request)).items.find((i) => i.text === prevFocus.text);
    if (back) await request.put(`${V}/pipeline/focus`, { headers: headers(), data: { stream: "studio", line: back.line, hash: back.hash } });
    if (prevObj) {
      await request.put(`${V}/objectives`, {
        headers: headers(),
        data: { stream: "studio", text: prevObj.text, done: prevObj.done, checkpoint: prevObj.checkpoint ?? "" },
      });
    } else {
      await request.put(`${V}/objectives`, { headers: headers(), data: { stream: "studio", text: "", done: false } });
    }
  }
});

test("top Super Objective, Mission & Vision, and Small Domino are editable and clearable inline", async ({ page, request }) => {
  const t = tag();
  const origQuarter = await (await request.get(`${V}/quarter`, { headers: headers() })).json();
  const origCompass = await (await request.get(`${API}/compass`, { headers: headers() })).json();
  const origObjs = await (await request.get(`${V}/objectives`, { headers: headers() })).json();
  const origStudioObj = (origObjs.items as { stream: string; text: string; done: boolean; checkpoint: string | null }[]).find((o) => o.stream === "studio");
  const prevStudio = await studioItems(request);
  const prevFocus = prevStudio.items.find((i) => i.focus === prevStudio.week);
  const dominoText = `North Star Domino ${t}`;

  // Seed one deterministic Now task and pin it as Studio's Small Domino
  const add = await request.post(`${V}/pipeline/studio/items`, { headers: headers(), data: { texts: [dominoText], lane: "now" } });
  expect(add.ok()).toBe(true);
  const mine = (await studioItems(request)).items.find((i) => i.text === dominoText)!;
  const focus = await request.put(`${V}/pipeline/focus`, { headers: headers(), data: { stream: "studio", line: mine.line, hash: mine.hash } });
  expect(focus.ok()).toBe(true);

  try {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/plan");
    const banner = page.getByTestId("one-thing-banner");

    // 1. Edit & clear Top Super Objective (title + Arabic subtitle)
    const nextObj = `Get to ZERO ${t}`;
    const nextAr = "رضا الله سبحانه وتعالى";
    await banner.getByRole("button", { name: "Edit the Super Objective" }).click();
    await banner.getByRole("textbox", { name: "Super Objective", exact: true }).fill(nextObj);
    await banner.getByRole("textbox", { name: "Objective in Arabic", exact: true }).fill(nextAr);
    await banner.getByRole("button", { name: "Save", exact: true }).click();
    await expect(banner).toContainText(nextObj);
    await expect(banner).toContainText(nextAr);

    await banner.getByRole("button", { name: "Clear Super Objective" }).click();
    await banner.getByRole("group", { name: "Clear?" }).getByRole("button", { name: "Yes", exact: true }).click();
    await expect(banner).toContainText("Set your Super Objective");

    // 2. Edit, expand 2-column panel, and clear Mission & Vision
    const mv = banner.getByRole("group", { name: "Mission & vision" });
    await mv.getByRole("button", { name: "Edit mission & vision" }).click();
    await mv.getByRole("textbox", { name: "Mission" }).fill(`Sincere craft ${t}. Keep building.`);
    await mv.getByRole("textbox", { name: "Vision" }).fill(`Generational stewardship ${t}.`);
    await mv.getByRole("textbox", { name: "Horizon" }).fill("2045");
    await mv.getByRole("button", { name: "Save", exact: true }).click();
    await expect(mv).toContainText(`Sincere craft ${t}.`);

    const expandBtn = mv.getByRole("button", { name: /^(Mission & vision|Hide)$/ });
    if ((await expandBtn.getAttribute("aria-expanded")) !== "true") await expandBtn.click();
    await expect(mv.getByTestId("compass-texts")).toContainText(`Generational stewardship ${t}.`);
    await expect(mv.getByTestId("compass-texts")).toContainText("by 2045");

    await mv.getByRole("button", { name: "Clear mission & vision" }).click();
    await mv.getByRole("group", { name: "Clear?" }).getByRole("button", { name: "Yes", exact: true }).click();
    await expect(mv).toContainText("Write why this plan exists.");

    // 3. Small Domino: click-to-jump selects in matrix, then 1-click Clear (×) removes ★ while keeping the task
    const dominoPick = banner.locator("[data-domino-pick]").filter({ hasText: dominoText });
    await expect(dominoPick).toBeVisible();
    await dominoPick.click();
    await expect(page.getByRole("complementary", { name: "Item" })).toBeVisible();
    await page.getByRole("complementary", { name: "Item" }).getByRole("button", { name: "Close" }).click();

    await banner.getByRole("button", { name: `Clear small domino: ${dominoText}` }).click();
    await expect(banner.locator("[data-domino-pick]").filter({ hasText: dominoText })).toHaveCount(0);

    // Everything cleared persists across reload, and the unfocussed task remains in Now
    await page.reload();
    const banner2 = page.getByTestId("one-thing-banner");
    await expect(banner2).toContainText("Set your Super Objective");
    await expect(banner2.getByRole("group", { name: "Mission & vision" })).toContainText("Write why this plan exists.");
    await expect(banner2.locator("[data-domino-pick]").filter({ hasText: dominoText })).toHaveCount(0);
    const afterItems = await studioItems(request);
    const kept = afterItems.items.find((i) => i.text === dominoText);
    expect(kept?.lane).toBe("now");
    expect(kept?.focus).toBeNull();
  } finally {
    await request.put(`${V}/quarter`, { headers: headers(), data: { text: origQuarter.objective, arabic: origQuarter.objective_ar ?? "" } });
    await request.put(`${API}/compass`, {
      headers: headers(),
      data: { mission: origCompass.mission ?? "", vision: origCompass.vision ?? "", vision_horizon: origCompass.vision_horizon ?? "" },
    });
    for (const it of (await studioItems(request)).items.filter((i) => i.text === dominoText)) {
      await request.post(`${V}/pipeline/remove`, { headers: headers(), data: { stream: "studio", line: it.line, hash: it.hash } });
    }
    const back = prevFocus && (await studioItems(request)).items.find((i) => i.text === prevFocus.text);
    if (back) await request.put(`${V}/pipeline/focus`, { headers: headers(), data: { stream: "studio", line: back.line, hash: back.hash } });
    if (origStudioObj) {
      await request.put(`${V}/objectives`, {
        headers: headers(),
        data: { stream: "studio", text: origStudioObj.text, done: origStudioObj.done, checkpoint: origStudioObj.checkpoint ?? "" },
      });
    }
  }
});
