import { expect, test, type Page } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import packs from "../../fixtures/briefs.json" with { type: "json" };

// Phase 3: what happened first, why next, detail on request.

const packOf = (date: string) => packs.briefs.find((b) => b.date === date)!.data_pack;

async function expectNoA11yViolations(page: Page) {
  const results = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"]).analyze();
  expect(results.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`)).toEqual([]);
}

test("cards start closed, each one line of name, move, rarity, gist and cause", async ({ page }) => {
  await page.goto("/days/2023-12-19");
  const cards = page.locator("article.card");
  await expect(cards).toHaveCount(packOf("2023-12-19").cards.length);
  expect(await page.locator("details.card__more").evaluateAll((els) => els.filter((e) => (e as HTMLDetailsElement).open).length)).toBe(0);
  const first = cards.first();
  await expect(first.getByRole("heading", { level: 3 })).toHaveText("SMH");
  await expect(first.getByTestId("card-move")).toBeVisible();
  await expect(first.getByTestId("rarity-badge")).toBeVisible();
  await expect(first.getByTestId("card-takeaway")).toBeVisible();
  await expect(first.getByTestId("cause-line")).toHaveAttribute("data-kind", "reported");
  await expect(first.getByTestId("cause-line")).toBeVisible();
  // The evidence is there, but not until asked for.
  await expect(first.getByTestId("split-bar")).toBeHidden();
  await expect(first.getByTestId("what-happened")).toBeHidden();
});

test("a card opens with the keyboard, and the cause line gives way to the full why", async ({ page }) => {
  await page.goto("/days/2023-12-19");
  const card = page.locator("#card-own-way-smh");
  await card.locator("details.card__more > summary").focus();
  await page.keyboard.press("Enter");
  await expect(card.getByTestId("what-happened")).toBeVisible();
  await expect(card.getByTestId("written-why")).toBeVisible();
  await expect(card.getByTestId("cause-line")).toBeHidden();
  await expectNoA11yViolations(page);
});

test("a link to a card opens it, on load and in the page", async ({ page }) => {
  await page.goto("/days/2023-12-19#card-own-way-xlv");
  const card = page.locator("#card-own-way-xlv");
  await expect(card.locator("details.card__more")).toHaveAttribute("open");
  await expect(card.getByTestId("what-happened")).toBeInViewport();
});

test("the count against chance and the verdict are never behind a click", async ({ page }) => {
  for (const b of packs.briefs) {
    await page.goto(`/days/${b.date}`);
    const { flags } = b.data_pack.chance;
    await expect(page.getByTestId("head-chance")).toBeVisible();
    await expect(page.getByTestId("head-chance")).toContainText(`${flags} flag`);
    await expect(page.locator("#chance-title")).toBeVisible();
    await expect(page.getByTestId("verdict-meaning")).toBeVisible();
    // The test grid itself is detail, on request.
    await expect(page.getByTestId("test-grid")).toBeHidden();
  }
});

test("key numbers come after the brief and before the cards, with only what the pack has", async ({ page }) => {
  await page.goto("/days/2024-07-16");
  const strip = page.getByTestId("key-numbers");
  await expect(strip.locator("dl > div")).toHaveCount(5);
  await expect(strip).toContainText("S&P 500");
  await expect(strip).toContainText("10-year yield");
  await expect(strip).toContainText("VIX");
});

test("the section nav links only sections the day has, stays in reach, and opens what it points to", async ({ page }) => {
  await page.goto("/days/2023-12-19");
  const nav = page.getByRole("navigation", { name: "Sections of this day" });
  const pack = packOf("2023-12-19");
  const hasEvents = (pack.events_today ?? []).length + (pack.reactions ?? []).length > 0;
  const expected = ["Story", "Flags", "Market", ...((pack.sector_table ?? []).length ? ["Sectors"] : []), ...(hasEvents ? ["Events"] : [])];
  await expect(nav.getByRole("link")).toHaveText(expected);

  await nav.getByRole("link", { name: "Market" }).click();
  await expect(page.locator("#ctx-glance")).toHaveAttribute("open");
  await expect(page.locator("#ctx-glance > summary")).toBeInViewport();
  // Sticky: still on screen far down the page, and not covering the section it jumped to.
  await expect(nav).toBeInViewport();
  const [navBottom, targetTop] = await page.evaluate(() => [
    document.querySelector(".section-nav")!.getBoundingClientRect().bottom,
    document.querySelector("#ctx-glance")!.getBoundingClientRect().top,
  ]);
  expect(targetTop).toBeGreaterThanOrEqual(navBottom - 1);
  await expectNoA11yViolations(page);
});
