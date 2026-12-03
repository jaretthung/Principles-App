import { expect, test, type Page } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { A11Y_TAGS } from "./a11y";
import { entry } from "@/lib/glossary";

// The market terms (the planner's ruling, 17:15Z). A note under "Markets today" says what the least plain row names
// stand for, in words a reader keeps without opening anything; its terms open the glossary in place, and so do the
// industries driver heads. The note is small: at most 2 lines at 390px and at 320px, and the first card moves down
// by no more than the note itself.

const DAY = "/days/2023-12-19";
const NOTE = "Yields are Treasury yields. Dollar is the fund UUP. Credit is HYG’s return minus IEF’s.";
const CREDIT = entry("credit-row");

test("day: the note under the strip, and its Credit term open in place; a click to a sibling view closes it, and it opens again", async ({ page }) => {
  await page.goto(DAY);
  const strip = page.getByTestId("market-strip");
  const note = strip.getByTestId("strip-note");
  await expect(note).toHaveText(NOTE, { useInnerText: true });
  // The note's own terms, read closed, as the strip's other checks are.
  await new AxeBuilder({ page }).include("[data-testid=market-strip]").withTags(A11Y_TAGS).analyze()
    .then((r) => expect(r.violations.map((v) => v.id)).toEqual([]));
  const term = note.getByRole("button", { name: "Credit", exact: true });
  const pop = strip.getByTestId("gloss-credit-row");
  await term.click();
  await expect(pop).toBeVisible();
  await expect(pop).toContainText(CREDIT.short);
  await expect(pop).toContainText(CREDIT.read!);
  // The client-navigation path: a section link opens a reference section in the panel, closing the sentence.
  await page.getByTestId("section-nav").locator("a[data-panel-link]").first().click();
  await expect(page).toHaveURL(/\?ref=/);
  await expect(page.locator(":popover-open")).toHaveCount(0);
  await page.getByTestId("detail-close").click();
  await expect(page).toHaveURL(new RegExp(`${DAY}$`));
  await term.click();
  await expect(pop).toBeVisible();
  // The other two open their own entries.
  for (const [name, id] of [["Treasury yields", "treasury-yield"], ["UUP", "dollar-index"]] as const) {
    await note.getByRole("button", { name, exact: true }).click();
    await expect(page.locator(":popover-open")).toHaveCount(1);
    await expect(page.locator(":popover-open")).toContainText(entry(id).short);
    await page.keyboard.press("Escape");
  }
});

test("industries: a driver head opens its entry; the window toggle closes it, and it opens again there", async ({ page }) => {
  await page.goto("/industries#sens-title");
  const sens = page.getByTestId("sensitivities");
  const fold = sens.getByText("Show the table for every fund");
  if (await fold.isVisible()) await fold.click();
  const head = sens.getByTestId("sens-table").locator("thead");
  await expect(head.locator(".term-pop")).toHaveCount(3);
  await head.getByRole("button", { name: "Credit", exact: true }).click();
  await expect(page.locator(":popover-open")).toHaveCount(1);
  await expect(page.locator(":popover-open")).toContainText(CREDIT.short);
  await sens.getByRole("link", { name: /60/ }).first().click();
  await expect(page).toHaveURL(/window=w?60/);
  await expect(page.locator(":popover-open")).toHaveCount(0);
  await sens.getByTestId("sens-table").locator("thead").getByRole("button", { name: "Credit", exact: true }).click();
  await expect(page.locator(":popover-open")).toHaveCount(1);
});

/**
 * The note's lines (its text's line boxes: a term's button makes a line taller than the text's own line height), and
 * how far it moves the first card, measured with and without the note on the same page.
 */
async function measure(page: Page) {
  const note = page.getByTestId("strip-note");
  const { lines, height, margin } = await note.evaluate((e) => {
    const r = document.createRange();
    r.selectNodeContents(e);
    const bottoms = [...r.getClientRects()].filter((x) => x.width > 0).map((x) => x.bottom);
    // Boxes on one line end within a few pixels of each other; a new line ends a whole line further down.
    const ends = bottoms.sort((a, b) => a - b).filter((b, i, all) => i === 0 || b - all[i - 1]! > 8);
    return { lines: ends.length, height: e.getBoundingClientRect().height, margin: parseFloat(getComputedStyle(e).marginTop) };
  });
  const cardTop = () => page.locator("article.tile").first().evaluate((e) => e.getBoundingClientRect().top + window.scrollY);
  const withNote = await cardTop();
  await note.evaluate((e) => { (e as HTMLElement).style.display = "none"; });
  const without = await cardTop();
  await note.evaluate((e) => { (e as HTMLElement).style.display = ""; });
  return { lines, height, margin, shift: withNote - without };
}

for (const [width, most] of [[390, 2], [320, 2]] as const) {
  test(`at ${width}px the note is at most ${most} lines, and moves the first card down by no more than them`, async ({ page }, info) => {
    test.skip(info.project.name !== "desktop", "one width per run, set here");
    await page.setViewportSize({ width, height: 800 });
    await page.goto(DAY);
    const { lines, height, margin, shift } = await measure(page);
    expect(lines).toBeLessThanOrEqual(most);
    // The first card moves by the note's own box and its top margin, nothing more.
    expect(shift).toBeGreaterThan(0);
    expect(Math.abs(shift - (height + margin))).toBeLessThanOrEqual(1);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  });
}
