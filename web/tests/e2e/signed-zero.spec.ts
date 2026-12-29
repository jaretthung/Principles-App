import { expect, test, type Page } from "@playwright/test";
import fixtures from "../../fixtures/briefs.json" with { type: "json" };
import lib from "../../fixtures/library.json" with { type: "json" };
import { printedSign } from "../../lib/format";
import { practiceOff } from "./practice";

// A sign claims a direction, so a figure that prints as zero carries none (lib/format.ts signed()). 2024-12-03's
// matched conditions store the 10-year minus 2-year gap's 20-day change as −0.11 bp: it prints "0 bp", never "+0 bp".
const DAY = "/days/2024-12-03";
const features = fixtures.briefs.find((b) => b.date === "2024-12-03")!.data_pack.features as Record<string, number>;

/** The matched-conditions row for a measure, in the open panel, with its disclosure opened. */
async function conditionCell(page: Page, key: string) {
  const panel = page.getByTestId("detail-panel");
  await panel.getByText("This day’s conditions, as matched").click();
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

// The same for a mark: a claim chart's point follows its move as the cases table prints it. cpi_hot_spx_down stores
// SPY's move on 2011-10-26 as 0.0008%, which prints 0.00%: the flat mark, never the up one.
const CLAIM = "cpi_hot_spx_down";
type Outcome = { date: string; move: number | null };
type Entry = { id: string; history: { outcomes: Outcome[] }; since_added?: { outcomes?: Outcome[] } | null };
const entry = (lib.library_board[0]!.board.entries as unknown as Entry[]).find((e) => e.id === CLAIM)!;
const moves = [...entry.history.outcomes, ...(entry.since_added?.outcomes ?? [])].map((o) => o.move).filter((m): m is number => typeof m === "number");

async function expectFlatPoint(page: Page) {
  const panel = page.getByTestId("detail-panel");
  const chart = panel.getByTestId("cases-chart");
  // As many flat, up and down marks as the moves print zero, plus and minus at the table's two places.
  const by = (k: -1 | 0 | 1) => moves.filter((m) => printedSign(m, 2) === k).length;
  await expect(chart.locator("circle.cases__pt--flat")).toHaveCount(by(0));
  await expect(chart.locator("circle.cases__pt--up")).toHaveCount(by(1));
  await expect(chart.locator("circle.cases__pt--down")).toHaveCount(by(-1));
  await panel.getByTestId("cases-table").locator("summary").click();
  await expect(panel.getByTestId("cases-table").locator("tbody tr").filter({ hasText: "Oct 26, 2011" })).toContainText("0.00%");
}

test("a claim chart point whose move prints as zero is the flat mark; its neighbours keep theirs", async ({ page }) => {
  // The stored values first: the claim is in %, its 2011-10-26 move is 0.0008 (prints 0.00%), and it is the only one.
  expect((lib.library_versions as unknown as { id: string; units: string }[]).find((v) => v.id === CLAIM)!.units).toBe("%");
  expect(entry.history.outcomes.find((o) => o.date === "2011-10-26")!.move).toBe(0.0008);
  expect(moves.filter((m) => printedSign(m, 2) === 0)).toEqual([0.0008]);

  await practiceOff(page);
  await page.goto(`/principles?claim=${CLAIM}`);
  await expectFlatPoint(page);
});

test("the same, with the claim opened by a click from the list (client navigation)", async ({ page }) => {
  await practiceOff(page);
  await page.goto("/principles");
  await page.locator(`[data-testid=claim-row][data-claim=${CLAIM}]`).getByRole("link").first().click();
  await expect(page).toHaveURL(new RegExp(`\\?claim=${CLAIM}$`));
  await expectFlatPoint(page);
});
