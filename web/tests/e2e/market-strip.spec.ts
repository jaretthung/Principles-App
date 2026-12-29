import { expect, test, type Page } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { A11Y_TAGS } from "./a11y";
import { practiceOff } from "./practice";
import packs from "../../fixtures/briefs.json" with { type: "json" };

// Markets today: the pack's display.glance as rows on one shared axis, at the top of the day,
// before anyone's story of why. Facts only, so practice mode never holds it back.

const DAY = "2024-07-16";
const rowsOf = (date: string) =>
  (packs.briefs.find((b) => b.date === date)!.data_pack as unknown as { display: { glance: { rows: { id: string }[] } } }).display.glance.rows;

async function expectNoA11yViolations(page: Page) {
  const results = await new AxeBuilder({ page }).include("[data-testid=market-strip]").withTags(A11Y_TAGS).analyze();
  expect(results.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`)).toEqual([]);
}

/** Document order, as a screen reader and a narrow screen follow it. */
const at = (page: Page, selector: string) =>
  page.locator(selector).first().evaluate((e) => [...document.querySelectorAll("*")].indexOf(e));

test("Markets today sits under the section nav, before the story and the cards, with every row in the pack's order", async ({ page }) => {
  await page.goto(`/days/${DAY}`);
  const strip = page.getByTestId("market-strip");
  await expect(strip.getByRole("heading", { level: 2, name: "Markets on Jul 16" })).toBeVisible();
  await expect(strip.getByTestId("strip-legend")).toContainText("Blue dots rose, orange dots fell, by more than one usual daily swing.");
  const order = [
    await at(page, ".section-nav"), await at(page, "[data-testid=market-strip]"),
    await at(page, "[data-testid=brief]"), await at(page, "[data-testid=cards]"),
  ];
  expect([...order].sort((a, b) => a - b)).toEqual(order);
  await expect(page.getByTestId("key-numbers")).toHaveCount(0);

  const rows = strip.getByTestId("strip-row");
  const ids = rowsOf(DAY).map((r) => r.id);
  expect(ids).toEqual(["SPY", "QQQ", "IWM", "RSP", "DGS2", "DGS10", "2s10s", "UUP", "HYG-IEF", "USO", "GLD", "VIX"]);
  expect(await rows.evaluateAll((els) => els.map((e) => (e as HTMLElement).dataset.id))).toEqual(ids);
  await expectNoA11yViolations(page);
});

test("a row reads as one sentence: the full name, the change, and how unusual it was", async ({ page }, info) => {
  await page.goto(`/days/${DAY}`);
  const spy = page.locator("[data-testid=strip-row][data-id=SPY]");
  await expect(spy).toContainText(
    "S&P 500 (SPY): down 4.42%. Robust z −5.1, past the drawn scale. As extreme on 11 of the past 2,520 days (about 1 in 230, since 2014).",
  );
  await expect(spy.getByTestId("strip-change")).toHaveText("−4.42%");
  // A fund's level is an adjusted close, so it is not shown; the change is the fact.
  await expect(spy.getByTestId("strip-level")).toHaveCount(0);
  await expect(spy).toHaveAttribute("data-tone", "down");
  await expect(spy.getByTestId("strip-beyond")).toHaveCount(1);
  // The counts always show beside a rate; on wide screens (two blocks) the rate is the part that goes.
  await expect(spy.getByTestId("strip-counts")).toHaveText("11 of 2,520 days");
  if (info.project.name === "mobile-320") await expect(spy.getByTestId("strip-rarity")).toHaveText("≈\u00a01 in 230 · 11 of 2,520 days");
  else await expect(spy.getByTestId("strip-rate")).toBeHidden();
  // No score for the day: no mark, and the sentence says so.
  const ten = page.locator("[data-testid=strip-row][data-id=DGS10]");
  await expect(ten.getByTestId("strip-mark")).toHaveCount(0);
  await expect(ten).toContainText("10-year Treasury yield: at 6.00%, unchanged. No score for the day.");
});

test("practice mode never holds Markets today back, and it is the same without the page's code", async ({ page }) => {
  await page.goto(`/days/${DAY}`);
  await expect(page.locator("html")).toHaveAttribute("data-hide-why", "");
  await expect(page.getByTestId("market-strip")).toBeVisible();
  await expect(page.getByTestId("strip-mark")).toHaveCount(11);
  await practiceOff(page);
  await page.goto(`/days/${DAY}`);
  await expect(page.getByTestId("market-strip")).toBeVisible();
  await expect(page.getByTestId("strip-mark")).toHaveCount(11);
});

test.describe("without JavaScript", () => {
  test.use({ javaScriptEnabled: false });
  test("the strip is all there: it is drawn on the server", async ({ page }) => {
    await page.goto(`/days/${DAY}`);
    await expect(page.getByTestId("strip-row")).toHaveCount(12);
    await expect(page.getByTestId("strip-mark")).toHaveCount(11);
  });
});

test("the axis is shared: every row's centre line is at the same x within a block, and nothing scrolls sideways", async ({ page }, info) => {
  await page.goto(`/days/${DAY}`);
  const centres = await page.locator(".mstrip__centre").evaluateAll((ls) => ls.map((l) => Math.round(l.getBoundingClientRect().x)));
  const width = await page.evaluate(() => [document.documentElement.scrollWidth, document.documentElement.clientWidth]);
  expect(width[0]).toBeLessThanOrEqual(width[1]!);
  if (info.project.name === "mobile-320") {
    // One column of twelve on a phone.
    expect(new Set(centres).size).toBe(1);
  } else {
    // Two blocks of six side by side, filled down each column first: SPY to DGS10, then 2s10s to VIX.
    expect(new Set(centres.slice(0, 6)).size).toBe(1);
    expect(new Set(centres.slice(6)).size).toBe(1);
    expect(centres[6]).toBeGreaterThan(centres[0]!);
  }
});

test("a row is one line unless it carries a rarity badge or an earlier day's date, which take a second", async ({ page }) => {
  for (const day of ["2024-05-07", DAY]) {
    await page.goto(`/days/${day}`);
    const rows = await page.getByTestId("strip-row").evaluateAll((els) => els.map((e) => ({
      h: e.getBoundingClientRect().height, extra: !!e.querySelector("[data-testid=strip-rarity], [data-testid=strip-from]"),
    })));
    expect(rows).toHaveLength(12);
    for (const r of rows) expect(r.h).toBeLessThanOrEqual(r.extra ? 56 : 32);
  }
});
