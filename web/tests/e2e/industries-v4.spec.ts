import { expect, test, type Page } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { A11Y_TAGS } from "./a11y";
import v4 from "../../fixtures/industries-v4.json" with { type: "json" };
import { DRIVERS, WINDOWS } from "../../lib/industries";

// The industries page on the build session's industries/4 board (fixtures/industries-v4.json, synthetic), served on
// 3115 by MCA_INDUSTRIES_SAMPLE=v4. industries/4 keeps every field the page shows from /3, so the page draws it as
// /3: grey on each figure's beta_within_2se, the Returns table's 60-close line and its How unusual view. Nothing
// /4-only is read yet (the driver view will). Every count below is read from the fixture, per window and per driver:
// no column is assumed to have a rate.
const V4 = "http://localhost:3115";
test.use({ baseURL: V4 });

type SensCell = { beta: number | null; too_few?: boolean; beta_within_2se?: boolean | null };
type Score = { n_history: number; n_as_extreme: number | null };
const board = v4.industry_board[0]!.board as unknown as {
  version: string; typical_text: string; closes_60_text: string;
  funds: { ticker: string; sens: Record<(typeof WINDOWS)[number], Record<string, SensCell | undefined>>; score: Record<"d1", Score> }[];
};

async function expectNoA11yViolations(page: Page) {
  await expect(page).toHaveTitle(/\S/);
  await page.evaluate(() => Promise.all(document.getAnimations().map((a) => a.finished)));
  const results = await new AxeBuilder({ page }).withTags(A11Y_TAGS).analyze();
  expect(results.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`)).toEqual([]);
}

async function noSideScroll(page: Page) {
  const [scroll, width] = await page.evaluate(() => [document.documentElement.scrollWidth, window.innerWidth]);
  expect(scroll).toBeLessThanOrEqual(width);
}

test("the board is industries/4", () => {
  expect(board.version).toBe("industries/4");
});

for (const w of WINDOWS) {
  test(`industries/4, ${w}: each driver's figures grey on the board's flag, coloured otherwise, too few said; the flag's words`, async ({ page }) => {
    await page.goto(w === "w60" ? "/industries?window=60" : "/industries");
    const sens = page.getByTestId("sensitivities");
    const table = sens.getByTestId("sens-table");
    await expect(table).toHaveAttribute("data-window", w);
    for (const [i, d] of DRIVERS.entries()) {
      const cells = board.funds.map((f) => f.sens[w]?.[d]).filter((s): s is SensCell => !!s);
      const col = (state: string) => table.locator(`tr[data-ticker] td.sens:nth-of-type(${i + 1})[data-state=${state}]`);
      await expect(col("grey"), `${w} ${d} grey`).toHaveCount(cells.filter((s) => !s.too_few && s.beta_within_2se === true).length);
      await expect(col("clear"), `${w} ${d} clear`).toHaveCount(cells.filter((s) => !s.too_few && s.beta_within_2se === false).length);
      await expect(col("few"), `${w} ${d} too few`).toHaveCount(cells.filter((s) => s.too_few).length);
    }
    await expect(table.locator("td[data-state=na], td[data-state=plain]")).toHaveCount(0);
    await expect(sens).not.toContainText("How these figures are marked is not available");
    await expect(sens.getByTestId("sens-legend")).toContainText("Grey: too weak to tell apart from noise over this window.");
    await sens.getByTestId("sens-how").getByText("How this is decided").click();
    await expect(sens.getByTestId("sens-how")).toContainText("A figure is grey when it lies within two standard errors of zero.");
    await noSideScroll(page);
    await expectNoA11yViolations(page);
  });
}

test("industries/4: How unusual and its sort as on /3; a different-length history listed last; nothing /4-only printed", async ({ page }) => {
  await page.goto("/industries?view=unusual&sort=d1");
  const returns = page.getByTestId("returns");
  const table = returns.getByTestId("returns-table");
  await expect(table).toHaveAttribute("data-view", "unusual");
  await expect(table.locator("th[aria-sort=ascending]")).toHaveCount(1);
  // The funds whose 1-day count is over a history of another length than most: each is listed last in its group.
  const lengths = board.funds.map((f) => f.score.d1.n_history);
  const shared = [...new Set(lengths)].sort((a, b) => lengths.filter((x) => x === b).length - lengths.filter((x) => x === a).length)[0]!;
  const other = board.funds.filter((f) => f.score.d1.n_history !== shared).map((f) => f.ticker);
  expect(other.length).toBeGreaterThan(0);
  for (const t of other) {
    const group = table.locator("tbody").filter({ has: page.locator(`tr[data-ticker=${t}]`) });
    await expect(group.locator("tr[data-ticker]").last()).toHaveAttribute("data-ticker", t);
  }
  await expect(returns.getByTestId("other-length-note")).toBeVisible();
  const body = await page.locator("main").innerText();
  expect(body).not.toContain(board.typical_text.slice(0, 40));
  expect(body).not.toContain(board.closes_60_text.slice(0, 40));
  expect(body).not.toMatch(/typical move|per typical/i);
  if (test.info().project.name === "ind4-desktop") {
    await expect(page.getByTestId("fund-spark").locator("svg path")).toHaveCount(board.funds.length);
  }
  await noSideScroll(page);
  await expectNoA11yViolations(page);
});
