/**
 * B-178 in a browser against the real seeded API (run.sh): the /plan WIP=1 assembly line and nested quarter goals.
 * Quick Capture defaults to Task with Now (this week) | Next | Someday and a Product pick; one active goal per quarter and product
 * (a second one waits in Later / Backlog, pulled explicitly once the slot is free); 12 books nested under a goal pulled one at a time
 * Queued -> Next -> Now -> Done; one active item per stage with the rest in a collapsed Pipeline; done goals and items hidden until
 * clicked; no empty quarters (Matrix rows and Cards tabs). Screenshots go to $B178_SHOTS only when it is set.
 */
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";

const API = (process.env.E2E_API_URL ?? "http://localhost:8017") + "/api/v1";
const V = `${API}/vault`;
const EMAIL = process.env.E2E_EMAIL ?? "e2e@niyyah.app";
const PASSWORD = process.env.E2E_PASSWORD ?? "e2e-pass-123";
const NEXT_BUSY = "Next slot occupied — finish or move it to Now first";
const NOW_BUSY = "Now slot occupied — finish it first";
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

type Item = { line: number; text: string; lane: string; done: boolean; products: string[]; goal_ref: string | null; label_month: string | null; description: string };
type Goal = { id: string; text: string; done: boolean; product?: string | null };
type Stream = { stream: string; items: Item[]; products: { id: number; slug: string; name: string }[]; quarter_goals: { quarter: string; goals: Goal[] }[] };
async function studio(request: APIRequestContext): Promise<Stream> {
  const r = await request.get(`${V}/pipelines`, { headers: headers() });
  expect(r.ok()).toBe(true);
  return (await r.json()).streams.find((s: Stream) => s.stream === "studio");
}
const qTag = (q: string) => `${q.slice(2, 4)}'${q.slice(5)}`;
const goalsOf = async (request: APIRequestContext, q: string) => (await studio(request)).quarter_goals.find((x) => x.quarter === q)?.goals ?? [];
const itemOf = async (request: APIRequestContext, text: string) => (await studio(request)).items.find((i) => i.text === text);

async function shoot(page: Page, dir: string, name: string) {
  await page.mouse.move(5, 5);
  await page.screenshot({ path: join(dir, name), fullPage: true });
}

