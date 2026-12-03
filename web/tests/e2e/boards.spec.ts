import { expect, test, type Page } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { A11Y_TAGS } from "./a11y";

// The principles library and the industries board, from fixtures/library.json
// and fixtures/industries.json (synthetic). Tonight's board is 2024-12-03:
// claims_up_2y_down fired and waits for DGS2, copper_gold_up_10y_up has four
// windows open; KRE's prices are on an old basis, HACK has too few days for a
// year, XOP and CPER are missing.

async function expectNoA11yViolations(page: Page) {
  // After a toggle (a client-side navigation) the new page's title is set a moment after its content.
  await expect(page).toHaveTitle(/\S/);
  await page.evaluate(() => Promise.all(document.getAnimations().map((a) => a.finished)));
  const results = await new AxeBuilder({ page }).withTags(A11Y_TAGS).analyze();
  expect(results.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`)).toEqual([]);
}

async function noSideScroll(page: Page) {
  const [scroll, width] = await page.evaluate(() => [document.documentElement.scrollWidth, window.innerWidth]);
  expect(scroll).toBeLessThanOrEqual(width);
}

test.describe("principles", () => {
  test("tonight's state, the claims by theme, and the two separate scorecards", async ({ page }) => {
    await page.goto("/principles");
    await expect(page.getByRole("heading", { level: 1, name: "Principles" })).toBeVisible();
    await expect(page.getByRole("navigation", { name: "Pages" }).getByRole("link", { name: "Principles" })).toHaveAttribute("aria-current", "page");
    await expect(page.getByTestId("library-meta")).toContainText("Scored after the close on Tuesday, December 3, 2024");

    const tonight = page.getByTestId("tonight");
    await expect(tonight.getByTestId("tonight-fired")).toContainText("Fired (may not count as a new case)");
    await expect(tonight.getByTestId("tonight-waiting")).toContainText("Waiting: DGS2 for 2024-12-03 not published yet.");
    await expect(tonight.getByTestId("tonight-due")).toHaveCount(0);
    await expect(tonight.getByTestId("tonight-open")).toContainText("Claim: After copper gains on gold");

    const themes = page.getByTestId("library-theme").locator("h2");
    await expect(themes.first()).toHaveText("Rates and the Fed");

    const row = page.locator('[data-testid=claim-row][data-claim=claims_up_2y_down]');
    await expect(row.getByTestId("claim-marks")).toContainText("Fired today (may not count as a new case)");
    await expect(row.getByTestId("claim-marks")).toContainText("Waiting for data");
    await expect(row.getByTestId("claim-marks")).not.toContainText("Scored at this close");
    await expect(row).toContainText("History to Jun 30, 2022 — written knowing this period (in-sample)");
    await expect(row.getByTestId("strip-since")).toContainText("Since added (out of sample)");
    await expect(page.locator('[data-claim=copper_gold_up_10y_up] [data-testid=claim-marks]')).toContainText("4 windows open");

    // Every claim is worded as a claim, scored or watched.
    for (const t of await page.locator(".claim__title").allTextContents()) expect(t.trim()).toMatch(/^Claim: /);
    await expect(page.getByTestId("library-watched").getByTestId("watch-row")).toHaveCount(3);
    await expect(page.getByTestId("library-watched")).not.toContainText("went the expected way");
    await noSideScroll(page);
    await expectNoA11yViolations(page);
  });

  test("a claim opens in the panel, links only to days that have a brief, and closes back to its row", async ({ page }) => {
    await page.goto("/principles");
    const row = page.locator('[data-testid=claim-row][data-claim=claims_up_2y_down]');
    await row.getByRole("link", { name: /^Claim: Initial jobless claims/ }).click();
    await expect(page).toHaveURL(/\/principles\?claim=claims_up_2y_down$/);
    const panel = page.getByTestId("detail-panel");
    await expect(panel.getByTestId("claim-detail")).toBeVisible();
    await expect(panel.getByRole("heading", { level: 2 })).toHaveText(/^Claim: Initial jobless claims/);
    await expect(panel.getByTestId("claim-reading")).toContainText("Condition reading: 21.45");

    const last5 = panel.getByTestId("claim-last5");
    // 2024-12-03 has a brief; the other four days don't.
    await expect(last5.getByTestId("last5-day")).toHaveCount(1);
    await expect(last5.getByTestId("last5-day")).toHaveAttribute("href", "/days/2024-12-03");
    await expect(last5.locator('tr[data-state=pending]')).toContainText("Waiting: DGS2 for 2024-12-03 not published yet.");
    await expect(panel.getByTestId("claim-regimes")).toBeVisible();
    // The since-added sample's unscored date sits under its own strip; the history has none.
    await expect(panel.getByTestId("strip-since-unscored")).toHaveText("Not scored: Dec 3, 2024 (DGS2 has no value for 2024-12-03).");
    await expect(panel.getByTestId("strip-history-unscored")).toHaveCount(0);
    // The note is on the page, so the p-value shows.
    await expect(page.getByTestId("multiple-testing")).toBeVisible();
    await expect(panel.getByTestId("strip-history")).toContainText("p = 0.570 against the base rate.");
    await expectNoA11yViolations(page);

    await panel.getByTestId("detail-close").click();
    await expect(page).toHaveURL(/\/principles$/);
    await expect(panel).toHaveCount(0);
  });

  test("a claim whose history isn't filled in yet is listed as not scored, with the short series behind a disclosure", async ({ page }) => {
    await page.goto("/principles");
    // Grouped under its theme, in the board's words for it.
    await expect(page.getByTestId("not-yet-theme").locator("h3")).toHaveText(["Rates and the Fed"]);
    const item = page.getByTestId("library-not-yet").locator("[data-claim=real_yields_up_gold_down]");
    await expect(item).toContainText("Claim: After a sharp rise in real yields, gold falls over the following month.");
    await expect(item.getByTestId("not-yet-reason")).toHaveText("Not scored yet: history not backfilled yet.");
    // No scorecard for it anywhere: it has no library version.
    await expect(page.locator("[data-testid=claim-row][data-claim=real_yields_up_gold_down]")).toHaveCount(0);
    const more = item.locator("details");
    await expect(more.locator("li").first()).toBeHidden();
    await more.locator("summary").click();
    await expect(more.locator("li")).toHaveCount(10);
    await expect(more.locator("li").first()).toHaveText("DFII10 starts Jan 4, 2010, expected Jan 2, 2003");
    await noSideScroll(page);
    await expectNoA11yViolations(page);
  });

  test("a claim's own URL opens straight to it", async ({ page }) => {
    await page.goto("/principles?claim=copper_gold_up_10y_up");
    const panel = page.getByTestId("detail-panel");
    await expect(panel.getByTestId("claim-detail")).toHaveAttribute("data-claim", "copper_gold_up_10y_up");
    await expect(panel.getByTestId("last5-day")).toHaveAttribute("href", "/days/2024-07-16");
  });
});

test.describe("industries", () => {
  test("ratios lead with the 20-session change, then where they sit in the year", async ({ page }) => {
    await page.goto("/industries");
    await expect(page.getByRole("heading", { level: 1, name: "Industries and commodities" })).toBeVisible();
    await expect(page.getByRole("navigation", { name: "Pages" }).getByRole("link", { name: "Industries" })).toHaveAttribute("aria-current", "page");
    const tiles = page.getByTestId("ratio");
    await expect(tiles).toHaveCount(5);
    await expect(tiles.first()).toContainText(/over 20 sessions/);
    await expect(tiles.first()).toContainText(/percentile of the past year/);
    await expect(tiles.first()).toContainText(/as of this snapshot/);
    await expect(page.getByTestId("industries-missing").filter({ hasText: "CPER/GLD" })).toContainText("CPER/GLD: not shown tonight, no close for CPER");
    await noSideScroll(page);
    await expectNoA11yViolations(page);
  });

  test("returns: own or against the S&P 500, sortable, with an old basis and a missing figure said beside them", async ({ page }) => {
    await page.goto("/industries");
    const table = page.getByTestId("returns-table");
    await expect(table.locator("tbody tr[data-ticker]")).toHaveCount(34);
    await expect(table.locator("tr[data-ticker=KRE]").getByTestId("basis-stale")).toHaveText("Old price basis");
    await expect(page.getByTestId("fund-note").first()).toContainText("Regional banks (KRE): Prices on an old basis since Nov 29, 2024");
    await expect(page.getByTestId("returns")).toContainText("Cybersecurity (HACK), year to date: no close in the prior year.");
    await expect(page.getByTestId("industries-missing").filter({ hasText: "XOP" })).toContainText("XOP: not shown tonight");

    await page.getByTestId("returns").getByRole("link", { name: "Against the S&P 500" }).click();
    await expect(page).toHaveURL(/view=rel/);
    await expect(page.getByTestId("returns").getByRole("link", { name: "Against the S&P 500" })).toHaveAttribute("aria-current", "true");
    await expect(table.locator("tr[data-ticker=XLC] td").first()).toContainText(" pp");

    await page.getByRole("link", { name: "Year to date" }).click();
    await expect(page).toHaveURL(/view=rel&sort=ytd/);
    await expect(table.locator("th[aria-sort=descending]")).toHaveCount(1);
    // A missing value sorts last in its group.
    const industries = await table.locator("tbody").nth(1).locator("tr[data-ticker]").evaluateAll((r) => r.map((x) => x.getAttribute("data-ticker")));
    expect(industries.at(-1)).toBe("HACK");
    await expectNoA11yViolations(page);
  });

  test("sensitivities say they are co-movement, not cause, in either window", async ({ page }) => {
    await page.goto("/industries");
    const sens = page.getByTestId("sensitivities");
    await expect(sens.getByTestId("sens-label")).toHaveText("Measured co-movement, not cause.");
    await expect(sens.getByTestId("sens-label")).toBeVisible();
    await expect(sens.getByTestId("sens-table")).toHaveAttribute("data-window", "w250");
    await expect(sens.locator("tr[data-ticker=HACK] td[data-too-few]").first()).toContainText("too few");

    await sens.getByRole("link", { name: "Past 60 sessions" }).click();
    await expect(page).toHaveURL(/window=60/);
    await expect(sens.getByTestId("sens-table")).toHaveAttribute("data-window", "w60");
    await expect(sens.getByTestId("sens-label")).toBeVisible();
    await expect(sens.getByTestId("sens-label")).toHaveText("Measured co-movement, not cause.");
    await noSideScroll(page);
    await expectNoA11yViolations(page);
  });
});
