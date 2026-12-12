import { expect, test, type Page } from "@playwright/test";
import { holdScripts } from "./hold-scripts";

// A card's sheet drawn by the server is open before the page's code runs; once it runs, the sheet becomes a modal
// dialog (components/DetailPanel.tsx). On a slow phone the reader is already in the sheet by then, so that step must not
// undo what they did: it must not scroll the sheet, and a tap under way when it runs must land where it began.
// The page's code is held (./hold-scripts.ts) so the reader acts before it runs, every time.

const sheet = (page: Page) => page.getByTestId("detail-panel");
const modal = (page: Page) => page.locator("dialog.detail:modal");
const scrollTop = (page: Page) => sheet(page).evaluate((d) => d.scrollTop);

test("a tap begun before the page's code runs lands where it began, and the sheet stays where it was scrolled", async ({ page }) => {
  const release = await holdScripts(page);
  await page.goto("/days/2024-05-07?card=size-cper", { waitUntil: "commit" });
  const radio = page.getByTestId("past-cases").getByRole("radio", { name: /CPER Apr 26, 2024/ });
  await expect(radio).not.toBeChecked();
  await expect(modal(page)).toHaveCount(0); // the page's code has not run

  // The reader scrolls the sheet to the case and presses on it.
  await radio.scrollIntoViewIfNeeded();
  const before = await scrollTop(page);
  expect(before).toBeGreaterThan(0);
  const box = (await radio.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();

  // The page's code runs while the finger is down; then the finger lifts.
  await release();
  await expect(modal(page)).toHaveCount(1);
  expect(await scrollTop(page)).toBe(before);
  await page.mouse.up();

  await expect(radio).toBeChecked();
  await expect(page).toHaveURL(/[?&]case=CPER-2024-04-26/);
  expect(await scrollTop(page)).toBe(before);
});

test("a sheet opened by a click starts at its heading, with the focus on it", async ({ page }) => {
  await page.goto("/days/2024-05-07");
  await page.locator("#card-size-cper a.tile__link").click();
  await expect(page).toHaveURL(/[?&]card=size-cper/);
  await expect(modal(page)).toHaveCount(1);
  await expect(page.locator("#panel-title")).toBeFocused();
  expect(await scrollTop(page)).toBe(0);
  await expect(page.locator("#panel-title")).toBeInViewport();
});

test("a sheet's address with a place in it opens at that place, with the focus on the heading", async ({ page }) => {
  await page.goto("/days/2024-05-07?card=size-cper#detail-size-cper-past");
  await expect(modal(page)).toHaveCount(1);
  await expect(page.locator("#panel-title")).toBeFocused();
  expect(await scrollTop(page)).toBeGreaterThan(0);
  await expect(page.locator("#detail-size-cper-past")).toBeInViewport();
});
