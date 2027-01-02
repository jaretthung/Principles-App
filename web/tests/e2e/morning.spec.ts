import { expect, test, type Page } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { A11Y_TAGS } from "./a11y";
import fixture from "../../fixtures/morning-briefs.json" with { type: "json" };
import { stored } from "../stored";

// The morning briefing on 3100 (fixtures: web/fixtures/morning-briefs.json, three editions): the newest at /morning,
// each at /morning/<date>, the home page's teaser, and the tab that leads to it.
type Raw = Record<string, unknown>;
const ED = fixture.editions as unknown as Raw[];
const [MODEL, CODE, CLOSED] = ED as [Raw, Raw, Raw];
const stories = MODEL.stories as Raw[];
const sources = MODEL.sources as Raw[];
const HEADLINES = stories.map((s, i) => stored(s.headline, `stories[${i}].headline`));
const UNEXPLAINED = stories.find((s) => s.why_state === "unexplained")!;
const READING = stories.find((s) => s.reading)!;
const PRINCIPLE = (stories.find((s) => (s.principles as Raw[]).length > 0)!.principles as Raw[])[0]!;
const WATCH = stories.find((s) => s.watch)!.watch as Raw;
const BACKGROUND = sources.filter((s) => s.background === true).map((s) => s.n);
const FALLBACK = stored((CODE.fallback as Raw).text, "code edition fallback.text");
const CLOSED_TEXT = stored((CLOSED.closed as Raw).text, "closed.text");
const FEW = stored(CLOSED.few_stories_note, "few_stories_note");
const OPENER_FIRST = stored(((MODEL.opener as Raw[][])[0]![0] as Raw).text, "opener[0][0].text").trim();

const isPhone = (page: Page) => (page.viewportSize()?.width ?? 1000) <= 640;
const practiceOff = (page: Page) => page.addInitScript(() => localStorage.setItem("mca.hideWhy", "0"));
const nav = (page: Page) => page.getByRole("navigation", { name: "Pages" });

async function fits(page: Page, what: string) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), what).toBe(true);
}
async function noA11yViolations(page: Page, what: string) {
  const results = await new AxeBuilder({ page }).withTags(A11Y_TAGS).analyze();
  expect(results.violations.map((v) => `${what} ${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`)).toEqual([]);
}

test("the fixture holds what the tests look for", () => {
  expect(ED.map((e) => [e.date, e.written_by, e.status])).toEqual([
    ["2024-12-04", "model", "ok"], ["2024-10-15", "code", "ok"], ["2023-12-25", "model", "ok"],
  ]);
  expect(BACKGROUND).toEqual([6]);
  // At least one item in brief is undated, so the label is seen (a timed one is covered in morning-view.test.tsx).
  expect((MODEL.quick_hits as Raw[]).some((q) => q.undated === true)).toBe(true);
  expect(CLOSED.closed).not.toBeNull();
});

test("Morning is the first tab; a click opens the newest briefing (client navigation), marked", async ({ page }) => {
  await page.goto("/principles");
  await expect(nav(page).getByRole("link").first()).toHaveText("Morning");
  await nav(page).getByRole("link", { name: "Morning" }).click();
  await expect(page).toHaveURL(/\/morning$/);
  await expect(page.getByRole("heading", { level: 1, name: "Morning briefing" })).toBeVisible();
  await expect(page.getByTestId("morning")).toHaveAttribute("data-date", "2024-12-04");
  await expect(page.locator(".morning__date")).toHaveText("Wednesday, December 4, 2024");
  await expect(page.getByTestId("morning-meta")).toHaveText("Written at 5:12 a.m. ET. About 2 minutes to read.");
  await expect(nav(page).locator("[aria-current=page]")).toHaveText("Morning");
  await expect(page).toHaveTitle("Morning briefing, Wednesday, December 4, 2024 | Market Close Analyst");
});

