/** B-178 test helpers: the /plan assembly line keeps one active item per stage and folds the rest into collapsed trays. */
import { expect, type Locator } from "@playwright/test";

/** The task row with `text` inside `scope`, opening collapsed Backlog trays until it shows (it may be the active station). */
export async function showTask(scope: Locator, text: string): Promise<Locator> {
  const row = scope.locator("[data-task]").filter({ hasText: text });
  await expect(async () => {
    if (await row.count()) return;
    const trays = scope.locator('[data-tray="Backlog"] > button[aria-expanded="false"]');
    for (let n = await trays.count(); n > 0; n--) await trays.first().click();
    await expect(row.first()).toBeVisible({ timeout: 1000 });
  }).toPass({ timeout: 15_000 });
  return row;
}

/** Open every collapsed Backlog tray in `scope` (the goals and items waiting behind active slots). */
export async function openLater(scope: Locator): Promise<void> {
  const trays = scope.locator('[data-tray="Backlog"] > button[aria-expanded="false"]');
  for (let n = await trays.count(); n > 0; n--) await trays.first().click();
}
