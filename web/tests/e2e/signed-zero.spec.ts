import { expect, test, type Page } from "@playwright/test";
import fixtures from "../../fixtures/briefs.json" with { type: "json" };

// A sign claims a direction, so a figure that prints as zero carries none (lib/format.ts signed()). 2024-12-03's
// matched conditions store the 10-year minus 2-year gap's 20-day change as −0.11 bp: it prints "0 bp", never "+0 bp".
const DAY = "/days/2024-12-03";
const features = fixtures.briefs.find((b) => b.date === "2024-12-03")!.data_pack.features as Record<string, number>;

/** The matched-conditions row for a measure, in the open panel, with its disclosure opened. */
async function conditionCell(page: Page, key: string) {
  const panel = page.getByTestId("detail-panel");
  await panel.getByText("Today’s conditions, as matched").click();
  return panel.locator(`tr[data-feature="${key}"] td`);
}

async function expectZeroUnsigned(page: Page) {
  await expect(await conditionCell(page, "curve_chg_20d_bp")).toHaveText("0 bp");
  // A neighbour that prints non-zero keeps its sign.
  await expect(page.getByTestId("detail-panel").locator('tr[data-feature="hy_oas_chg_20d_bp"] td')).toHaveText("−1 bp");
}

test("a change that prints as zero carries no sign, from either side of zero", async ({ page }) => {
  // The stored values first: −0.11 bp rounds to zero at whole basis points; −0.90 bp does not.
  expect(features.curve_chg_20d_bp).toBeCloseTo(-0.11, 2);
  expect(features.hy_oas_chg_20d_bp).toBeCloseTo(-0.9, 1);

  await page.goto(`${DAY}?ref=analogs`);
  await expectZeroUnsigned(page);
});

test("the same, reached by a click from the day page (client navigation)", async ({ page }) => {
  await page.goto(DAY);
  await page.getByTestId("ctx-analogs").getByRole("link").click();
  await expect(page).toHaveURL(/\?ref=analogs$/);
  await expect(page.getByTestId("detail-panel")).toBeVisible();
  await expectZeroUnsigned(page);
});
