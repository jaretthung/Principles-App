import { expect, test, type Page } from "@playwright/test";

// Practice mode's state comes from the head script alone, before the page's code runs, so
// nothing flashes in and then hides; and a page without JavaScript hides nothing at all.

const DAY = "/days/2023-12-19";

const BUNDLE = /\/_next\/static\/.*\.js(\?|$)/;

/**
 * Only the inline head script runs: the app's own code never loads, as in the moment before it does. The suite
 * runs on `next build`, so this is the production copy of the script (bootPractice compiled, then sent as its own
 * text): any helper the compiler had added beside it would be missing here and throw, which `errors` collects.
 */
async function headScriptOnly(page: Page) {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.route(BUNDLE, (r) => r.abort()); // the stylesheet still loads
  return errors;
}

for (const path of ["/", DAY]) {
  test(`at ${path}, the head script alone holds the causes back on a first visit`, async ({ page }) => {
    await headScriptOnly(page);
    await page.goto(path);
    await expect(page.locator("html")).toHaveAttribute("data-hide-why", "");
    const tile = page.locator("article.tile").first();
    await expect(tile.getByTestId("card-takeaway-pack")).toBeVisible();
    await expect(page.getByTestId("practice-on")).toBeVisible();
    // The newest day's brief was written by code: there is no cause of the day to hold back, and the page says so, once:
    // its tiles have no line for it.
    await expect(tile.getByTestId("cause-line")).toHaveCount(path === DAY ? 1 : 0);
    await expect(tile.getByTestId("cause-line")).toBeHidden();
    if (path === DAY) await expect(page.getByTestId("day-cause")).toBeHidden();
    else await expect(page.getByTestId("no-cause").first()).toHaveText("No cause is given: this brief was written by code.");
  });

  test(`at ${path}, the head script alone shows the causes for a reader who switched practice off`, async ({ page }) => {
    await page.addInitScript(() => localStorage.setItem("mca.hideWhy", "0"));
    await headScriptOnly(page);
    await page.goto(path);
    await expect(page.locator("html")).not.toHaveAttribute("data-hide-why", "");
    const tile = page.locator("article.tile").first();
    if (path === DAY) await expect(tile.getByTestId("cause-line")).toBeVisible();
    else await expect(tile.getByTestId("cause-line")).toHaveCount(0);
    await expect(tile.getByTestId("card-takeaway-pack")).toBeHidden();
    await expect(page.getByTestId("practice-on")).toBeHidden();
    await expect(page.getByTestId("day-cause")).toBeVisible();
  });
}

// If the page's code never arrives (network, a blocker), the head script alone keeps every cause in reach.
test("with only the head script, Show the explanation still opens a card's why and moves focus to it", async ({ page }) => {
  const errors = await headScriptOnly(page);
  await page.goto(DAY);
  const id = (await page.locator("article.tile").first().getAttribute("data-card-id"))!;
  await page.goto(`${DAY}?card=${id}`);
  const panel = page.getByTestId("detail-panel");
  await expect(panel.getByTestId("card-why")).toBeHidden();
  await expect(panel.getByTestId("card-answer")).toBeHidden();
  await panel.getByTestId("why-show").click();
  await expect(panel.getByTestId("card-why")).toBeVisible();
  await expect(panel.getByTestId("card-answer")).toBeVisible();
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
  expect(errors).toEqual([]);
});

