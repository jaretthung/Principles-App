import { expect, test, type Page } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import written from "../../fixtures/rendered-briefs.json" with { type: "json" };

// The written brief (Phase 2), in fixture mode. Every fixture day has one;
// the day without a brief is live mode's, covered in sign-in.spec.ts.
const text = (segs: { text: string }[]) => segs.map((s) => s.text).join("");
const briefOf = (date: string) => written.briefs.find((b) => b.date === date)!.rendered;

async function expectNoA11yViolations(page: Page) {
  const results = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"]).analyze();
  expect(results.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`)).toEqual([]);
}

async function expectNoSidewaysScroll(page: Page) {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(overflow).toBeLessThanOrEqual(0);
}

test("a day with a written brief leads with its headline, then each card's own words above the evidence", async ({ page }) => {
  const r = briefOf("2024-10-11");
  await page.goto("/days/2024-10-11");
  await expect(page.getByTestId("brief-status")).toHaveText("Written brief, checked against the numbers");
  const brief = page.getByTestId("brief");
  await expect(brief.getByRole("heading", { level: 2 })).toHaveText(text(r.headline));
  await expect(brief).toContainText(text(r.summary));

  const cards = page.locator("article.card");
  await expect(cards).toHaveCount(r.cards.length);
  for (const [i, c] of r.cards.entries()) {
    const card = cards.nth(i);
    await expect(card).toHaveAttribute("data-card-id", c.id);
    await expect(card.getByRole("heading", { level: 3 })).toHaveText(text(c.title));
    await expect(card.getByTestId("what-happened")).toHaveText(text(c.what_happened));
    await expect(card.getByTestId("basis")).toHaveText(c.basis_text);
  }
  // "No cause found" reads as an outcome, not a fault.
  await expect(page.getByTestId("basis").first()).toHaveText("No cause found");
  await expect(page.locator("main").getByRole("alert")).toHaveCount(0);
  await expect(page.getByTestId("brief-withheld")).toHaveCount(0);
  // A number in the prose is ordinary, copyable text in tabular figures; no placeholder ever shows.
  const value = page.locator("#card-size-acn .seg-value").filter({ hasText: "7.73%" }).first();
  await expect(value).toHaveCSS("font-variant-numeric", /tabular-nums/);
  await expect(page.locator("main")).not.toContainText("[?]");
  // What to watch next carries a fact from the pack, a clause code wrote, shown as given; no sources today.
  const watch = page.getByTestId("watch-next");
  await expect(watch.getByRole("heading", { level: 2, name: "What to watch next" })).toBeVisible();
  await expect(watch.locator("p")).toHaveText(text(r.watch_next));
  const watchFact = r.watch_next.find((s) => "facts" in s && Array.isArray(s.facts))!;
  await expect(watch.locator(".seg-fact")).toHaveText(watchFact.text);
  await expect(page.getByTestId("brief-sources")).toHaveCount(0);
  // The brief ends after the cards: watch-next follows the last card.
  const order = await page.evaluate(() => {
    const last = [...document.querySelectorAll("article.card")].pop()!;
    const w = document.querySelector('[data-testid="watch-next"]')!;
    return last.compareDocumentPosition(w) & Node.DOCUMENT_POSITION_FOLLOWING;
  });
  expect(order).toBeTruthy();
  await expectNoA11yViolations(page);
});

test("on 2024-07-16 the first card's cause is inferred, and the pair is named in words", async ({ page }) => {
  const c = briefOf("2024-07-16").cards[0]!;
  expect(c.basis).toBe("inferred");
  await page.goto("/days/2024-07-16");
  const card = page.locator("article.card").first();
  await expect(card).toHaveAttribute("data-card-id", c.id);
  await expect(card.getByTestId("written-why")).toHaveAttribute("data-basis", "inferred");
  await expect(card.getByTestId("basis")).toHaveText(c.basis_text);
  await expect(card.getByRole("heading", { level: 3 })).toHaveText(text(c.title));
  await expect(card.getByRole("heading", { level: 4, name: `Why: ${text(c.title)}` })).toBeAttached();
  await expectNoA11yViolations(page);
});

test("no card on any day prints a raw subject id", async ({ page }) => {
  for (const b of written.briefs) {
    await page.goto(`/days/${b.date}`);
    // Ids look like "SPY|TLT" or "PEP:200d"; prose uses the card's display name.
    for (const name of await page.locator("article.card h3, article.card h4").allTextContents()) {
      expect(name, b.date).not.toMatch(/\||:\d+d\b/);
    }
  }
});

test("on 2023-12-19 the cited cause links to its source, which is listed and marked synthetic", async ({ page }) => {
  const source = briefOf("2023-12-19").sources[0]!;
  await page.goto("/days/2023-12-19");
  const card = page.locator("#card-own-way-smh");
  await expect(card.getByTestId("basis")).toHaveText("Cause reported by a cited source");

  const cite = card.getByRole("link", { name: `[1] ${source.publisher}: “${source.title}”` });
  await expect(cite).toHaveText("[1]");
  await expect(cite).toHaveAttribute("href", source.url);
  await expect(cite).toHaveAttribute("rel", "noopener noreferrer");

  const list = page.getByTestId("brief-sources");
  await expect(list.getByRole("heading", { level: 2, name: "Sources" })).toBeVisible();
  const item = list.getByRole("listitem");
  await expect(item).toHaveCount(1);
  // Publisher, then the title as a quotation, then the date (a fixture source has no date_status).
  await expect(item).toContainText(`${source.publisher}, “${source.title}”, Dec 18, 2023`);
  await expect(item.getByTestId("synthetic-source")).toHaveText("Synthetic example");
  await expect(item.getByRole("link")).toHaveAttribute("rel", "noopener noreferrer");
  // The list is numbered from 1, the same numbers the citations use.
  await expect(list.locator("ol > li").first()).toHaveAttribute("id", "source-1");
  await expectNoA11yViolations(page);
});

test("at 360px every written brief fits without sideways scrolling", async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 760 });
  for (const b of written.briefs) {
    await page.goto(`/days/${b.date}`);
    await expect(page.getByTestId("brief")).toBeVisible();
    await page.evaluate(() => document.querySelectorAll("details").forEach((d) => { d.open = true; }));
    await expectNoSidewaysScroll(page);
  }
  await expectNoA11yViolations(page);
});

test("what drove the day follows the summary, and our reading never looks like a sourced cause", async ({ page }) => {
  const r = briefOf("2023-12-19");
  await page.goto("/days/2023-12-19");
  const day = page.getByTestId("day-cause");
  await expect(day.getByRole("heading", { level: 3, name: r.day_cause.label })).toBeVisible();
  await expect(day.getByTestId("basis")).toHaveText(r.day_cause.basis_text);
  await expect(day.getByTestId("reading")).toContainText(r.day_cause.reading_label);
  await expect(day.getByTestId("reading")).toContainText(text(r.day_cause.reading));
  const afterSummary = await page.evaluate(() => {
    const summary = document.querySelector(".brief__summary")!;
    return !!(summary.compareDocumentPosition(document.querySelector('[data-testid="day-cause"]')!) & Node.DOCUMENT_POSITION_FOLLOWING);
  });
  expect(afterSummary).toBe(true);

  // The first card has a reported cause and an unsourced channel: two blocks, drawn differently.
  const c = r.cards[0]!;
  const card = page.locator(`#card-${c.id}`);
  const reported = card.getByTestId("reported");
  const reading = card.getByTestId("reading");
  await expect(reported).toContainText(text(c.reported));
  await expect(reported).not.toContainText(c.reading_label);
  await expect(reading.locator(".cause-reading__label")).toHaveText(c.reading_label);
  await expect(reading.getByTestId("channel")).toHaveText(text(c.channel));
  await expect(reported).toHaveCSS("border-left-style", "solid");
  await expect(reading).toHaveCSS("border-left-style", "dashed");
  await expect(card.getByTestId("cause-type")).toHaveText("Kind of cause: Government policy");
  await expectNoA11yViolations(page);
});

test("a check that did not run is said once, directly under the chance panel, and again where the checks are listed", async ({ page }) => {
  await page.goto("/days/2024-12-03");
  const line = page.getByTestId("news-coverage");
  await expect(line).toHaveAttribute("data-check", "did_not_run");
  await expect(line).toContainText("The news-spike check did not run today");
  await expect(line).toContainText("No news flag today does not mean news was quiet.");
  const next = await page.evaluate(() => document.querySelector("section.chance")!.nextElementSibling?.getAttribute("data-testid"));
  expect(next).toBe("news-coverage");
  await expect(page.getByTestId("checks-news-coverage")).toHaveCount(1);
  // A fixture pack was not saved by the daily run, so its completeness was not recorded: one quiet line.
  await expect(page.getByTestId("completeness")).toHaveText("Whether all of this day’s data arrived was not recorded: not from a daily run.");
  await expectNoA11yViolations(page);
});
