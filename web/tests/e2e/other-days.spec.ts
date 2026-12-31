import { expect, test, type Page } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { A11Y_TAGS } from "./a11y";
import { largeTextAsSet } from "./card-bar";
import { settled } from "./settled";

// A card's other days (components/OtherDays.tsx): they wait with its answer, and lead to cards that still ask theirs.
// Which days, and what a failed read says, is tests/unit/stock-cards.test.tsx.
const panel = (page: Page) => page.getByTestId("detail-panel");
const other = (page: Page) => panel(page).getByTestId("other-days");

test("they show with the answer; one leads to that day's card, still closed, and Back to this one", async ({ page }) => {
  await page.goto("/days/2024-12-03?card=streak-jnj-200d");
  await expect(page.locator("dialog.detail:modal")).toHaveCount(1);
  await expect(other(page)).toBeHidden();
  await panel(page).getByTestId("why-show").click();
  await expect(other(page).getByRole("heading", { level: 4 })).toHaveText("Johnson & Johnson on other days");
  await settled(page);
  const axe = await new AxeBuilder({ page }).withTags(A11Y_TAGS).analyze();
  expect(axe.violations.map((v) => v.id)).toEqual([]);

  await other(page).getByRole("link", { name: "Jul 16, 2024" }).click();
  await expect(page).toHaveURL(/\/days\/2024-07-16\?card=volume-jnj$/);
  await expect(panel(page).getByRole("heading", { level: 2 })).toHaveText("JNJ");
  await expect(panel(page).getByTestId("why-show")).toBeVisible();
  await expect(other(page)).toBeHidden();
  await page.goBack();
  await expect(page).toHaveURL(/\/days\/2024-12-03\?card=streak-jnj-200d$/);
  await expect(other(page)).toBeVisible();
});

test("Close on the card it led to leaves the reader on that card's day", async ({ page }) => {
  await page.goto("/days/2024-12-03?card=streak-jnj-200d");
  await expect(page.locator("dialog.detail:modal")).toHaveCount(1);
  await panel(page).getByTestId("why-show").click();
  await other(page).getByRole("link", { name: "Jul 16, 2024" }).click();
  await expect(page).toHaveURL(/\/days\/2024-07-16\?card=volume-jnj$/);
  await expect(page.locator("dialog.detail:modal")).toHaveCount(1);
  await panel(page).getByRole("button", { name: "Close" }).or(panel(page).getByRole("link", { name: "Close" })).click();
  await expect(page).toHaveURL(/\/days\/2024-07-16$/);
  await expect(page.getByTestId("detail-panel")).toHaveCount(0);
});

test("in large text a day and what flagged it stay inside the card", async ({ page }) => {
  await page.goto("/days/2024-07-16?card=volume-jnj");
  await expect(page.locator("dialog.detail:modal")).toHaveCount(1);
  await panel(page).getByTestId("why-show").click();
  await largeTextAsSet(page);
  await expect(other(page).getByRole("listitem")).toHaveText("Dec 3, 2024Streaks and extremes");
  expect(await page.locator("dialog.detail").evaluate((d) => d.scrollWidth - d.clientWidth)).toBeLessThanOrEqual(0);
});