test("the newest briefing: the opener, the markets at the close it shows, each story's headline, what happened and why", async ({ page }) => {
  await page.goto("/morning");
  await expect(page.getByTestId("morning-opener")).toContainText(OPENER_FIRST);
  await expect(page.getByRole("heading", { level: 2, name: `Markets at ${stored(((MODEL.markets as Raw).basis_label), "basis_label")}` })).toBeVisible();
  // Every stored row, in the stored order, under its stored short name. All read from the file, since later analyst
  // batches regenerate the markets block (planner, 12-08): no figure, count or order is written here.
  const rows = (MODEL.markets as Raw).rows as Raw[];
  await expect(page.getByTestId("strip-row")).toHaveCount(rows.length);
  expect(await page.getByTestId("strip-row").evaluateAll((els) => els.map((e) => e.getAttribute("data-id")))).toEqual(rows.map((r) => String(r.id)));
  for (const r of rows) {
    // A stored "&" stays a character (S&P), never an entity or markup.
    await expect(page.locator(`[data-testid="strip-row"][data-id="${String(r.id)}"]`)).toContainText(stored(r.short, `markets.rows.${String(r.id)}.short`));
  }

  const story = page.getByTestId("morning-story");
  await expect(story.getByRole("heading", { level: 3 })).toHaveText(HEADLINES);
  for (const [i, s] of stories.entries()) {
    const el = story.nth(i);
    await expect(el.getByRole("heading", { level: 4 })).toHaveText(["What happened", "Why"]);
    await expect(el.locator(".mstory__tag")).toHaveText(stored((s.tag as Raw).label, `stories[${i}].tag.label`));
  }
  const unexplained = page.locator(`[data-story="${UNEXPLAINED.key}"]`);
  await expect(unexplained.getByTestId("morning-unexplained")).toHaveText(stored(UNEXPLAINED.unexplained_text, "unexplained_text"));
  const reading = page.locator(`[data-story="${READING.key}"]`).getByTestId("morning-reading");
  await expect(reading).toContainText(stored((READING.reading as Raw).label, "reading.label"));

  // In brief: each item whose stored flag says its publication time isn't known says so in words; a timed one doesn't.
  const hits = MODEL.quick_hits as Raw[];
  await expect(page.getByTestId("morning-hit")).toHaveCount(hits.length);
  for (const [i, q] of hits.entries()) {
    await expect(page.getByTestId("morning-hit").nth(i).getByTestId("morning-hit-undated"), `quick_hits[${i}]`)
      .toHaveText(q.undated === true ? ["Publication time not known"] : []);
  }

  // The chain is a sequence: an ordered list, named, cause first.
  const chain = page.locator(`[data-story="${READING.key}"]`).getByRole("list", { name: "How it reaches prices" });
  await expect(chain.getByRole("listitem").first()).toContainText("Cause:");
  await expect(chain.getByRole("listitem").last()).toHaveText(`Could affect: ${((READING.chain as Raw).moved as Raw[]).map((m) => stored(m.label, "moved.label")).join(", ")}`);
  // All of it is the writer's reading, so it sits under that label, with the evening brief's dashed rule beside it.
  await expect(reading.getByRole("list", { name: "How it reaches prices" })).toBeVisible();
  await expect(reading).toHaveCSS("border-left-style", "dashed");
  await expect(page.getByTestId("morning-reading")).toHaveCount(stories.length);
  await expect(page.getByTestId("morning-few")).toHaveCount(0);
  await fits(page, "newest");
  await noA11yViolations(page, "newest");
});

