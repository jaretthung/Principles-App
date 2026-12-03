import { expect, test, type Page } from "@playwright/test";

// Practice mode's state comes from the head script alone, before the page's code runs, so
// nothing flashes in and then hides; and a page without JavaScript hides nothing at all.

const DAY = "/days/2023-12-19";

/** Only the inline head script runs: the app's own code never loads, as in the moment before it does. */
async function headScriptOnly(page: Page) {
  await page.route(/\/_next\/static\/.*\.js(\?|$)/, (r) => r.abort()); // the stylesheet still loads
}

for (const path of ["/", DAY]) {
  test(`at ${path}, the head script alone holds the causes back on a first visit`, async ({ page }) => {
    await headScriptOnly(page);
    await page.goto(path);
    await expect(page.locator("html")).toHaveAttribute("data-hide-why", "");
    const tile = page.locator("article.tile").first();
    await expect(tile.getByTestId("cause-line")).toBeHidden();
    await expect(tile.getByTestId("card-takeaway-pack")).toBeVisible();
    await expect(page.getByTestId("practice-on")).toBeVisible();
    await expect(page.getByTestId("day-cause")).toBeHidden();
  });

  test(`at ${path}, the head script alone shows the causes for a reader who switched practice off`, async ({ page }) => {
    await page.addInitScript(() => localStorage.setItem("mca.hideWhy", "0"));
    await headScriptOnly(page);
    await page.goto(path);
    await expect(page.locator("html")).not.toHaveAttribute("data-hide-why", "");
    const tile = page.locator("article.tile").first();
    await expect(tile.getByTestId("cause-line")).toBeVisible();
    await expect(tile.getByTestId("card-takeaway-pack")).toBeHidden();
    await expect(page.getByTestId("practice-on")).toBeHidden();
    await expect(page.getByTestId("day-cause")).toBeVisible();
  });
}

// If the page's code never arrives (network, a blocker), the head script alone keeps every cause in reach.
test("with only the head script, Show the explanation still opens a card's why and moves focus to it", async ({ page }) => {
  await headScriptOnly(page);
  await page.goto(DAY);
  const id = (await page.locator("article.tile").first().getAttribute("data-card-id"))!;
  await page.goto(`${DAY}?card=${id}`);
  const panel = page.getByTestId("detail-panel");
  await expect(panel.getByTestId("card-why")).toBeHidden();
  await panel.getByTestId("why-show").click();
  await expect(panel.getByTestId("card-why")).toBeVisible();
  await expect(panel.getByRole("heading", { level: 3, name: "Why it moved" })).toBeFocused();
  await expect(panel.getByTestId("why-gate-more")).toBeVisible();
  await expect(panel.getByTestId("why-bar")).toBeHidden();
  expect(JSON.parse((await page.evaluate(() => localStorage.getItem("mca.revealed"))) ?? "{}")["2023-12-19"]).toEqual([id]);

  // Remembered, as with the page's code: on the next visit the tile and the panel open, still without it.
  await page.goto(DAY);
  await expect(page.locator(`article.tile[data-card-id="${id}"]`).getByTestId("cause-line")).toBeVisible();
  await expect(page.locator("article.tile").nth(1).getByTestId("cause-line")).toBeHidden();
  await page.goto(`${DAY}?card=${id}`);
  await expect(page.getByTestId("detail-panel").getByTestId("card-why")).toBeVisible();
});

test("with only the head script, the day's cause can be shown and practice mode switched off and back on", async ({ page }) => {
  await headScriptOnly(page);
  await page.goto(DAY);
  await expect(page.getByTestId("day-cause")).toBeHidden();
  await page.getByTestId("brief").getByTestId("why-show").click();
  await expect(page.getByTestId("day-cause")).toBeVisible();

  const sw = page.getByTestId("practice").getByTestId("practice-switch");
  await sw.click();
  await expect(sw).toHaveAttribute("aria-checked", "false");
  await expect(page.locator("article.tile").first().getByTestId("cause-line")).toBeVisible();
  await page.reload();
  await expect(page.locator("html")).not.toHaveAttribute("data-hide-why", "");
  await expect(page.getByTestId("practice").getByTestId("practice-switch")).toHaveAttribute("aria-checked", "false");
  await page.getByTestId("practice").getByTestId("practice-switch").click();
  await expect(page.locator("html")).toHaveAttribute("data-hide-why", "");
  await expect(page.getByTestId("practice").getByTestId("practice-switch")).toHaveAttribute("aria-checked", "true");
});

test("once the page's code runs, it answers the buttons and the head script stands down", async ({ page }) => {
  await page.goto(DAY);
  await expect(page.locator("html")).toHaveAttribute("data-live", "");
});

test.describe("without JavaScript", () => {
  test.use({ javaScriptEnabled: false });

  test("everything is readable: the causes, the day's own, and a card's why and evidence; no switch or bar", async ({ page }) => {
    await page.goto(DAY);
    await expect(page.locator("html")).not.toHaveAttribute("data-hide-why", "");
    await expect(page.locator("article.tile").first().getByTestId("cause-line")).toBeVisible();
    await expect(page.locator("article.tile").first().getByTestId("card-takeaway")).toBeVisible();
    await expect(page.getByTestId("day-cause")).toBeVisible();
    await expect(page.getByTestId("practice")).toBeHidden();
    await expect(page.getByTestId("why-bar")).toBeHidden();

    const id = await page.locator("article.tile").first().getAttribute("data-card-id");
    await page.goto(`${DAY}?card=${id}`);
    const panel = page.getByTestId("detail-panel");
    await expect(panel.getByTestId("card-why")).toBeVisible();
    await expect(panel.getByTestId("why-gate-more")).toBeVisible();
    await expect(panel.getByTestId("practice-switch")).toBeHidden();
    await expect(panel.getByTestId("why-bar")).toBeHidden();
  });
});
