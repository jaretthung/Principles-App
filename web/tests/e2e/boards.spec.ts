import { expect, test, type Locator, type Page } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { A11Y_TAGS } from "./a11y";
import { settled } from "./settled";
import ind from "../../fixtures/industries.json" with { type: "json" };
import lib from "../../fixtures/library.json" with { type: "json" };
import { stored } from "../stored";
import { caveatOf } from "@/lib/glossary";
import { asExtremeNote, num } from "../../lib/format";
import { withUnit } from "../../lib/industries";
import { practiceOff } from "./practice";

// The principles library and the industries board, from fixtures/library.json
// and fixtures/industries.json (synthetic). Tonight's board is 2024-12-03:
// claims_up_2y_down fired and waits for DGS2, copper_gold_up_10y_up has four
// windows open; KRE's prices are on an old basis, HACK has too few days for a
// year, XOP and CPER are missing.

async function expectNoA11yViolations(page: Page) {
  // After a toggle (a client-side navigation) the new page's title is set a moment after its content.
  await expect(page).toHaveTitle(/\S/);
  await settled(page);
  const results = await new AxeBuilder({ page }).withTags(A11Y_TAGS).analyze();
  expect(results.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`)).toEqual([]);
}

// The industries board's facts, read from the fixture rather than copied: one place per claim.
type SensCell = { beta: number | null; too_few?: boolean; beta_within_2se?: boolean | null };
const industryBoard = ind.industry_board[0]!.board as unknown as {
  funds: { ticker: string; sens: Record<"w250" | "w60", Record<string, SensCell>> }[]; sessions_250: string[]; sessions_60: string[];
};
const sensCells = (w: "w250" | "w60") => industryBoard.funds.flatMap((f) => Object.values(f.sens[w]));
/** The Returns table's "How unusual" figures and 60-session column: the stored counts and returns, and the head's dates. */
type ScoreCell = { n_history: number; n_as_extreme: number; history_since: string };
const scoredFund = (t: string) =>
  (industryBoard.funds as unknown as { ticker: string; ret: Record<"d1", number>; score: Record<"d1" | "d5" | "d20", ScoreCell> }[])
    .find((f) => f.ticker === t)!;
const UNUSUAL = (() => {
  const xlc = scoredFund("XLC"), hack = scoredFund("HACK");
  const day = (iso: string) => new Date(`${iso}T12:00:00Z`).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
  const s = industryBoard.sessions_60;
  return {
    xlc: [num(xlc.score.d1.n_as_extreme, 0), withUnit(xlc.ret.d1, "%")] as const,
    hack: `${num(hack.score.d1.n_as_extreme, 0)} of ${num(hack.score.d1.n_history, 0)}`,
    note: asExtremeNote(xlc.score.d1.n_history, xlc.score.d1.history_since),
    days: num(xlc.score.d1.n_history, 0),
    range: `${day(s[0]!)} – ${day(s[s.length - 1]!)}`,
    funds: industryBoard.funds.length,
  };
})();
const tooFewTicker = industryBoard.funds.find((f) => Object.values(f.sens.w250).some((s) => s.too_few))!.ticker;

// The library's facts, read from the fixture rather than copied: one place per claim. A regenerated library.json moves
// the stored numbers, never what is claimed of them.
type Hist = {
  n: number; hits: number; hit_rate: number; base_rate: number; base_n: number; base_label: string;
  ci50: [number, number]; ci95: [number, number]; outcomes?: unknown[] | null;
};
type LibEntry = {
  id: string; history?: Hist; since_added?: { n: number; outcomes?: unknown[] | null }; expect_words?: string | null;
  today_reading?: { label?: string | null; value: number | null }[] | null;
};
const libEntry = (id: string) => (lib.library_board[0]!.board as unknown as { entries: LibEntry[] }).entries.find((e) => e.id === id)!;
const pct = (x: number) => Math.round(x * 100);
/** cpi_hot_2y_up: its frozen history (the board's copy, ranges and cases), the version's p, and since added. */
const CPI = (() => {
  const e = libEntry("cpi_hot_2y_up");
  const h = e.history!;
  const p = (lib.library_versions as unknown as { id: string; history: { p_value_vs_base: number } }[])
    .find((v) => v.id === "cpi_hot_2y_up")!.history.p_value_vs_base;
  const base = `${pct(h.base_rate)}% of ${h.base_n} days`;
  return {
    track: `History ${h.hits} of ${h.n} · ${pct(h.hit_rate)}% · base ${base}`,
    said: `History: held in ${h.hits} of ${h.n} cases, ${pct(h.hit_rate)}%; 50% range ${pct(h.ci50[0])} to ${pct(h.ci50[1])}%, `
      + `95% range ${pct(h.ci95[0])} to ${pct(h.ci95[1])}%. Base rate ${base}.`,
    marks: { dot: h.hit_rate * 100, tick: h.base_rate * 100, ci95: h.ci95[0] * 100 },
    count: `${h.hits} of ${h.n} cases went the expected way (${pct(h.hit_rate)}%). Base rate: ${pct(h.base_rate)}% of ${h.base_n} ${h.base_label}.`,
    p: `History: p = ${p < 0.001 ? "< 0.001" : num(p, 3)} against the base rate.`,
    since: `Since added ${e.since_added!.n} cases, too few for a rate`,
    side: `expected: ${e.expect_words}`,
    cases: { history: h.outcomes!.length, since: e.since_added!.outcomes!.length },
  };
})();
/** Its stored cases, both samples. */
const CPI_CASES = (() => {
  const e = libEntry("cpi_hot_2y_up");
  return [...e.history!.outcomes!, ...e.since_added!.outcomes!] as { hit: boolean | null }[];
})();
/** claims_up_2y_down's condition reading at tonight's close, by its stored label. */
const CLAIMS_READING = (() => {
  const r = libEntry("claims_up_2y_down").today_reading![0]!;
  return `At this close, ${r.label}: ${num(r.value, 2)}.`;
})();

async function noSideScroll(page: Page) {
  const [scroll, width] = await page.evaluate(() => [document.documentElement.scrollWidth, window.innerWidth]);
  expect(scroll).toBeLessThanOrEqual(width);
}

// What the principles page says of each record, read by a reader who has practice mode off; with it on the record
// waits behind its own Show (principles-practice.spec.ts).
test.describe("principles", () => {
  test.beforeEach(async ({ page }) => { await practiceOff(page); });

  test("the index: the close first, then one table per theme, one row per claim in the board's order", async ({ page }) => {
    await page.goto("/principles");
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Principles");
    await expect(page.getByTestId("principle-meaning")).toHaveText("A principle is an idea to test: when one thing happens, another tends to go with it or follow it.");
    await expect(page.locator(".lede")).toHaveText("Each principle’s hit rate, beside the base rate for the same days.", { useInnerText: true });

    const today = page.getByTestId("today");
    await expect(today.getByRole("heading", { level: 2 })).toHaveText("At the close on Dec 3, 2024");
    // claims_up_2y_down fired and waits for DGS2: once, under fired, with its waiting words.
    await expect(today.getByTestId("today-fired")).toContainText("Fired (may not count as a new case)");
    await expect(today.getByTestId("today-fired")).toContainText("Waiting: DGS2 for 2024-12-03 not published yet.");
    await expect(today.getByTestId("today-waiting")).toHaveCount(0);
    await expect(today.getByTestId("today-due")).toHaveCount(0);
    await expect(today.getByTestId("today-open")).toContainText("Principle: After copper gains on gold");
    await expect(today.getByTestId("today-open")).toContainText("Next closes Dec 6, 2024.");
    // library.json looked and found no card or release links ([]): nothing is drawn for them.
    await expect(today.getByTestId("today-releases")).toHaveCount(0);
    await expect(today.getByTestId("today-cards")).toHaveCount(0);

    // The reading, said once above the tables; the label's rubric once, after them.
    await expect(page.getByTestId("reading-sentence")).toHaveText(
      "Read each principle against its base rate, the tick on its row. A dot on its tick means the principle held no more "
      + "often than its base rate. Each rate is out of its cases. A dot whose range covers its tick is not shown to differ "
      + `from it. ${caveatOf("ranges")}`, { useInnerText: true });
    await expect(page.getByTestId("rubric-text")).toHaveCount(1);
    // The first label links to what the labels mean, which sits after the tables.
    await expect(page.getByTestId("labels-link")).toHaveCount(1);
    await page.getByTestId("labels-link").click();
    await expect(page).toHaveURL(/#what-the-labels-mean$/);
    await expect(page.getByTestId("rubric-text")).toBeInViewport();
    await expect(page.getByTestId("multiple-testing")).toHaveCount(0);
    await expect(page.getByText(/p = /)).toHaveCount(0);

    // One table per theme, in the order the board first lists them, rows in board order.
    await expect(page.locator("[data-testid=library-theme] > h2")).toHaveText(
      ["Inflation", "Rates and the Fed", "Equity leadership", "Dollar and commodities", "Credit", "Volatility"]);
    await expect(page.locator("[data-testid=library-theme] table")).toHaveCount(6);
    await expect(page.locator("[data-testid=library-theme]").first().getByTestId("claim-row")).toHaveCount(3);
    await expect(page.locator("[data-testid=library-theme]").first().getByTestId("claim-row").first()).toHaveAttribute("data-claim", "cpi_hot_2y_up");
    for (const t of await page.locator(".claim-cell__title").allTextContents()) expect(t.trim()).toMatch(/^Principle: /);

    const row = page.locator("[data-testid=claim-row][data-claim=cpi_hot_2y_up]");
    // The first label on the page carries the link to what the labels mean.
    await expect(row.getByTestId("claim-notes")).toHaveText("thin history, few cases since added (what the labels mean)");
    await expect(row.getByTestId("track-history")).toContainText(CPI.track);
    await expect(row.getByTestId("track-history-said")).toHaveText(CPI.said);
    // Too few since added: no marks, no hits counted.
    await expect(row.getByTestId("track-since")).toContainText(CPI.since);
    await expect(row.getByTestId("track-since").locator("[data-mark]")).toHaveCount(0);
    await expect(page.locator("[data-claim=claims_up_2y_down] [data-testid=claim-notes]")).toHaveText("long history, tested since added; Fired today");

    // Every mark sits at its stored value × 100 on the same 0–100 axis, the same width on every row of a theme.
    const at = (m: string) => row.getByTestId("track-history").locator(`[data-mark=${m}]`).evaluate((e) => parseFloat((e as HTMLElement).style.left));
    expect(await at("dot")).toBeCloseTo(CPI.marks.dot, 6);
    expect(await at("tick")).toBeCloseTo(CPI.marks.tick, 6);
    expect(await at("ci95")).toBeCloseTo(CPI.marks.ci95, 6);
    const widths = await page.locator("[data-testid=library-theme]").first().locator("[data-testid=track-history] [data-testid=track-marks]")
      .evaluateAll((els) => els.map((e) => Math.round(e.getBoundingClientRect().width)));
    expect(new Set(widths).size).toBe(1);

    await expect(page.getByTestId("library-watched").getByTestId("watch-row")).toHaveCount(3);
    await expect(page.getByTestId("library-watched").getByTestId("watch-note").first()).toHaveText(
      "Watched, not scored: no forward test is defined for this entry.");
    await expect(page.getByTestId("library-watched")).not.toContainText("went the expected way");
    await noSideScroll(page);
    await expectNoA11yViolations(page);
  });

  test("on a phone the rows stay a table for assistive tech, and each fits the budget", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/principles");
    const table = page.locator("[data-testid=library-theme] table").first();
    await expect(table).toHaveAttribute("role", "table");
    await expect(page.getByRole("table", { name: "Inflation" }).getByRole("row")).toHaveCount(4);
    await expect(page.getByRole("table", { name: "Inflation" }).getByRole("rowheader").first()).toContainText("Principle: A core CPI print");
    const heights = await page.getByTestId("claim-row").evaluateAll((els) => els.map((e) => e.getBoundingClientRect().height));
    expect(Math.max(...heights)).toBeLessThanOrEqual(200);
    // On a quiet day the first claim starts in the first screen.
    const top = await page.getByTestId("claim-row").first().evaluate((e) => e.getBoundingClientRect().top);
    expect(top).toBeLessThan(844);
    await noSideScroll(page);
  });

  test("a claim opens in the panel, its parts in order, and closes back to its row", async ({ page }) => {
    await page.goto("/principles");
    const row = page.locator('[data-testid=claim-row][data-claim=cpi_hot_2y_up]');
    await row.getByRole("link", { name: /^Principle: A core CPI print/ }).click();
    await expect(page).toHaveURL(/\/principles\?claim=cpi_hot_2y_up$/);
    const panel = page.getByTestId("detail-panel");
    await expect(panel.getByRole("heading", { level: 2 })).toHaveText(/^Principle: A core CPI print/);
    // a–g, in order.
    await expect(panel.locator("[data-part]")).toHaveCount(7);
    expect(await panel.locator("[data-part]").evaluateAll((els) => els.map((e) => e.getAttribute("data-part")))).toEqual(["a", "b", "c", "d", "e", "f", "g"]);
    await expect(panel.getByTestId("claim-terms")).toContainText("Measures2-year Treasury yield");
    // b. The chain is a vertical list, signs as words.
    await expect(panel.getByTestId("chain").locator("li")).toHaveCount(7);
    await expect(panel.getByTestId("chain")).toContainText("If prices rose faster than expected (a hotter reading):");
    await expect(panel.getByTestId("chain").locator("li").nth(1)).toContainText("DGS2 up");
    // c. The count sentence and the notes, each printed once; p only beside the multiple-testing note.
    await expect(panel.getByTestId("count-sentence")).toHaveText(CPI.count);
    await expect(page.getByTestId("interval-note")).toHaveCount(1);
    await expect(page.getByTestId("base-rate-note")).toHaveCount(1);
    // The board's own note, printed verbatim: read from the fixture.
    await expect(panel.getByTestId("multiple-testing")).toContainText(
      stored((lib.library_board[0]!.board as unknown as { multiple_testing_note?: string }).multiple_testing_note, "multiple_testing_note"));
    await expect(panel.getByTestId("p-value")).toHaveText(CPI.p);
    await expect(panel.getByText(/p = /)).toHaveCount(1);
    // d. The cases: history filled, since hollow, the added rule, every case that held on the labelled side.
    const chart = panel.getByTestId("cases-chart");
    await expect(chart.getByTestId("cases-side")).toHaveText(CPI.side);
    await expect(chart.locator("circle.cases__pt:not([data-since])")).toHaveCount(CPI.cases.history);
    await expect(chart.locator("circle.cases__pt[data-since]")).toHaveCount(CPI.cases.since);
    await expect(chart.getByTestId("cases-added")).toContainText("Added Jun 30, 2022");
    const sides = await chart.locator("circle.cases__pt").evaluateAll((els) => {
      const zero = Number(document.querySelector(".cases__zero")!.getAttribute("y1"));
      return els.map((e) => ({ hit: e.hasAttribute("data-hit"), above: Number(e.getAttribute("cy")) < zero }));
    });
    for (const s of sides) expect(s.above).toBe(s.hit);
    // The axis labels sit at the largest and smallest moves, not at the padded edges.
    const ys = await chart.locator("circle.cases__pt").evaluateAll((els) => els.map((e) => Number(e.getAttribute("cy"))));
    expect(Number(await chart.getByTestId("cases-max").getAttribute("y")) - 4).toBeCloseTo(Math.min(...ys), 6);
    expect(Number(await chart.getByTestId("cases-min").getAttribute("y")) - 4).toBeCloseTo(Math.max(...ys), 6);
    await panel.getByTestId("cases-table").locator("summary").click();
    await expect(panel.getByTestId("cases-table").locator("tbody tr")).toHaveCount(CPI.cases.history + CPI.cases.since);
    // When it fails is read right after the cases.
    expect((await panel.locator("h3").allTextContents()).slice(2, 5)).toEqual(["The cases", "When it fails", "By market conditions"]);
    // f. A regime with too few cases shows n and no rate.
    await expect(panel.getByTestId("regime-row").filter({ hasText: "n = 0, too few for a rate" }).first()).toBeVisible();
    await expect(panel.getByTestId("regime-row").filter({ hasText: "n = 0, too few for a rate" }).first().locator("[data-mark]")).toHaveCount(0);
    // e. When it fails, in full, not in a disclosure.
    await expect(panel.getByTestId("fails-when")).toBeVisible();
    await expectNoA11yViolations(page);

    await panel.getByTestId("detail-close").click();
    await expect(page).toHaveURL(/\/principles$/);
    await expect(panel).toHaveCount(0);
  });

  for (const script of [true, false]) {
    test(`the case table lists all, those that went the expected way or those that did not, ${script ? "by the keyboard" : "with no script"}`, async ({ browser }) => {
      // Reduced motion with no script: Playwright's "stable" check never settles on the panel's slide-in there
      // (day-layout.spec.ts says the same).
      const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, javaScriptEnabled: script, reducedMotion: script ? null : "reduce" });
      const page = await ctx.newPage();
      await practiceOff(page);
      await page.goto("/principles?claim=cpi_hot_2y_up");
      const panel = page.getByTestId("detail-panel");
      const table = panel.getByTestId("cases-table");
      await table.locator("summary").click();
      const seen = () => table.locator("tbody tr:visible");
      const stored = CPI_CASES;
      const held = stored.filter((o) => o.hit === true).length, missed = stored.filter((o) => o.hit === false).length;
      expect(held > 0 && missed > 0).toBe(true);
      await expect(seen()).toHaveCount(stored.length);
      const show = table.getByRole("group", { name: "Show" });
      await expect(show.getByRole("radio")).toHaveCount(3);
      await expect(show.getByRole("radio", { name: "All", exact: true })).toBeChecked();
      const no = show.getByRole("radio", { name: "Did not" }), yes = show.getByRole("radio", { name: "Went the expected way" });
      const url = page.url();
      const at = () => no.evaluate((e) => e.getBoundingClientRect().top);
      await no.scrollIntoViewIfNeeded();
      const before = await at();
      if (script) {
        await page.evaluate(() => { (window as unknown as { same: boolean }).same = true; });
        await show.getByRole("radio", { name: "All", exact: true }).focus();
        await page.keyboard.press("ArrowDown");
        await expect(yes).toBeChecked();
        await expect(seen()).toHaveCount(held);
        await page.keyboard.press("ArrowDown");
      } else {
        // The mouse itself: check() scrolls the page when its first try is refused, and what is asked here is whether the
        // page moves by itself.
        const click = async (radio: Locator) => {
          const box = (await radio.boundingBox())!;
          await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
        };
        await click(yes);
        await expect(yes).toBeChecked();
        await expect(seen()).toHaveCount(held);
        await click(no);
      }
      await expect(no).toBeChecked();
      await expect(seen()).toHaveCount(missed);
      expect(new Set(await seen().locator("td:last-child").allTextContents())).toEqual(new Set(["no"]));
      // Nothing under the reader moved, and the page is the same one.
      expect(Math.abs((await at()) - before)).toBeLessThan(1);
      expect(page.url()).toBe(url);
      if (script) {
        expect(await page.evaluate(() => (window as unknown as { same?: boolean }).same)).toBe(true);
        await noSideScroll(page);
        await expectNoA11yViolations(page);
      }
      await ctx.close();
    });
  }

  test("a kind with no case here says so in place of the table", async ({ page }) => {
    const e = libEntry("vix_spike_rebound_5");
    const cases = [...(e.history!.outcomes ?? []), ...(e.since_added!.outcomes ?? [])] as { hit: boolean | null }[];
    expect(cases.length > 0 && cases.every((o) => o.hit === true)).toBe(true);
    await page.goto("/principles?claim=vix_spike_rebound_5");
    const table = page.getByTestId("detail-panel").getByTestId("cases-table");
    await table.locator("summary").click();
    await expect(table.getByRole("table")).toBeVisible();
    await expect(table.getByTestId("cases-show-none")).toBeHidden();
    await table.getByRole("radio", { name: "Did not" }).check();
    await expect(table.getByTestId("cases-show-none")).toHaveText("No scored case listed here went any other way.");
    await expect(table.getByTestId("cases-show-none")).toBeVisible();
    await expect(table.getByRole("table")).toHaveCount(0);
    await table.getByRole("radio", { name: "Went the expected way" }).check();
    await expect(table.locator("tbody tr:visible")).toHaveCount(cases.length);
    await expect(table.getByTestId("cases-show-none")).toBeHidden();
  });

  test("a history over 150 cases is drawn from its quantiles; past firings link only to days with a brief", async ({ page }) => {
    await page.goto("/principles?claim=claims_up_2y_down");
    const panel = page.getByTestId("detail-panel");
    await expect(panel.getByTestId("cases-chart")).toHaveAttribute("data-quantiles", "");
    await expect(panel.getByTestId("cases-quantiles")).toBeVisible();
    await expect(panel.getByTestId("cases-quantile-note")).toHaveText("Over 150 cases the stored data gives the distribution, not each case.");
    await expect(panel.locator("circle.cases__pt:not([data-since])")).toHaveCount(0);
    await expect(panel.locator("circle.cases__pt[data-since]")).toHaveCount(32);
    await expect(panel.getByTestId("cases-side")).toHaveText("expected: lower");
    // By its stored label; the raw series id is never shown.
    await expect(panel.getByTestId("claim-reading")).toHaveText(CLAIMS_READING);
    await expect(panel.getByTestId("claim-reading")).not.toContainText(/surprise:[A-Z]/);
    const last5 = panel.getByTestId("claim-last5");
    // 2024-12-03 has a brief; the other four days don't.
    await expect(last5.getByTestId("last5-day")).toHaveCount(1);
    await expect(last5.getByTestId("last5-day")).toHaveAttribute("href", "/days/2024-12-03");
    await expect(last5.locator("tr[data-state=pending]")).toContainText("Waiting: DGS2 for 2024-12-03 not published yet.");
    // The since-added sample's unscored date sits under its own label; the history has none.
    await expect(panel.getByTestId("unscored-since")).toHaveText("Since added, not scored: Dec 3, 2024 (DGS2 has no value for 2024-12-03).");
    await expect(panel.getByTestId("unscored-history")).toHaveCount(0);
    await noSideScroll(page);
    await expectNoA11yViolations(page);
  });

  test("a claim whose history isn't filled in yet is listed as not scored, with the short series behind a disclosure", async ({ page }) => {
    await page.goto("/principles");
    // Grouped under its theme, in the board's words for it.
    await expect(page.getByTestId("not-yet-theme").locator("h3")).toHaveText(["Rates and the Fed"]);
    const item = page.getByTestId("library-not-yet").locator("[data-claim=real_yields_up_gold_down]");
    await expect(item).toContainText("Principle: After a sharp rise in real yields, gold falls over the following month.");
    await expect(item.getByTestId("not-yet-reason")).toHaveText("Not scored yet.");
    // No scorecard for it anywhere: it has no library version.
    await expect(page.locator("[data-testid=claim-row][data-claim=real_yields_up_gold_down]")).toHaveCount(0);
    const more = item.locator("details");
    await expect(more.locator("li").first()).toBeHidden();
    await more.locator("summary").click();
    await expect(more.locator("p")).toHaveText("History not backfilled yet:");
    await expect(more.locator("li")).toHaveCount(10);
    await expect(more.locator("li").first()).toHaveText("DFII10 starts Jan 4, 2010, expected Jan 2, 2003");
    await noSideScroll(page);
    await expectNoA11yViolations(page);
  });

  test("a claim's own URL opens straight to it", async ({ page }) => {
    await page.goto("/principles?claim=copper_gold_up_10y_up");
    const panel = page.getByTestId("detail-panel");
    await expect(panel.getByTestId("claim-detail")).toHaveAttribute("data-claim", "copper_gold_up_10y_up");
    await expect(panel.getByTestId("last5-day")).toHaveAttribute("href", "/days/2024-07-16");
  });
});

test.describe("industries", () => {
  test("ratios lead with the 20-session change, then where they sit in the year", async ({ page }) => {
    await page.goto("/industries");
    await expect(page.getByRole("heading", { level: 1, name: "Industries and commodities" })).toBeVisible();
    await expect(page.getByRole("navigation", { name: "Pages" }).getByRole("link", { name: "Industries" })).toHaveAttribute("aria-current", "page");
    const tiles = page.getByTestId("ratio");
    await expect(tiles).toHaveCount(5);
    await expect(tiles.first()).toContainText(/over 20 sessions/);
    await expect(tiles.first()).toContainText(/percentile of the past year/);
    await expect(tiles.first()).toContainText(/as of this snapshot/);
    await expect(page.getByTestId("industries-missing").filter({ hasText: "CPER/GLD" })).toContainText("CPER/GLD: not shown tonight, no close for CPER");
    await noSideScroll(page);
    await expectNoA11yViolations(page);
  });

  test("returns: own or against the S&P 500, sortable, with an old basis and a missing figure said beside them", async ({ page }) => {
    await page.goto("/industries");
    const table = page.getByTestId("returns-table");
    await expect(table.locator("tbody tr[data-ticker]")).toHaveCount(34);
    await expect(table.locator("tr[data-ticker=KRE]").getByTestId("basis-stale")).toHaveText("Old price basis", { useInnerText: true });
    await expect(page.getByTestId("fund-note").first()).toContainText("Regional banks (KRE): Prices on an old basis since Nov 29, 2024");
    await expect(page.getByTestId("returns")).toContainText("Cybersecurity (HACK), year to date: no close in the prior year.");
    await expect(page.getByTestId("industries-missing").filter({ hasText: "XOP" })).toContainText("XOP: not shown tonight");

    await page.getByTestId("returns").getByRole("link", { name: "Against the S&P 500" }).click();
    await expect(page).toHaveURL(/view=rel/);
    await expect(page.getByTestId("returns").getByRole("link", { name: "Against the S&P 500" })).toHaveAttribute("aria-current", "true");
    await expect(table.locator("tr[data-ticker=XLC] td").first()).toContainText(" pp");

    await page.getByRole("link", { name: "Year to date" }).click();
    await expect(page).toHaveURL(/view=rel&sort=ytd/);
    await expect(table.locator("th[aria-sort=descending]")).toHaveCount(1);
    // A missing value sorts last in its group.
    const industries = await table.locator("tbody").nth(1).locator("tr[data-ticker]").evaluateAll((r) => r.map((x) => x.getAttribute("data-ticker")));
    expect(industries.at(-1)).toBe("HACK");
    await expectNoA11yViolations(page);
  });

  test("sensitivities say they are co-movement, not cause, in either window", async ({ page }) => {
    await page.goto("/industries");
    const sens = page.getByTestId("sensitivities");
    await expect(sens.getByTestId("sens-label")).toHaveText("Measured co-movement, not cause.");
    await expect(sens.getByTestId("sens-label")).toBeVisible();
    await expect(sens.getByTestId("sens-table")).toHaveAttribute("data-window", "w250");
    await expect(sens.locator(`tr[data-ticker=${tooFewTicker}] td[data-state=few]`).first()).toContainText("too few");

    await sens.getByRole("link", { name: `Past ${industryBoard.sessions_60.length} sessions` }).click();
    await expect(page).toHaveURL(/window=60/);
    await expect(sens.getByTestId("sens-table")).toHaveAttribute("data-window", "w60");
    await expect(sens.getByTestId("sens-label")).toBeVisible();
    await expect(sens.getByTestId("sens-label")).toHaveText("Measured co-movement, not cause.");
    await noSideScroll(page);
    await expectNoA11yViolations(page);
  });

  for (const w of ["w250", "w60"] as const) {
    test(`sensitivities, ${w}: grey on the board's flag, coloured by sign otherwise, with the legend in words`, async ({ page }) => {
      await page.goto(w === "w60" ? "/industries?window=60" : "/industries");
      const sens = page.getByTestId("sensitivities");
      const n = w === "w60" ? industryBoard.sessions_60.length : industryBoard.sessions_250.length;
      await expect(sens.getByRole("navigation", { name: "Window" }).locator("[aria-current]"))
        .toHaveText(w === "w60" ? `Past ${n} sessions` : `Past year (${n} sessions)`);
      await expect(sens).toContainText(`fitted on that driver alone over ${n} sessions.`);
      const all = sensCells(w);
      const table = sens.getByTestId("sens-table");
      // Grey: within two standard errors, or no figure (too few days).
      await expect(table.locator("td[data-state=grey], td[data-state=few]"))
        .toHaveCount(all.filter((s) => s.beta_within_2se === true || s.beta_within_2se === null).length);
      await expect(table.locator("td[data-state=clear]")).toHaveCount(all.filter((s) => s.beta_within_2se === false).length);
      await expect(table.locator("td[data-state=na]")).toHaveCount(0);
      // Each state in its colour: the sign's colour for a figure that stands out, secondary ink for grey.
      const wrong = await table.evaluate((t) => {
        const probe = (v: string) => { const e = document.createElement("span"); e.style.color = `var(${v})`; document.body.append(e); const c = getComputedStyle(e).color; e.remove(); return c; };
        const want: Record<string, string> = { "1": probe("--up"), "-1": probe("--down"), grey: probe("--ink-2") };
        return [...t.querySelectorAll<HTMLElement>("td[data-state]")].filter((td) => {
          const key = td.dataset.state === "clear" ? td.dataset.sign ?? "" : "grey";
          return getComputedStyle(td).color !== want[key];
        }).map((td) => `${td.closest("tr")?.dataset.ticker} ${td.dataset.state} ${td.dataset.sign}`);
      });
      expect(wrong).toEqual([]);
      const legend = sens.getByTestId("sens-legend");
      await expect(legend).toBeVisible();
      await expect(legend).toContainText("Blue: the fund has tended to rise when the driver rises.", { useInnerText: true });
      await expect(legend).toContainText("Orange: it has tended to fall.");
      await expect(legend).toContainText("Grey: too weak to tell apart from noise over this window.");
      // Why a single coloured cell is only a lead, visible on the line itself (the glossary entry's words), then the lead.
      await expect(sens.getByTestId("sens-rule")).toContainText(
        `${caveatOf("no-detectable-link")} Treat a single coloured cell as a lead, not a finding.`, { useInnerText: true });
      await sens.getByTestId("sens-how").getByText("How this is decided").click();
      await expect(sens.getByTestId("sens-how")).toContainText("A figure is grey when it lies within two standard errors of zero.");
      await expectNoA11yViolations(page);
    });
  }

  test("how unusual: reached by a click, keeping the window and the place on the page; counts with their returns, no z", async ({ page }) => {
    await page.goto("/industries?window=60");
    const returns = page.getByTestId("returns");
    await page.locator("#returns-title").scrollIntoViewIfNeeded();
    await page.evaluate(() => window.scrollBy(0, 120));
    const top = await page.locator("#returns-title").evaluate((h) => h.getBoundingClientRect().top);
    await returns.getByRole("link", { name: "How unusual" }).click();
    await expect(page).toHaveURL(/\/industries\?view=unusual&window=60#returns-title$/);
    const table = page.getByTestId("returns-table");
    await expect(table).toHaveAttribute("data-view", "unusual");
    expect(Math.abs((await page.locator("#returns-title").evaluate((h) => h.getBoundingClientRect().top)) - top)).toBeLessThanOrEqual(2);
    // The sensitivities keep their window.
    await expect(page.getByTestId("sens-table")).toHaveAttribute("data-window", "w60");

    // Seen: the count, its return under it; heard: the same two in a sentence.
    const xlc = table.locator("tr[data-ticker=XLC] [data-testid=unusual-cell]").first();
    await expect(xlc.locator("[aria-hidden=true]")).toHaveText(`${UNUSUAL.xlc[0]}${UNUSUAL.xlc[1]}`);
    await expect(xlc.locator(".visually-hidden")).toContainText(`${UNUSUAL.xlc[1]}; ${UNUSUAL.xlc[0]} of the past ${UNUSUAL.days} trading days`);
    await expect(table.locator("tr[data-ticker=HACK] [data-testid=unusual-cell]").first()).toContainText(UNUSUAL.hack);
    await expect(table.locator("thead th").filter({ hasText: "Year to date" })).toHaveCount(0);
    await expect(returns).toContainText("Year to date is not scored.");
    await expect(returns.getByTestId("unusual-note")).toHaveText(UNUSUAL.note);
    await expect(returns.getByTestId("overlap-note")).toBeVisible();
    await expect(returns.getByTestId("unranked-note")).toHaveCount(0);
    expect(await returns.innerText()).not.toMatch(/Robust z|\bz [+−-]\d/);

    // Sorted on 1 day: fewest days as extreme first. HACK's count is over its own 98 days, so it is not ranked
    // against the others: listed last in its group, and the page says why.
    await expect(table.locator("thead a.sort")).toHaveCount(3);
    await table.getByRole("link", { name: /^1\s+day/ }).click();
    await expect(page).toHaveURL(/\/industries\?view=unusual&sort=d1&window=60#returns-title$/);
    await expect(table.locator("th[aria-sort=ascending]")).toHaveCount(1);
    const hackGroup = table.locator("tbody").filter({ has: page.locator("tr[data-ticker=HACK]") });
    await expect(hackGroup.locator("tr[data-ticker]").last()).toHaveAttribute("data-ticker", "HACK");
    await expect(returns.getByTestId("other-length-note")).toBeVisible();

    // Back through the window toggle below: the view stays.
    await page.getByTestId("sensitivities").getByRole("link", { name: /^Past year/ }).click();
    await expect(page).toHaveURL(/\/industries\?view=unusual&sort=d1#sens-title$/);
    await expect(table).toHaveAttribute("data-view", "unusual");
    await noSideScroll(page);
    await expectNoA11yViolations(page);
  });

  test("each fund's 60 closes: a line at desktop widths, its dates in the head; not drawn on a phone", async ({ page }) => {
    await page.goto("/industries");
    const head = page.getByTestId("spark-head");
    if (test.info().project.name === "mobile-320") {
      await expect(head).toBeHidden();
      await expect(page.getByTestId("fund-spark").first()).toBeHidden();
      await expect(page.getByTestId("spark-note")).toBeHidden();
      return;
    }
    await expect(head).toContainText(UNUSUAL.range);
    await expect(page.getByTestId("fund-spark").locator("svg path")).toHaveCount(UNUSUAL.funds);
    await expect(page.getByTestId("fund-spark").first()).toContainText("Closes over the past 60 sessions: from ");
    await expect(page.locator("tr[data-ticker=KRE] [data-testid=fund-spark]")).toHaveAttribute("data-stale", "");
    await expect(page.getByTestId("spark-note")).toHaveText("Each line is on its own scale: read its shape, not its height against another row’s.");
  });

  test("on a phone the Returns unit sits in each header in plain sight, and each cell is still read with it", async ({ page }) => {
    test.skip(test.info().project.name !== "mobile-320", "phone width only");
    for (const [q, unit] of [["", "%"], ["?view=rel", "pp"]] as const) {
      await page.goto(`/industries${q}`);
      const table = page.getByTestId("returns-table");
      for (const name of ["1 day", "5 days", "20 days", "Year to date"]) {
        const th = table.locator("thead th").filter({ hasText: name });
        await expect(th.locator(".funds__unit--narrow")).toBeVisible();
        await expect(th.locator(".funds__unit--narrow")).toHaveText(unit);
      }
      // The unit leaves the cell's face (its box is clipped to a pixel), not its accessible text.
      const cell = table.locator("tr[data-ticker=XLC] td").first();
      expect(await cell.locator(".funds__u").evaluate((u) => u.getBoundingClientRect().width)).toBeLessThanOrEqual(1);
      expect(await cell.ariaSnapshot()).toMatch(new RegExp(`- cell "[+−-]\\d+\\.\\d\\d ?${unit}"`));
    }
  });

  test("both tables fit the screen on a phone: no sideways scroll at 390 and 320", async ({ page }) => {
    test.skip(test.info().project.name !== "mobile-320", "phone widths only");
    for (const width of [390, 320]) {
      await page.setViewportSize({ width, height: 720 });
      for (const q of ["", "?view=rel&window=60", "?view=unusual"]) {
        await page.goto(`/industries${q}`);
        for (const id of ["returns-table", "sens-table"]) {
          const [inner, box] = await page.getByTestId(id).evaluate((t) => [t.scrollWidth, t.parentElement!.clientWidth]);
          expect(inner, `${id} at ${width}${q}`).toBeLessThanOrEqual(box);
        }
        await noSideScroll(page);
      }
    }
  });
});