test("B-178 assembly line: 3-horizon capture, one goal per quarter + Later pull, 12 nested books pulled one at a time, Pipeline and Done trays", async ({ page, request }) => {
  test.setTimeout(180_000);
  const t = Math.random().toString(36).slice(2, 6);
  const prodName = `BOOKS${t}`.toUpperCase();
  const g1 = `Sohag Bhai Books ${t}`, g2 = `Distribution later ${t}`;
  const cSome = `Capture someday ${t}`, cNext = `Capture next ${t}`, cNow = `Capture now ${t}`, extraA = `Now extra A ${t}`, extraB = `Now extra B ${t}`;
  const books = Array.from({ length: 12 }, (_, n) => `Book ${String(n + 1).padStart(2, "0")} ${t}`);
  const quarter = (await (await request.get(`${V}/quarter`, { headers: headers() })).json()).quarter as string;
  const today = new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Dhaka" });
  const thisMonth = today.slice(0, 7);
  const shots = process.env.B178_SHOTS?.trim();
  if (shots) await mkdir(shots, { recursive: true });

  // setup: a product in Studio with one active goal this quarter
  expect((await request.post(`${V}/products`, { headers: headers(), data: { block: "studio", name: prodName } })).ok()).toBe(true);
  const slug = (await studio(request)).products.find((p) => p.name === prodName)!.slug;
  const before = await goalsOf(request, quarter);
  expect((await request.put(`${V}/plan/goals`, { headers: headers(), data: { stream: "studio", quarter, goals: [...before, { text: g1, product: slug }] } })).ok()).toBe(true);
  const g1Id = (await goalsOf(request, quarter)).find((g) => g.text === g1)!.id;

  try {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/plan");
    const row = page.locator(`[data-matrix-stream="studio"] [data-matrix-row="${slug}"]`);
    await expect(row.locator(`[data-goal="${g1Id}"]`)).toBeVisible();
    /** A write is done and the plan reloaded: the page's controls are no longer busy. */
    const settled = () => expect(row.getByRole("button", { name: `Add to Next in Studio · ${prodName}` })).toBeEnabled();

    // ---- 2. Quick Capture: Task by default, the three horizons always shown, a Product pick for a stream with products ----
    await page.getByLabel("Block", { exact: true }).selectOption("studio");
    await expect(page.getByLabel("Kind", { exact: true })).toHaveValue("task");
    const horizon = page.getByRole("group", { name: "Horizon" });
    await expect(horizon.getByRole("button")).toHaveText(["Now", "Next", "Someday"]);
    await expect(horizon.getByRole("button", { name: "Now", exact: true })).toHaveAttribute("aria-pressed", "true");
    await page.getByRole("button", { name: "Product", exact: true }).click();
    await page.getByRole("menuitemradio", { name: prodName }).click();
    const capture = page.getByLabel("Capture", { exact: true });
    for (const [h, text] of [["Someday", cSome], ["Next", cNext], ["Now", cNow]] as const) {
      await horizon.getByRole("button", { name: h, exact: true }).click();
      await capture.fill(text);
      await capture.press("Enter");
      await expect.poll(async () => (await itemOf(request, text))?.lane ?? null).toBe(h === "Someday" ? "backlog" : h === "Next" ? "next" : "now");
      await settled();
    }
    expect((await itemOf(request, cNext))!.label_month).toBe(thisMonth);
    for (const text of [cSome, cNext, cNow]) expect((await itemOf(request, text))!.products.map((p) => p.toLowerCase())).toEqual([slug]);
    // B-191: a loose Someday task is never exposed above the Backlog tray; it waits collapsed inside Backlog (1)
    await expect(row.locator('[data-station="someday"]')).toHaveCount(0);
    const somedayTray = row.locator('[data-backlog="someday"]');
    await expect(somedayTray.getByRole("button", { name: "Backlog (1)" })).toHaveAttribute("aria-expanded", "false");
    await expect(row.getByText(cSome)).toHaveCount(0);
    await expect(row.locator('[data-col="next"] [data-station="next"]')).toContainText(cNext);
    await expect(row.locator('[data-col="now"] [data-station="now"]')).toContainText(cNow);

    // ---- 4. one active goal per quarter: a second one waits in Backlog, its pull closed while the slot is taken ----
    await row.getByRole("button", { name: `Add to Someday in Studio · ${prodName}` }).click();
    const someday = row.getByRole("textbox", { name: `New Someday in Studio · ${prodName}` });
    await someday.fill(g2);
    await someday.press("Enter");
    await expect(page.getByRole("status").filter({ hasText: "queued in Backlog" })).toContainText(`${qTag(quarter)} slot active`);
    await someday.press("Escape");
    await expect.poll(async () => laterOf(await itemOf(request, g2))).toBe(quarter);
    expect((await goalsOf(request, quarter)).some((g) => g.text === g2)).toBe(false);
    const slot = row.locator(`[data-quarter="${quarter}"]`);
    await expect(slot.locator("[data-goal]")).toHaveCount(1);
    const backlogTray = row.locator('[data-backlog="someday"]');
    const backlogBtn = backlogTray.getByRole("button", { name: "Backlog (2)" }); // queued goal g2 + loose Someday task cSome
    await expect(backlogBtn).toHaveAttribute("aria-expanded", "false");
    await expect(backlogTray.getByText(g2)).toHaveCount(0);
    await expect(backlogTray.getByText(cSome)).toHaveCount(0);
    await backlogBtn.click();
    await expect(backlogTray.locator("[data-task]").filter({ hasText: cSome })).toHaveCount(1);
    await expect(backlogTray.getByRole("button", { name: `Pull into ${qTag(quarter)}: ${g2}` })).toBeDisabled();
    await expect(row.locator('[data-station="someday"]')).toHaveCount(0);
    await expect(backlogTray.locator("[data-task]").filter({ hasText: g2 })).toHaveCount(0);   // a queued goal is not a loose Someday task

    // ---- 5. 12 books nested under the goal, pasted at once ----
    await row.getByRole("button", { name: new RegExp(`^Nested work of ${g1}`) }).click();
    const drawer = row.getByRole("group", { name: `Nested under ${g1}` });
    const addNestedBtn = drawer.getByRole("button", { name: "+ Add nested" });
    if (await addNestedBtn.isVisible()) await addNestedBtn.click();
    await drawer.getByRole("textbox").fill(books.join("\n"));
    await drawer.getByRole("button", { name: "Add 12 nested" }).click();
    await expect.poll(async () => (await studio(request)).items.filter((i) => i.goal_ref === g1Id && i.lane === "backlog").length, { timeout: 30_000 }).toBe(12);
    await expect(drawer.locator('[data-stage="someday"]')).toHaveCount(12);
    await expect(row.getByRole("button", { name: `Nested work of ${g1}: 0 of 12 done` })).toBeVisible();
    await expect(backlogTray.getByRole("button", { name: "Backlog (2)" })).toBeVisible(); // g2 + cSome; nested books are not loose Someday work
    await expect(backlogTray.locator("[data-task]")).toHaveCount(1);
    await expect(backlogTray.locator("[data-task]")).toContainText(cSome);

    // ---- 6. WIP=1: → Next closed while Next is busy, → Now closed while Now is busy ----
    await expect(drawer.getByRole("button", { name: `To Next: ${books[0]}` })).toBeDisabled();
    await expect(drawer.getByRole("button", { name: `To Next: ${books[0]}` })).toHaveAttribute("title", NEXT_BUSY);
    const nextStation = row.locator('[data-col="next"] [data-station="next"]');
    await nextStation.hover();
    await expect(nextStation.getByRole("button", { name: `To Now: ${cNext}` })).toBeDisabled();
    await expect(nextStation.getByRole("button", { name: `To Now: ${cNext}` })).toHaveAttribute("title", NOW_BUSY);
    await row.locator('[data-col="now"]').getByRole("checkbox", { name: `Done: ${cNow}` }).click();
    await expect.poll(async () => (await itemOf(request, cNow))?.lane).toBe("done");
    await nextStation.hover();
    await nextStation.getByRole("button", { name: `To Now: ${cNext}` }).click();
    await expect(row.locator('[data-col="now"] [data-station="now"]')).toContainText(cNext);
    await drawer.getByRole("button", { name: `To Next: ${books[0]}` }).click();
    await expect(nextStation).toContainText(books[0]);
    await expect.poll(async () => { const i = await itemOf(request, books[0]); return i ? [i.lane, i.label_month] : null; }).toEqual(["next", thisMonth]);
    await expect(drawer.getByRole("button", { name: `To Next: ${books[1]}` })).toBeDisabled();          // only one book in Next at a time
    await expect(drawer.getByRole("button", { name: `To Now: ${books[0]}` })).toBeDisabled();           // Now is busy

    // ---- Now: a busy stage still takes capture, into its collapsed Pipeline ----
    const nowCell = row.locator('[data-col="now"]');
    await nowCell.getByRole("button", { name: `Add to Now in Studio · ${prodName}` }).click();
    for (const text of [extraA, extraB]) {
      await nowCell.getByLabel(`New Now in Studio · ${prodName}`).fill(text);
      await nowCell.getByLabel(`New Now in Studio · ${prodName}`).press("Enter");
      await expect.poll(async () => (await itemOf(request, text))?.lane ?? null).toBe("now");
      await expect(nowCell.getByLabel(`New Now in Studio · ${prodName}`)).toHaveValue("");             // saved and ready for the next line
      await settled();
    }
    await nowCell.getByLabel(`New Now in Studio · ${prodName}`).press("Escape");
    await expect(nowCell.locator('[data-station="now"]')).toContainText(cNext);
    const nowPipe = nowCell.getByRole("button", { name: "Backlog (2)" });
    await expect(nowPipe).toHaveAttribute("aria-expanded", "false");
    await expect(nowCell.getByText(extraA)).toHaveCount(0);

    if (shots) {
      await page.evaluate(() => scrollTo(0, 0));
      await shoot(page, shots, "b178-desktop-light.png");
      await page.evaluate(() => { document.documentElement.dataset.theme = "dark"; });
      await shoot(page, shots, "b178-desktop-dark.png");
      await page.evaluate(() => { document.documentElement.dataset.theme = "light"; });
      await page.setViewportSize({ width: 390, height: 844 });
      await shoot(page, shots, "b178-mobile.png");
      await page.locator('[data-matrix-stream="studio"]').screenshot({ path: join(shots, "b178-mobile-matrix.png") });
      await page.evaluate(() => scrollTo(0, 0));
      await page.screenshot({ path: join(shots, "b178-mobile-capture.png") });
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      await page.setViewportSize({ width: 1440, height: 900 });
    }

    await nowPipe.click();
    await expect(nowCell.locator('[data-pipeline="now"]')).toContainText(extraA);
    for (const text of [extraA, extraB, cNext]) {
      await nowCell.getByRole("checkbox", { name: `Done: ${text}` }).click();
      await expect.poll(async () => (await itemOf(request, text))?.lane).toBe("done");
    }

    // ---- the book goes Next -> Now -> Done; the done one hides behind Done (1) ----
    await drawer.getByRole("button", { name: `To Now: ${books[0]}` }).click();
    await expect(nowCell.locator('[data-station="now"]')).toContainText(books[0]);
    await expect(drawer.getByRole("button", { name: `To Next: ${books[1]}` })).toBeEnabled();          // Next is free again
    await drawer.getByRole("button", { name: `Finish: ${books[0]}` }).click();
    await expect.poll(async () => (await itemOf(request, books[0]))?.lane).toBe("done");
    await expect(row.getByRole("button", { name: `Nested work of ${g1}: 1 of 12 done` })).toBeVisible();
    await expect(drawer.getByText(books[0])).toHaveCount(0);
    await drawer.getByRole("button", { name: "Done (1)" }).click();
    await expect(drawer.getByRole("button", { name: books[0] })).toBeVisible();

    // ---- finishing the active goal leaves the slot open: "Pull from Backlog →", never an automatic promotion ----
    await row.getByRole("checkbox", { name: `Goal reached: ${g1}` }).click();
    await expect.poll(async () => (await goalsOf(request, quarter)).find((g) => g.id === g1Id)?.done).toBe(true);
    await expect(slot.locator("[data-goal]")).toHaveCount(0);
    const doneGoals = row.locator("[data-done-goals]");
    await expect(doneGoals.getByRole("button", { name: "Done (1)" })).toHaveAttribute("aria-expanded", "false");
    await expect(doneGoals.getByText(g1)).toHaveCount(0);
    await slot.getByRole("button", { name: `Pull from Backlog into ${qTag(quarter)}: ${g2}` }).click();
    await expect.poll(async () => (await goalsOf(request, quarter)).find((g) => g.text === g2)?.product ?? null).toBe(slug);
    await expect.poll(async () => (await itemOf(request, g2)) ?? null).toBeNull();
    await expect(slot.locator("[data-goal]")).toContainText(g2);
    await doneGoals.getByRole("button", { name: "Done (1)" }).click();
    await expect(doneGoals.getByRole("button", { name: g1 })).toBeVisible();

    // ---- 3. no empty quarters: every quarter line of the row holds an open goal ----
    expect(await row.locator("[data-quarter]").count()).toBe(1);
    await page.reload();
    await expect(page.locator(`[data-matrix-stream="studio"] [data-matrix-row="${slug}"] [data-quarter="${quarter}"] [data-goal]`)).toContainText(g2);

    // ---- Cards: done goals behind Done (N), empty future quarter tabs hidden ----
    await page.getByRole("group", { name: "Plan lens" }).getByRole("button", { name: "Cards", exact: true }).click();
    const section = page.locator('section[data-block="studio"]');
    const tabs = section.getByRole("group", { name: "Quarter of Studio" }).getByRole("button");
    const st = await studio(request);
    const withOpen = st.quarter_goals.filter((x) => x.quarter > quarter && x.goals.some((g) => !g.done)).map((x) => x.quarter);
    await expect(tabs).toHaveCount(1 + withOpen.length + 1);                                          // current + populated + "+"
    const cardGoals = section.locator("[data-stream-goals]");
    await expect(cardGoals.locator(`[data-goal="${g1Id}"]`)).toHaveCount(0);
    await cardGoals.locator("[data-done-goals]").getByRole("button", { name: /^Done \(\d+\)/ }).click();
    await expect(cardGoals.locator(`[data-goal="${g1Id}"]`)).toBeVisible();
    await page.getByRole("group", { name: "Plan lens" }).getByRole("button", { name: "Matrix", exact: true }).click();
  } finally {
    const st = await studio(request);
    for (const i of st.items.filter((x) => x.text.endsWith(t))) await request.delete(`${V}/items/${i.line}`, { headers: headers() });
    const lines = st.quarter_goals.find((q) => q.quarter === quarter)?.goals ?? [];
    await request.put(`${V}/plan/goals`, { headers: headers(), data: { stream: "studio", quarter, goals: lines.filter((g) => !g.text.endsWith(t)) } });
    for (const p of st.products.filter((x) => x.name === prodName)) await request.delete(`${V}/products/${p.id}`, { headers: headers() });
  }
});

/** The quarter a queued-goal task names (B-178 Later / Backlog), or null. */
function laterOf(item: Item | undefined): string | null {
  return item && item.lane === "backlog" ? /^Quarter goal · (\d{4}-Q[1-4]) · /u.exec(item.description)?.[1] ?? null : null;
}
