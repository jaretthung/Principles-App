import { expect, test, type Page } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import fixtures from "../../fixtures/briefs.json" with { type: "json" };

const days = fixtures.briefs.map((b) => ({
  date: b.date,
  verdict: b.data_pack.chance.verdict,
  tests: b.data_pack.chance.tests,
  cards: b.data_pack.cards.length,
}));

async function expectNoA11yViolations(page: Page) {
  const results = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"]).analyze();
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

test("at 320px every table and chart fits without sideways scrolling, with every section open", async ({ page }, info) => {
  test.skip(info.project.name !== "mobile-320", "narrow screens only");
  const fits = async () =>
    page.evaluate(() => [...document.querySelectorAll<HTMLElement>("[data-fit]")].map((e) => e.scrollWidth - e.clientWidth));
  await page.goto("/days");
  expect(await fits()).toEqual([0]);
  for (const d of days) {
    await page.goto(`/days/${d.date}`);
    await openAll(page);
    const widths = await fits();
    expect(widths.length).toBeGreaterThan(1);
    expect(widths.every((w) => w === 0), `${d.date}: ${widths.join(", ")}`).toBe(true);
    await expectNoSidewaysScroll(page);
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
    await expect(page.locator("article.card")).toHaveCount(d.cards);
    await expect(page.locator("details.ctx")).toHaveCount(9);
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
  await expect(page.getByTestId("card-chance-note")).toHaveCount(quiet.cards);
});

test("an unusual day does not use the quiet wording", async ({ page }) => {
  const unusual = days.find((d) => d.verdict === "unusual")!;
  await page.goto(`/days/${unusual.date}`);
  await expect(page.getByTestId("verdict-meaning")).toContainText("Far more flags than chance");
  await expect(page.getByTestId("card-chance-note")).toHaveCount(0);
});

test("details open with the keyboard", async ({ page }) => {
  await page.goto(`/days/${days[0]!.date}`);
  const summary = page.locator("details.by-check > summary");
  await summary.focus();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("region", { name: "Tests and flags by check" })).toBeVisible();
});

test("the nine context sections start closed and open with the keyboard", async ({ page }) => {
  await page.goto(`/days/${days[0]!.date}`);
  const sections = page.locator("details.ctx");
  await expect(sections).toHaveCount(9);
  expect(await sections.evaluateAll((els) => els.filter((e) => (e as HTMLDetailsElement).open).length)).toBe(0);
  await page.locator("#ctx-sectors > summary").focus();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("region", { name: "Sectors" })).toBeVisible();
});

test("a stock card shows where its move came from and what followed similar days", async ({ page }) => {
  await page.goto("/days/2024-10-11");
  const card = page.locator('[data-card-id="size-acn"]');
  await expect(card.getByRole("heading", { name: "Where the move came from" })).toBeVisible();
  await expect(card.getByTestId("split-bar")).toContainText("ACN itself");
  await expect(card.getByRole("heading", { name: "Past days like this" })).toBeVisible();
  await expect(card.getByTestId("range-rows")).toContainText("After 60 trading days");
  await expect(card.getByTestId("small-n")).toHaveCount(0);
});

test("a volume card's price trigger is labelled, and few past cases carry a warning", async ({ page }) => {
  await page.goto("/days/2024-07-16");
  const card = page.locator('[data-card-id="volume-lqd"]');
  await expect(card.getByRole("heading", { name: "The price also moved sharply" })).toBeVisible();
  await expect(card.getByTestId("small-n")).toHaveText("Only 9 past cases. Too few to lean on, so no range is drawn.");
  await expect(card.getByTestId("range-rows")).toHaveCount(0);
  await expect(card.getByTestId("trigger-cases").locator("li")).toHaveCount(9);
  await expect(card.getByTestId("trigger-all-days")).toContainText("For comparison, all days rose");
});

test("each day-list link names the full date, year included", async ({ page }) => {
  await page.goto("/days");
  await expect(page.getByRole("link", { name: "Tue, Dec 3, 2024", exact: true })).toBeVisible();
});

test("a fund-index gap shows today's sentence; a day with none shows nothing", async ({ page }) => {
  await page.goto("/days/2024-07-16");
  await expect(page.getByTestId("benchmark-gap")).toContainText("SPY closed 0.87% above the S&P 500");
  await expect(page.getByTestId("benchmark-gap")).toContainText("Jul 12, 2024");
  await page.goto("/days/2024-05-07");
  await expect(page.getByTestId("benchmark-gap")).toHaveCount(0);
  await expect(page.getByTestId("benchmark-earlier")).toHaveCount(0);
});

test("an unknown day explains itself", async ({ page }) => {
  const res = await page.goto("/days/1999-01-04");
  expect(res?.status()).toBe(404);
  await expect(page.getByRole("heading", { name: "No brief for that day" })).toBeVisible();
});
