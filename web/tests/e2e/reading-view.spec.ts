import { expect, test, type Page } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { A11Y_TAGS } from "./a11y";
import { settled } from "./settled";
import { practiceOff } from "./practice";
import fixtures from "../../fixtures/briefs.json" with { type: "json" };

const days = fixtures.briefs.map((b) => ({
  date: b.date,
  verdict: b.data_pack.chance.verdict,
  tests: b.data_pack.chance.tests,
  cards: b.data_pack.cards.length,
}));

async function expectNoA11yViolations(page: Page) {
  // Let a detail panel finish sliding in: mid-fade, text is measured at part opacity.
  await settled(page);
  const results = await new AxeBuilder({ page }).withTags(A11Y_TAGS).analyze();
  expect(results.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`)).toEqual([]);
}

/** Open every disclosure, so checks see the whole page, not just its closed summaries. */
async function openAll(page: Page) {
  await page.evaluate(() => document.querySelectorAll("details").forEach((d) => { d.open = true; }));
}

async function expectNoSidewaysScroll(page: Page) {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(overflow).toBeLessThanOrEqual(0);
}

test("day list shows every day with its verdict and flags against chance", async ({ page }) => {
  await page.goto("/days");
  await expect(page).toHaveTitle(/Trading days/);
  await expect(page.getByTestId("day-row")).toHaveCount(days.length);
  await expect(page.getByTestId("synthetic-note")).toBeVisible();
  await expectNoSidewaysScroll(page);
  await expectNoA11yViolations(page);
});

test("at 320px every table and chart fits without sideways scrolling, in every panel", async ({ page }, info) => {
  test.skip(info.project.name !== "mobile-320", "narrow screens only");
  test.setTimeout(180_000);
  const fits = async () =>
    page.evaluate(() => [...document.querySelectorAll<HTMLElement>("[data-fit]")].map((e) => e.scrollWidth - e.clientWidth));
  await page.goto("/days");
  expect(await fits()).toEqual([0]);
  for (const b of fixtures.briefs) {
    const urls = [
      `/days/${b.date}`,
      ...b.data_pack.cards.map((c) => `/days/${b.date}?card=${c.id}`),
      ...["glance", "sectors", "drivers", "movers", "together", "events", "analogs", "edges", "next", "checks"].map((r) => `/days/${b.date}?ref=${r}`),
    ];
    let measured = 0;
    for (const url of urls) {
      await page.goto(url);
      await openAll(page);
      const widths = await fits();
      measured += widths.length;
      expect(widths.every((w) => w === 0), `${url}: ${widths.join(", ")}`).toBe(true);
      await expectNoSidewaysScroll(page);
    }
    expect(measured).toBeGreaterThan(1);
  }
});

test("filtering by verdict keeps only those days", async ({ page }) => {
  await page.goto("/days");
  await page.getByRole("link", { name: "Quiet", exact: true }).click();
  await expect(page).toHaveURL(/verdict=quiet/);
  await expect(page.getByTestId("day-row")).toHaveCount(days.filter((d) => d.verdict === "quiet").length);
  await expect(page.getByRole("link", { name: "Quiet", exact: true })).toHaveAttribute("aria-current", "page");
});

test("a row opens its day", async ({ page }) => {
  await page.goto("/days");
  const first = days[0]!;
  await page.getByTestId("day-row").first().getByRole("link").click();
  await expect(page).toHaveURL(new RegExp(`/days/${first.date}$`));
});

for (const d of days) {
  test(`${d.date} (${d.verdict}) renders from the data pack`, async ({ page }) => {
    await page.goto(`/days/${d.date}`);
    await expect(page.locator("h1")).toBeVisible();
    await expect(page.getByTestId("test-grid").locator("span")).toHaveCount(d.tests);
    await expect(page.locator("article.tile")).toHaveCount(d.cards);
    await expect(page.locator(".ref-tiles > li")).toHaveCount(10);
    await openAll(page);
    const text = await page.locator("main").innerText();
    expect(text).not.toMatch(/undefined|NaN|\[object Object\]/);
    // Negative numbers use the true minus sign, never a hyphen before a digit.
    expect(text).not.toMatch(/(^|\s)-\d/m);
    await expectNoSidewaysScroll(page);
    await expectNoA11yViolations(page);
  });
}

test("a quiet day says 'within chance' on the panel and over the cards", async ({ page }) => {
  const quiet = days.find((d) => d.verdict === "quiet" && d.cards > 0)!;
  await page.goto(`/days/${quiet.date}`);
  await expect(page.getByTestId("verdict-meaning")).toContainText("Within what chance alone produces");
  await expect(page.getByRole("heading", { level: 2, name: /within chance/ })).toBeVisible();
  // Said once, by the chance panel, not on every card.
  await expect(page.getByTestId("chance-caveat")).toHaveCount(1);
  await expect(page.getByTestId("chance-caveat")).toBeVisible();
  await expect(page.getByTestId("cards")).not.toContainText("turn up by chance alone");
});

test("an unusual day does not use the quiet wording", async ({ page }) => {
  const unusual = days.find((d) => d.verdict === "unusual")!;
  await page.goto(`/days/${unusual.date}`);
  await expect(page.getByTestId("verdict-meaning")).toContainText("Far more flags than chance");
  await expect(page.getByTestId("chance-caveat")).toHaveCount(0);
});

test("details open with the keyboard", async ({ page }) => {
  await page.goto(`/days/${days[0]!.date}`);
  const summary = page.locator("details.by-check > summary");
  await summary.focus();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("region", { name: "Tests and flags by check" })).toBeVisible();
});

test("a stock card shows its move in parts and what followed similar days", async ({ page }) => {
  // Practice mode is on: the parts of the move are arithmetic to guess with, and stand before the call.
  await page.goto("/days/2024-10-11?card=size-acn");
  const card = page.getByTestId("detail-panel");
  await expect(card.getByRole("heading", { name: "The move in parts" })).toBeVisible();
  await expect(card.getByTestId("split-bar")).toContainText("Left over");
  for (const waits of [card.getByTestId("card-why"), card.getByText("Grouped with 7 related moves")]) {
    await expect(waits).toBeAttached();
    await expect(waits).toBeHidden();
  }
  await expect(card.getByRole("heading", { name: "What usually followed days like this" })).toBeVisible();
  // The chart above marks every such day; this block counts those well apart, and says both numbers.
  await expect(card.getByTestId("price-history")).toContainText("All 23 similar days on this chart");
  await expect(card.getByTestId("trigger-count")).toHaveText(/: 23 past days since \d{4}\. 17 are counted here, the latest of them on .+: a day less than 20 trading days after one already counted is left out, because days that close together are not separate cases\.$/);
  // The short form in the open; the ranges, and 60 trading days, behind one line.
  await expect(card.getByTestId("trigger-short").getByRole("listitem")).toHaveText([/^After 1 trading day, /, /^After 5 trading days, /, /^After 20 trading days, /]);
  await expect(card.getByTestId("chance-line")).toBeVisible();
  await expect(card.getByTestId("range-rows")).toBeHidden();
  await card.getByText("See the usual range, 60 trading days and the days themselves").click();
  await expect(card.getByTestId("range-rows")).toBeVisible();
  await expect(card.getByTestId("range-rows")).toContainText("After 60 trading days");
  await expect(card.getByTestId("small-n")).toHaveCount(0);
});

test("a volume card's price trigger is labelled, and few past cases carry a warning", async ({ page }) => {
  await page.goto("/days/2024-07-16?card=volume-lqd");
  const card = page.getByTestId("detail-panel");
  await expect(card.getByRole("heading", { name: "What usually followed days the price also moved sharply" })).toBeVisible();
  await expect(card.getByTestId("small-n")).toHaveText("Only 9 past cases. Too few to lean on, so no range is drawn.", { useInnerText: true });
  await expect(card.getByTestId("range-rows")).toHaveCount(0);
  await expect(card.getByTestId("trigger-short")).toHaveCount(0);
  await expect(card.getByTestId("trigger-cases")).toBeHidden();
  await card.getByText("See each of them, and what came next").click();
  await expect(card.getByTestId("trigger-cases")).toBeVisible();
  await expect(card.getByTestId("trigger-cases").locator("li")).toHaveCount(9);
  await expect(card.getByTestId("trigger-all-days")).toContainText("For comparison, all days rose");
});

test("each day-list link names the full date, year included", async ({ page }) => {
  await page.goto("/days");
  await expect(page.getByRole("link", { name: "Tue, Dec 3, 2024", exact: true })).toBeVisible();
});

// The fund-index check's states each have a fixture day: see benchmark.spec.ts.

test("an unknown day explains itself", async ({ page }) => {
  const res = await page.goto("/days/1999-01-04");
  expect(res?.status()).toBe(404);
  await expect(page.getByRole("heading", { name: "No brief for that day" })).toBeVisible();
});
