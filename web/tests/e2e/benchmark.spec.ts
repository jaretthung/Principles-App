import { expect, test, type Page } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { A11Y_TAGS } from "./a11y";
import packs from "../../fixtures/briefs.json" with { type: "json" };

// Whether the index funds tracked their indexes (data_pack.benchmark), one fixture day per state:
//   2024-10-11  a gap today        -> a notice, before the cards
//   2024-12-03  a gap earlier only -> one quiet dated line, the detail behind a disclosure
//   2024-05-07  not checked        -> one quiet line saying so
//   2023-12-19, 2024-07-16  ok     -> nothing at all
type Bm = { state: string; state_today?: string };
const stateOf = (date: string) => packs.briefs.find((b) => b.date === date)!.data_pack.benchmark as unknown as Bm;
const NOTICES = ["benchmark-gap", "benchmark-earlier", "benchmark-unchecked"];

async function expectNoA11yViolations(page: Page) {
  // Let a detail panel finish sliding in: mid-fade, text is measured at part opacity.
  await page.evaluate(() => Promise.all(document.getAnimations().map((a) => a.finished)));
  const results = await new AxeBuilder({ page }).withTags(A11Y_TAGS).analyze();
  expect(results.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`)).toEqual([]);
}

/** Only `testId` of the three benchmark notices is on the page (or none, when testId is null). */
async function expectOnly(page: Page, testId: string | null) {
  for (const id of NOTICES) await expect(page.getByTestId(id), id).toHaveCount(id === testId ? 1 : 0);
}

test("a gap today is a compact notice above the cards, with today's sentence", async ({ page }) => {
  expect(stateOf("2024-10-11")).toMatchObject({ state: "gap", state_today: "gap" });
  await page.goto("/days/2024-10-11");
  await expectOnly(page, "benchmark-gap");
  const notice = page.getByTestId("benchmark-gap");
  await expect(notice.getByRole("heading", { level: 2 })).toHaveText("SPY parted from its index today");
  // One gap, measured two ways: against the index rebuilt from its members, and as FRED publishes it.
  await expect(notice.locator("li")).toHaveCount(2);
  await expect(notice.locator("li").nth(0)).toHaveText("SPY closed 0.61% below the S&P 500 (SPY +2.58%, S&P 500 +3.19%, rebuilt from its members).");
  await expect(notice.locator("li").nth(1)).toContainText("as published by FRED (SP500))");
  await expect(notice).toContainText("The checks use SPY as a stand-in for the S&P 500");
  // A gap today changes how to read the cards, so it comes before them.
  const before = await page.evaluate(() => {
    const n = document.querySelector('[data-testid="benchmark-gap"]')!;
    return n.compareDocumentPosition(document.querySelector('[data-testid="cards"]')!) & Node.DOCUMENT_POSITION_FOLLOWING;
  });
  expect(before).toBeTruthy();
  await expectNoA11yViolations(page);
});

test("a gap on an earlier day only is one dated line, with the detail behind a disclosure", async ({ page }) => {
  expect(stateOf("2024-12-03")).toMatchObject({ state: "gap", state_today: "ok" });
  await page.goto("/days/2024-12-03");
  await expectOnly(page, "benchmark-earlier");
  // In the closed notices line above the cards, which names it.
  const notices = page.getByTestId("day-notices");
  await expect(notices.getByTestId("day-notices-summary")).toContainText("a benchmark fund parted from its index on an earlier day");
  const line = page.getByTestId("benchmark-earlier");
  await expect(line).toBeHidden();
  await notices.getByTestId("day-notices-summary").click();
  await expect(line).toBeVisible();
  await expect(line.locator(".benchmark-earlier__title")).toHaveText("SPY matched its index today; it parted on Nov 29.");
  // Not a warning: no heading, no alert, and the detail starts closed.
  await expect(line.getByRole("heading")).toHaveCount(0);
  await expect(page.locator("main").getByRole("alert")).toHaveCount(0);
  const details = line.locator("details");
  await expect(details).not.toHaveAttribute("open", "");
  await expect(line.locator("li").first()).toBeHidden();

  // The disclosure opens from the keyboard and shows the dated sentence.
  const summary = line.getByText("Show the earlier gap", { exact: true });
  await summary.focus();
  await page.keyboard.press("Enter");
  await expect(details).toHaveAttribute("open", "");
  await expect(line).toContainText(/Earlier, between \w+, Nov 27 and \w+, Dec 3:/);
  // The one earlier gap, measured two ways, each dated.
  await expect(line.locator("li")).toHaveCount(2);
  for (const t of await line.locator("li time").all()) await expect(t).toHaveAttribute("datetime", "2024-11-29");
  await expect(line.locator("li").nth(0)).toHaveText("Nov 29, 2024: SPY closed 0.57% below the S&P 500 (SPY −1.12%, S&P 500 −0.56%, rebuilt from its members).");
  await expect(line.locator("li").nth(1)).toContainText("as published by FRED (SP500))");
  // Opening it scrolled the page; where the scroll stopped, a tile's name can sit under the sticky section links,
  // which axe's target-size rule counts as obscured. Check the page as it loads, with the disclosure still open.
  await page.evaluate(() => window.scrollTo(0, 0));
  await expectNoA11yViolations(page);
});

test("a day that could not be checked says so in one quiet line", async ({ page }) => {
  expect(stateOf("2024-05-07")).toMatchObject({ state: "unchecked" });
  await page.goto("/days/2024-05-07");
  await expectOnly(page, "benchmark-unchecked");
  // Only SPY could not be checked; the funds that were are named too.
  await expect(page.getByTestId("benchmark-unchecked")).toHaveText(
    "Benchmark not yet checked: it is not known yet whether SPY tracked its index today. QQQ and DIA matched theirs.",
  );
  await expect(page.locator("main").getByRole("alert")).toHaveCount(0);
  await expectNoA11yViolations(page);
});

for (const date of ["2023-12-19", "2024-07-16"]) {
  test(`on ${date} the funds tracked their indexes, and no benchmark notice shows`, async ({ page }) => {
    expect(stateOf(date)).toMatchObject({ state: "ok" });
    await page.goto(`/days/${date}`);
    await expectOnly(page, null);
    await expect(page.locator("main")).not.toContainText("parted from its index");
  });
}
