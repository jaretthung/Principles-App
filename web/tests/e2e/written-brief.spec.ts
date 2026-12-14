import { expect, test, type Page } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { A11Y_TAGS } from "./a11y";
import { practiceOff } from "./practice";
import written from "../../fixtures/rendered-briefs.json" with { type: "json" };

// The written brief (Phase 2), in fixture mode. Every fixture day has one;
// the day without a brief is live mode's, covered in sign-in.spec.ts.
const text = (segs: { text: string }[]) => segs.map((s) => s.text).join("");
const briefOf = (date: string) => written.briefs.find((b) => b.date === date)!.rendered;

// These read the written words themselves, so practice mode (which holds them back until a call) is off.
test.beforeEach(async ({ page }) => { await practiceOff(page); });

async function expectNoA11yViolations(page: Page) {
  // Let a detail panel finish sliding in: mid-fade, text is measured at part opacity.
  await page.evaluate(() => Promise.all(document.getAnimations().map((a) => a.finished)));
  const results = await new AxeBuilder({ page }).withTags(A11Y_TAGS).analyze();
  expect(results.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`)).toEqual([]);
}

/** A card's detail panel, at its own URL. */
async function panelFor(page: Page, date: string, id: string) {
  await page.goto(`/days/${date}?card=${id}`);
  return page.getByTestId("detail-panel");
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

  const cards = page.locator("article.tile");
  await expect(cards).toHaveCount(r.cards.length);
  for (const [i, c] of r.cards.entries()) {
    // The tile carries the brief's title as its gist; its heading is the display name.
    await expect(cards.nth(i)).toHaveAttribute("data-card-id", c.id);
    await expect(cards.nth(i).getByTestId("card-takeaway")).toHaveText(text(c.title));
  }
  await expect(page.locator("main").getByRole("alert")).toHaveCount(0);
  await expect(page.getByTestId("brief-withheld")).toHaveCount(0);
  await expect(page.locator("main")).not.toContainText("[?]");
  // A number in the prose is ordinary, copyable text in tabular figures; no placeholder ever shows.
  // In each card's panel: its own words, then its basis. "No cause found" reads as an outcome, not a fault.
  for (const c of r.cards) {
    const panel = await panelFor(page, "2024-10-11", c.id);
    await expect(panel.getByTestId("what-happened")).toHaveText(text(c.what_happened));
    await expect(panel.getByTestId("basis")).toHaveText(c.basis_text);
  }
  await page.goto("/days/2024-10-11?card=size-acn");
  const value = page.locator("dialog .seg-value").filter({ hasText: "7.73%" }).first();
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
    const last = [...document.querySelectorAll("article.tile")].pop()!;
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
  await expect(page.locator("article.tile").first()).toHaveAttribute("data-card-id", c.id);
  await expect(page.locator("article.tile").first().getByRole("heading", { level: 3 })).toHaveText("SPY and TLT");
  const card = await panelFor(page, "2024-07-16", c.id);
  await expect(card.getByTestId("written-why")).toHaveAttribute("data-basis", "inferred");
  await expect(card.getByTestId("basis")).toHaveText(c.basis_text);
  await expect(card.getByTestId("card-takeaway")).toHaveText(text(c.title));
  await expect(card.getByRole("heading", { level: 2 })).toHaveText("SPY and TLT");
  // "Why it moved" heads the explanation; the title follows it, under the same gate.
  await expect(card.getByTestId("card-why").getByRole("heading", { level: 3, name: "Why it moved" })).toBeVisible();
  await expectNoA11yViolations(page);
});

test("no card on any day prints a raw subject id", async ({ page }) => {
  for (const b of written.briefs) {
    await page.goto(`/days/${b.date}`);
    // Ids look like "SPY|TLT" or "PEP:200d"; prose uses the card's display name.
    for (const name of await page.locator("article.card h2, article.card h3").allTextContents()) {
      expect(name, b.date).not.toMatch(/\||:\d+d\b/);
    }
  }
});

test("on 2023-12-19 each citation links to its source; the list is in reading order, each dated by its status", async ({ page }) => {
  const sources = briefOf("2023-12-19").sources;
  expect(sources.map((x) => x.date_status)).toEqual(["confirmed", "from the link", "not confirmed"]);
  const card = await panelFor(page, "2023-12-19", "own-way-smh");
  await expect(card.getByTestId("basis")).toHaveText("Cause reported by a cited source");

  const first = sources[0]!;
  const cite = card.getByRole("link", { name: `[1] ${first.publisher}: “${first.title}”` }).first();
  await expect(cite).toHaveText("[1]");
  await expect(cite).toHaveAttribute("href", first.url);
  await expect(cite).toHaveAttribute("rel", "noopener noreferrer");

  const list = page.getByTestId("brief-sources");
  await expect(list.getByRole("heading", { level: 2, name: "Sources" })).toBeVisible();
  const items = list.locator("ol > li");
  await expect(items).toHaveCount(3);
  // Publisher, the title as a quotation, then the date as its status allows.
  await expect(items.nth(0)).toHaveText(`${first.publisher}, “${first.title}”, Dec 18, 2023 Synthetic example`);
  await expect(items.nth(1)).toHaveText(`${sources[1]!.publisher}, “${sources[1]!.title}”, Dec 18, 2023 (date from the link) Synthetic example`);
  await expect(items.nth(2)).toHaveText(`${sources[2]!.publisher}, “${sources[2]!.title}” Synthetic example`);
  await expect(items.first().getByRole("link")).toHaveAttribute("rel", "noopener noreferrer");
  // Numbered from 1, the same numbers the citations use.
  await expect(items.first()).toHaveAttribute("id", "source-1");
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

test("what drove the day follows the summary, with its report and channel, and no timing line", async ({ page }) => {
  const r = briefOf("2023-12-19");
  const d = r.day_cause;
  expect([d.basis, d.channel_sourced, d.cause_fit?.verdict]).toEqual(["reported", true, "unchecked"]);
  await page.goto("/days/2023-12-19");
  const day = page.getByTestId("day-cause");
  await expect(day.getByRole("heading", { level: 3, name: d.label })).toBeVisible();
  await expect(day.getByTestId("basis")).toHaveText(d.basis_text);
  await expect(day.getByTestId("cause-type")).toHaveText("Kind of cause: Government policy");
  // A sourced channel is read with the report; nothing here is our reading.
  await expect(day.getByTestId("reported")).toContainText(text(d.reported));
  await expect(day.getByTestId("reported").getByTestId("channel")).toHaveText(text(d.channel));
  await expect(day.getByTestId("reading")).toHaveCount(0);
  // The day's cause is never timed against one instrument: no timing line, though its fit says unchecked.
  await expect(day.getByTestId("cause-timing")).toHaveCount(0);
  const afterSummary = await page.evaluate(() => {
    const summary = document.querySelector(".brief__summary")!;
    return !!(summary.compareDocumentPosition(document.querySelector('[data-testid="day-cause"]')!) & Node.DOCUMENT_POSITION_FOLLOWING);
  });
  expect(afterSummary).toBe(true);
  await expectNoA11yViolations(page);
});

test("on 2023-12-19 each card says how it sat with the day, and a reported cause never looks like our reading", async ({ page }) => {
  const r = briefOf("2023-12-19");
  await page.goto("/days/2023-12-19");
  const words: Record<string, string> = {
    with_day: "Moved with the day’s driver", against_day: "Moved against the day’s driver", unrelated: "Apart from the day’s driver",
  };
  for (const c of r.cards) {
    const card = await panelFor(page, "2023-12-19", c.id);
    await expect(card.getByTestId("relation-to-day")).toHaveText(words[c.relation_to_day]!);
    if (c.basis === "reported") {
      await expect(card.getByTestId("reported")).toHaveCSS("border-left-style", "solid");
      await expect(card.getByTestId("reported")).not.toContainText(c.reading_label);
    } else {
      await expect(card.getByTestId("reported")).toHaveCount(0);
      await expect(card.getByTestId("reading")).toHaveCSS("border-left-style", "dashed");
      await expect(card.getByTestId("reading").locator(".cause-reading__label")).toHaveText(c.reading_label);
    }
    // A reported cause whose timing was not checked (a flows cause) says so; one that fits says nothing more.
    await expect(card.getByTestId("cause-timing")).toHaveCount(c.cause_fit?.verdict === "unchecked" ? 1 : 0);
  }
  await expectNoA11yViolations(page);
});

test("a card leads with its cause and the news behind it, linked, above the move and the evidence", async ({ page }) => {
  const date = "2023-12-19";
  const r = briefOf(date);
  // A card whose cause was reported and cites a source.
  const w = r.cards.find((c) => c.basis === "reported" && c.reported.some((s) => s.format === "source"))!;
  const first = w.reported.find((s) => s.format === "source")!.value as number;
  const src = r.sources[first - 1]!;

  // The tile: the brief's title, the cause and where it was reported, then the move.
  await page.goto(`/days/${date}`);
  const tile = page.locator(`article.tile[data-card-id="${w.id}"]`);
  const tileOrder = await tile.evaluate((t) =>
    ["[data-testid=card-takeaway]", "[data-testid=cause-line]", "[data-testid=tile-sources]", "[data-testid=card-figures]"]
      .map((sel) => [...t.querySelectorAll("*")].indexOf(t.querySelector(sel)!)));
  expect(tileOrder.every((i) => i >= 0)).toBe(true);
  expect([...tileOrder].sort((a, b) => a - b)).toEqual(tileOrder);
  if (src.publisher) await expect(tile.getByTestId("tile-sources")).toContainText(src.publisher);

  // The panel: the move, then history, then (after the call) why: the title, the reported cause and its sources linked.
  const panel = await panelFor(page, date, w.id);
  await expect(panel.getByTestId("cause-sources").getByRole("link", { name: `“${src.title}”` })).toHaveAttribute("href", src.url);
  const order = await page.evaluate(() => {
    const all = [...document.querySelectorAll("dialog *")];
    const at = (sel: string) => all.indexOf(document.querySelector(`dialog ${sel}`)!);
    return ["[data-testid=card-numbers]", "[data-testid=past-cases]", "[data-testid=similar-trigger]", "[data-testid=your-call]",
      "[data-testid=card-takeaway]", "[data-testid=reported]", "[data-testid=cause-sources]"].map(at);
  });
  expect(order.every((i) => i >= 0)).toBe(true);
  expect([...order].sort((a, b) => a - b)).toEqual(order);
  await expectNoA11yViolations(page);
});

test("a brief code wrote without the model says so above its headline, with the reason", async ({ page }) => {
  const r = briefOf("2024-12-03");
  expect([r.written_by, r.fallback_reason]).toEqual(["code", "guard"]);
  await page.goto("/days/2024-12-03");
  await expect(page.getByTestId("written-by-code")).toHaveText("Written by code, without the model, because a spending or safety limit stopped the model.");
  await expect(page.getByTestId("brief").getByRole("heading", { level: 2 })).toHaveText(text(r.headline));
  await expectNoA11yViolations(page);
});

test("a check that did not run is named in the notices line under the cards heading, said first inside it, and again where the checks are listed", async ({ page }) => {
  await page.goto("/days/2024-12-03");
  // The closed line names it after the cards heading and before the first card, so a reader who never opens it still
  // knows.
  const notices = page.getByTestId("day-notices");
  await expect(notices.getByTestId("day-notices-summary")).toHaveText(/^The news check did not run[;.]/);
  const order = await page.evaluate(() => {
    const n = document.querySelector('[data-testid="day-notices"]')!;
    return {
      afterHead: !!(document.querySelector("#cards-title")!.compareDocumentPosition(n) & Node.DOCUMENT_POSITION_FOLLOWING),
      beforeCard: !!(n.compareDocumentPosition(document.querySelector("article.card")!) & Node.DOCUMENT_POSITION_FOLLOWING),
    };
  });
  expect(order).toEqual({ afterHead: true, beforeCard: true });
  const line = page.getByTestId("news-coverage");
  await expect(line).toBeHidden();
  await notices.getByTestId("day-notices-summary").click();
  await expect(line).toBeVisible();
  await expect(line).toHaveAttribute("data-check", "did_not_run");
  await expect(line).toContainText("The news-spike check did not run today");
  await expect(line).toContainText("No news flag today does not mean news was quiet.");
  const first = await page.evaluate(() => document.querySelector(".day-notices__body")!.firstElementChild?.getAttribute("data-testid"));
  expect(first).toBe("news-coverage");
  // A fixture pack was not saved by the daily run, so its completeness was not recorded: one quiet line.
  await expect(page.getByTestId("completeness")).toHaveText("Whether all of this day’s data arrived was not recorded: not from a daily run.");
  await expectNoA11yViolations(page);
  // Said again in "How the checks work", where every check is listed.
  await page.goto("/days/2024-12-03?ref=checks");
  await expect(page.getByTestId("detail-panel").getByTestId("checks-news-coverage")).toHaveCount(1);
});