test("a citation is a link to its numbered source on the page; a source links out only as http(s), never passing referrer or rank", async ({ page }) => {
  await page.goto("/morning");
  const cite = page.getByTestId("morning-cite").first();
  const n = Number((await cite.textContent())!.replace(/\D/g, ""));
  await expect(cite).toHaveAttribute("href", `#source-${n}`);
  await expect(cite).toHaveAccessibleName(new RegExp(`^\\[${n}\\] ${stored(sources[n - 1]!.publisher, "publisher")}: “`));
  await cite.click();
  await expect(page).toHaveURL(new RegExp(`/morning#source-${n}$`));
  await expect(page.locator(`#source-${n}`)).toBeInViewport();

  const list = page.getByTestId("morning-source");
  await expect(list).toHaveCount(sources.length);
  for (const [i, s] of sources.entries()) {
    const li = list.nth(i);
    await expect(li).toHaveAttribute("id", `source-${s.n}`);
    const a = li.getByRole("link");
    await expect(a).toHaveText(stored(s.title, `sources[${i}].title`));
    await expect(a).toHaveAttribute("href", /^https?:\/\//);
    await expect(a).toHaveAttribute("rel", "noopener noreferrer nofollow");
    await expect(li.getByTestId("morning-source-background")).toHaveCount(s.background === true ? 1 : 0);
  }
  await expect(list.nth(5).getByTestId("morning-source-background")).toHaveText(". Background, published before the last close");
  // An hour's precision is "about"; a date alone is that date.
  await expect(list.nth(1)).toContainText("Dec 3, 2024, about 7 p.m. ET");
  await expect(list.nth(0)).toContainText("Dec 4, 2024");
  // What the checks removed is never printed.
  await expect(page.locator("main")).not.toContainText("not supported by its source");
});

test("a story's watch goes to its line in the calendar; the principle and the day it closed on are a click away", async ({ page }) => {
  await page.goto("/morning");
  const watch = page.getByTestId("morning-watch");
  await expect(watch).toContainText(stored(WATCH.label, "watch.label"));
  await watch.getByRole("link").click();
  await expect(page).toHaveURL(new RegExp(`#agenda-${String(WATCH.key)}$`));
  await expect(page.locator(`#agenda-${String(WATCH.key)}`)).toBeInViewport();
  // The calendar's day has no brief yet in the fixtures: no event view to link.
  await expect(page.locator(".magenda__event")).toHaveCount(0);

  await page.getByRole("link", { name: stored(PRINCIPLE.statement, "principle.statement").replace(/^Claim: /, "") }).click();
  await expect(page).toHaveURL(new RegExp(`/principles\\?claim=${String(PRINCIPLE.id)}$`));

  await page.goto("/morning");
  await page.getByTestId("morning-day-link").click();
  await expect(page).toHaveURL(/\/days\/2024-12-03$/);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Tuesday, December 3, 2024");
});

test("the calendar: today's items by their New York time, the expectation as code wrote it, the days after", async ({ page }) => {
  await page.goto("/morning");
  // The sample's newest edition is from 2024, so it is read on another day than its own: its date, never "today".
  await expect(page.getByRole("heading", { level: 2, name: "On the calendar for Wednesday, December 4, 2024" })).toBeVisible();
  const items = page.getByTestId("morning-agenda-item");
  const raw = (MODEL.agenda as Raw).items as Raw[];
  await expect(items).toHaveCount(raw.length);
  await expect(items.first().locator(".magenda__time")).toHaveText("10:00 a.m. ET");
  const crm = raw.find((i) => i.expectation)!;
  const exp = crm.expectation as Raw;
  await expect(page.locator(`[data-key="${String(crm.key)}"]`)).toContainText(
    `${stored(exp.basis_label, "basis_label")}: ${stored(exp.text, "expectation.text")}`,
  );
  // The number and its unit are never printed: only the text code wrote.
  await expect(page.locator(`[data-key="${String(crm.key)}"]`)).not.toContainText(stored(exp.unit, "unit"));
  for (const n of (MODEL.agenda as Raw).next as Raw[]) await expect(page.locator(".magenda--next")).toContainText(stored(n.text, "next.text"));
});

test("older briefings by their date: earlier and later, one click each", async ({ page }) => {
  await page.goto("/morning");
  const pager = page.getByRole("navigation", { name: "Other briefings" });
  await expect(pager.getByRole("link")).toHaveText(["Earlier: Tuesday, October 15, 2024"]);
  await pager.getByRole("link").click();
  await expect(page).toHaveURL(/\/morning\/2024-10-15$/);
  await expect(pager.getByRole("link")).toHaveText(["Earlier: Monday, December 25, 2023", "Later: Wednesday, December 4, 2024"]);
  await pager.getByRole("link", { name: /^Earlier/ }).click();
  await expect(page).toHaveURL(/\/morning\/2023-12-25$/);
  await expect(pager.getByRole("link")).toHaveText(["Later: Tuesday, October 15, 2024"]);
  // The newest is also at its own date, with Earlier only.
  await page.goto("/morning/2024-12-04");
  await expect(pager.getByRole("link")).toHaveText(["Earlier: Tuesday, October 15, 2024"]);
});

test("a briefing written by code: its words for why, the markets and their note, the calendar; no stories or sources", async ({ page }) => {
  await page.goto("/morning/2024-10-15");
  await expect(page.getByTestId("morning")).toHaveAttribute("data-written-by", "code");
  // Read on a later day, so by its dates: the stored words (FALLBACK) say "yesterday's close" and "today's calendar".
  expect(FALLBACK).toContain("yesterday's close and today's calendar");
  await expect(page.getByTestId("morning-fallback")).toHaveText("The writer was switched off, so overnight news was not looked for. This edition was written by code from stored data: the close of Friday, October 11, 2024, and the calendar for Tuesday, October 15, 2024.");
  await expect(page.getByTestId("morning-opener")).toHaveCount(0);
  // Practice mode is on, as it starts: with no cause on the page, nothing warns of one.
  await expect(page.locator("html")).toHaveAttribute("data-hide-why");
  await expect(page.getByTestId("morning-practice")).toHaveCount(0);
  await expect(page.getByTestId("morning-markets-note")).toHaveText(stored((CODE.markets as Raw).note, "markets.note"));
  await expect(page.getByTestId("morning-story")).toHaveCount(0);
  await expect(page.getByTestId("morning-source")).toHaveCount(0);
  await expect(page.getByRole("heading", { level: 2, name: "Sources" })).toHaveCount(0);
  await expect(page.getByTestId("morning-agenda-item")).toHaveCount(((CODE.agenda as Raw).items as Raw[]).length);
  await fits(page, "code");
  await noA11yViolations(page, "code");
});

test("a closed day: the note, the few-stories line, the next trading day's calendar", async ({ page }) => {
  await page.goto("/morning/2023-12-25");
  // Read on another day, so by its date: the stored note says "today" (CLOSED_TEXT), true only on the day itself.
  expect(CLOSED_TEXT).toContain("closed today");
  await expect(page.getByTestId("morning-closed")).toHaveText("US markets were closed on Monday, December 25, 2023, for Christmas Day.");
  expect(FEW).toContain("this morning's checks");
  await expect(page.getByTestId("morning-few")).toHaveText("Only 2 stories passed that morning’s checks.");
  await expect(page.getByRole("heading", { level: 2, name: "On the calendar for Tuesday, December 26, 2023" })).toBeVisible();
  await expect(page.getByTestId("morning-agenda-none")).toBeVisible();
  await fits(page, "closed");
  await noA11yViolations(page, "closed");
});

test("the newest briefing is not today's: /morning says so under its date; the same briefing by its date does not", async ({ page }) => {
  await page.goto("/morning");
  await expect(page.getByTestId("morning-not-today")).toHaveText("This is the newest briefing. There isn’t one for today.");
  await expect(page.getByText("On today’s calendar")).toHaveCount(0);
  await fits(page, "not today's");
  await noA11yViolations(page, "not today's");
  await page.goto("/morning/2024-12-04");
  await expect(page.getByTestId("morning")).toBeVisible();
  await expect(page.getByTestId("morning-not-today")).toHaveCount(0);
});

test("no briefing for a date, or a date that isn't one: not found", async ({ page }) => {
  for (const path of ["/morning/2024-01-02", "/morning/not-a-date"]) {
    const r = await page.goto(path);
    expect(r?.status(), path).toBe(404);
  }
});

test("practice mode: the page is open, with one quiet line while it is on; none when it is off", async ({ page }) => {
  await page.goto("/morning");
  await expect(page.getByTestId("morning-practice")).toBeVisible();
  // The line links the day the briefing reads from, where yesterday's cards are. The synthetic copy records no call, so
  // the link promises none (google-live.spec.ts holds the owner's wording).
  const first = page.getByTestId("morning-calls-first");
  await expect(first).toHaveText("Try the cards first");
  await expect(first).toHaveAttribute("href", (await page.getByTestId("morning-day-link").getAttribute("href"))!);
  await expect(page.getByTestId("morning-story").first()).toBeVisible();
  await practiceOff(page);
  await page.goto("/morning");
  await expect(page.getByTestId("morning-practice")).toBeHidden();
});

test.describe("the home page's teaser", () => {
  test("practice mode on: only that a briefing is ready, and from when; no opener; the link lands (client navigation)", async ({ page }) => {
    await page.goto("/");
    const t = page.getByTestId("morning-teaser");
    // The fixture's newest edition is not today's in New York: the line names its date.
    await expect(t.getByTestId("morning-teaser-ready")).toHaveText("The newest briefing is from Wednesday, December 4, 2024.");
    await expect(t.getByTestId("morning-teaser-opener")).toBeHidden();
    const link = t.getByTestId("morning-teaser-link");
    await expect(link).toHaveText("Read the morning briefing for Wednesday, December 4, 2024");
    await link.click();
    await expect(page).toHaveURL(/\/morning$/);
    await expect(page.getByTestId("morning")).toHaveAttribute("data-date", "2024-12-04");
  });

  test("practice mode off: the opener, without its citations; the line gives way", async ({ page }) => {
    await practiceOff(page);
    await page.goto("/");
    const t = page.getByTestId("morning-teaser");
    await expect(t.getByTestId("morning-teaser-opener")).toBeVisible();
    await expect(t.getByTestId("morning-teaser-opener")).toContainText(OPENER_FIRST);
    await expect(t.getByTestId("morning-teaser-opener")).not.toContainText("[");
    await expect(t.getByTestId("morning-teaser-ready")).toBeHidden();
    await noA11yViolations(page, "home");
    await fits(page, "home");
  });
});

test.describe("without script", () => {
  test.use({ javaScriptEnabled: false });

  test("the tab, a citation and the pager all work; the teaser shows the opener (practice mode needs script)", async ({ page }) => {
    await page.goto("/");
    await expect(page.getByTestId("morning-teaser-opener")).toBeVisible();
    await page.goto("/principles");
    await nav(page).getByRole("link", { name: "Morning" }).click();
    await expect(page).toHaveURL(/\/morning$/);
    const cite = page.getByTestId("morning-cite").first();
    const href = (await cite.getAttribute("href"))!;
    await cite.click();
    await expect(page).toHaveURL(new RegExp(`/morning${href}$`));
    await page.getByRole("navigation", { name: "Other briefings" }).getByRole("link").click();
    await expect(page).toHaveURL(/\/morning\/2024-10-15$/);
  });
});

test.describe("at 390px", () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test("every edition fits, nothing runs past the screen, and the tab bar leads with Morning", async ({ page }) => {
    for (const path of ["/morning", "/morning/2024-10-15", "/morning/2023-12-25", "/"]) {
      await page.goto(path);
      await fits(page, path);
    }
    await expect(nav(page).getByRole("link")).toHaveText(["Morning", "Latest day", "Days", "Principles", "Industries"]);
    await expect(page.getByTestId("calls-link")).toBeVisible();
    await noA11yViolations(page, "home 390");
  });
});

test("on a phone the opener is in the first screen, under the masthead", async ({ page }) => {
  test.skip(!isPhone(page), "phones only");
  await page.goto("/morning");
  await expect(page.getByTestId("morning-opener")).toBeInViewport();
});
