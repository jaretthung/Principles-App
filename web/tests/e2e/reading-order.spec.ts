import { expect, test, type Page } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { A11Y_TAGS } from "./a11y";
import packs from "../../fixtures/briefs.json" with { type: "json" };

// The day page's reading order: what the markets did (Markets today), the brief, the cards'
// heading, the notices line under it, the cards, then the reference sections, and the chance
// panel last (the head line says the count and links to it).

/** Where an element comes in reading (document) order: what a screen reader and a narrow screen follow. */
const top = (page: Page, selector: string) =>
  page.locator(selector).first().evaluate((e) => [...document.querySelectorAll("*")].indexOf(e));

test("the cards come before the reference figures, and the brief can jump straight to them", async ({ page }) => {
  await page.goto("/days/2023-12-19");
  const order = [
    await top(page, "[data-testid=head-chance]"),
    await top(page, "[data-testid=market-strip]"),
    await top(page, "[data-testid=brief]"),
    await top(page, "#cards-title"),
    await top(page, "[data-testid=day-notices]"),
    await top(page, "article.card"),
    await top(page, "[data-testid=brief-sources]"),
    await top(page, "#context-title"),
    await top(page, "#ctx-glance"),
    await top(page, "#chance-title"),
  ];
  expect([...order].sort((a, b) => a - b)).toEqual(order);

  // The cards intro only says how flags became cards; the count against chance is the panel's.
  const day = packs.briefs.find((b) => b.date === "2023-12-19")!.data_pack;
  expect(day.cards.length).toBeLessThan(day.chance.flags); // the line shows only when flags were grouped
  await expect(page.getByTestId("cards-grouping-line")).toHaveText(
    `Flags that moved together share a card, and the rarest ${day.cards.length} are shown.`,
  );
  await expect(page.getByTestId("cards")).not.toContainText("expected by chance");

  // By keyboard: the link moves focus to the cards heading; the next Tab is the practice-mode term (its line explains
  // the switch), then the switch, then the notices line under the heading, then the first card.
  const jump = page.getByTestId("brief-jump").getByRole("link", { name: "Go to the flagged events" });
  await jump.focus();
  await page.keyboard.press("Enter");
  await expect(page.locator("#cards-title")).toBeFocused();
  await expect(page.locator("#cards-title")).toBeInViewport();
  await page.keyboard.press("Tab");
  await expect(page.getByTestId("practice-on").getByRole("button", { name: "Practice mode" })).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(page.getByTestId("practice").getByTestId("practice-switch")).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(page.getByTestId("day-notices-summary")).toBeFocused();
  await page.keyboard.press("Tab");
  expect(await page.evaluate(() => !!document.activeElement?.closest("article.card"))).toBe(true);
  await new AxeBuilder({ page }).withTags(A11Y_TAGS).analyze()
    .then((r) => expect(r.violations.map((v) => v.id)).toEqual([]));
});

test("on a quiet day the link names the quiet day's cards", async ({ page }) => {
  await page.goto("/days/2024-05-07");
  await page.getByRole("link", { name: "Go to this day’s rarest moves" }).click();
  await expect(page.locator("#cards-title")).toBeFocused();
  await expect(page.locator("#cards-title")).toHaveText("This day’s rarest moves, within chance");
});

test("a table is a tab stop only while it scrolls, and then scrolls by keyboard", async ({ page }, info) => {
  test.skip(info.project.name !== "mobile-320", "narrow screens only");
  await page.goto("/days/2023-12-19?ref=glance");
  const box = page.getByRole("region", { name: "The day at a glance" });
  // It fits at 320px: no tab stop that does nothing.
  await expect(box).not.toHaveAttribute("tabindex", "0");

  // Made wider than the screen (as zooming in would): now reachable by Tab and scrollable with the arrow keys.
  await page.addStyleTag({ content: "dialog .table-scroll table { min-width: 720px; }" });
  await expect(box).toHaveAttribute("tabindex", "0");
  await page.getByTestId("detail-close").focus();
  let reached = false;
  for (let i = 0; i < 40 && !reached; i++) {
    await page.keyboard.press("Tab");
    reached = await box.evaluate((e) => e === document.activeElement);
  }
  expect(reached).toBe(true);
  await expect(box).toBeFocused();
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("ArrowRight");
  await expect.poll(() => box.evaluate((e) => e.scrollLeft)).toBeGreaterThan(0);
});
