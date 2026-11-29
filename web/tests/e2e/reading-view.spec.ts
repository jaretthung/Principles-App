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

test("at 320px the day list and the glance table fit without sideways scrolling", async ({ page }, info) => {
  test.skip(info.project.name !== "mobile-320", "narrow screens only");
  const fits = async () =>
    page.evaluate(() => [...document.querySelectorAll<HTMLElement>("[data-fit]")].map((e) => e.scrollWidth - e.clientWidth));
  await page.goto("/days");
  expect(await fits()).toEqual([0]);
  for (const d of days) {
    await page.goto(`/days/${d.date}`);
    expect(await fits()).toEqual([0]);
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
  const summary = page.getByText("Tests and flags by check");
  await summary.focus();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("region", { name: "Tests and flags by check" })).toBeVisible();
});

test("an unknown day explains itself", async ({ page }) => {
  const res = await page.goto("/days/1999-01-04");
  expect(res?.status()).toBe(404);
  await expect(page.getByRole("heading", { name: "No brief for that day" })).toBeVisible();
});