test("what the head script saved, the page's code reads as open when it arrives", async ({ page }) => {
  await headScriptOnly(page);
  await page.goto(DAY);
  const id = (await page.locator("article.tile").first().getAttribute("data-card-id"))!;
  await page.goto(`${DAY}?card=${id}`);
  await page.getByTestId("detail-panel").getByTestId("why-show").click();
  await expect(page.getByTestId("detail-panel").getByTestId("card-why")).toBeVisible();

  // Now the page's code loads, and React's own state (data-open, which only it sets) says open.
  await page.unroute(BUNDLE);
  await page.reload();
  await expect(page.locator("html")).toHaveAttribute("data-live", "");
  const panel = page.getByTestId("detail-panel");
  await expect(panel.getByTestId("why-gate")).toHaveAttribute("data-open", "");
  await expect(panel.getByTestId("card-why")).toBeVisible();
  await expect(panel.getByTestId("why-bar")).toBeHidden();
  await expect(page.locator(`article.tile[data-card-id="${id}"]`)).toHaveAttribute("data-revealed", "");
  await expect(page.locator(`article.tile[data-card-id="${id}"]`).getByTestId("cause-line")).toBeVisible();
});

// Both listen on the document: the head script first, then React. In the moment after hydration starts and before
// the first mount effect marks data-live, a click reaches both; it must be answered once, or the switch flips back.
test("a click both could answer is answered once: the switch moves one step", async ({ page }) => {
  await page.goto(DAY);
  await expect(page.locator("html")).toHaveAttribute("data-live", "");
  await page.evaluate(() => document.documentElement.removeAttribute("data-live")); // that moment, held open
  const sw = page.getByTestId("practice").getByTestId("practice-switch");
  await sw.click();
  await expect(page.locator("html")).not.toHaveAttribute("data-hide-why", "");
  await expect(sw).toHaveAttribute("aria-checked", "false");
  expect(await page.evaluate(() => localStorage.getItem("mca.hideWhy"))).toBe("0");
});

test("with only the head script, the day's cause can be shown and practice mode switched off and back on", async ({ page }) => {
  const errors = await headScriptOnly(page);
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
  expect(errors).toEqual([]);
});

test("with only the head script, a card's link down to why it moved goes there in place", async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("mca.hideWhy", "0"));
  const errors = await headScriptOnly(page);
  await page.goto(`${DAY}?card=own-way-smh`);
  const panel = page.getByTestId("detail-panel");
  const entries = await page.evaluate(() => history.length);
  await panel.getByTestId("why-jump").click();
  const why = panel.getByRole("heading", { level: 3, name: "Why it moved" });
  await expect(why).toBeFocused();
  await expect(why).toBeInViewport();
  expect(await page.evaluate(() => history.length)).toBe(entries);
  await expect(page).toHaveURL(/\?card=own-way-smh$/);
  expect(errors).toEqual([]);
});

test("once the page's code runs, it answers the buttons and the head script stands down", async ({ page }) => {
  await page.goto(DAY);
  await expect(page.locator("html")).toHaveAttribute("data-live", "");
});

for (const how of ["blocked", "full"] as const) {
  test(`in a browser whose storage is ${how}, Show the explanation still opens the card, once the page's code runs too`, async ({ page }) => {
    await page.addInitScript((h) => {
      if (h === "blocked") Object.defineProperty(window, "localStorage", { get() { throw new DOMException("denied", "SecurityError"); } });
      else Storage.prototype.setItem = () => { throw new DOMException("full", "QuotaExceededError"); };
    }, how);
    await page.goto(`${DAY}?card=own-way-smh`);
    await expect(page.locator("dialog.detail:modal")).toHaveCount(1); // the page's code runs
    const panel = page.getByTestId("detail-panel");
    await expect(panel.getByTestId("card-why")).toBeHidden();
    await panel.getByTestId("why-show").click();
    await expect(panel.getByTestId("card-why")).toBeVisible();
    await expect(panel.getByTestId("card-answer")).toBeVisible();
    await expect(panel.getByRole("heading", { level: 3, name: "Why it moved" })).toBeFocused();
  });
}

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
    // The link down to it is a plain link to its place on the page. By key: before a click Playwright waits for the
    // sheet to stop sliding, which it can't measure in a page without JavaScript.
    await panel.getByTestId("why-jump").press("Enter");
    await expect(page).toHaveURL(/#detail-[^#]*-why$/);
    await expect(panel.getByRole("heading", { level: 3, name: "Why it moved" })).toBeInViewport();
  });
});
