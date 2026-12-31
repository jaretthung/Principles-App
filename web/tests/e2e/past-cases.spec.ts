import { expect, test, type Page } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { A11Y_TAGS } from "./a11y";
import { largeText } from "./card-bar";
import { codeHolds, settled, wordsHold } from "./settled";
import { openCases } from "./folds";
import packs from "../../fixtures/briefs.json" with { type: "json" };

// Similar past days (phase 6): the aligned chart and the list that drives it.
// 2024-05-07 CPER has six own cases, one a market day and one under 20 sessions old.

async function expectNoA11yViolations(page: Page) {
  await settled(page);
  const results = await new AxeBuilder({ page }).withTags(A11Y_TAGS).analyze();
  expect(results.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`)).toEqual([]);
}

async function expectNoSidewaysScroll(page: Page) {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(overflow).toBeLessThanOrEqual(0);
}

const chosen = (page: Page) => page.getByTestId("past-cases").getByTestId("case-detail").filter({ visible: true });

test("the list chooses the case: the chart, the detail and the URL follow, by keyboard too", async ({ page }) => {
  await page.goto("/days/2024-05-07?card=size-cper");
  await openCases(page);
  const cases = page.getByTestId("past-cases");
  await expect(cases.getByRole("heading", { name: "Similar past days" })).toBeVisible();
  await expect(cases.getByRole("img", { name: /each past case’s path/ })).toBeVisible();

  // The first case is chosen to start with, and only its detail shows.
  await expect(chosen(page)).toHaveCount(1);
  await expect(chosen(page)).toHaveAttribute("data-case", "CPER-2016-05-09");
  await expect(chosen(page).getByTestId("case-event")).toHaveText("Not known: the event data does not reach back that far.");
  await expect(cases.locator(".pc-chosen").filter({ visible: true })).toHaveText("CPER, May 9, 2016 (chosen below)");

  // Choose by keyboard: arrow keys move through the radio group.
  await expect(cases).toHaveAttribute("data-live", "");
  await cases.getByRole("radio", { name: /CPER Feb 23, 2024/ }).focus();
  await page.keyboard.press("ArrowDown");
  await expect(cases.getByRole("radio", { name: /CPER Dec 19, 2023/ })).toBeChecked();
  await expect(chosen(page)).toHaveAttribute("data-case", "CPER-2023-12-19");
  await expect(chosen(page)).toContainText("the whole market moved hard that day, so net of SPY");
  await expect(page).toHaveURL(/[?&]case=CPER-2023-12-19/);
  await expect(page).toHaveURL(/[?&]card=size-cper/);
  await expectNoA11yViolations(page);
  await expectNoSidewaysScroll(page);

  // A reload keeps the choice.
  await page.reload();
  await expect(chosen(page)).toHaveAttribute("data-case", "CPER-2023-12-19");
});

test("a click on a case's line chooses it", async ({ page }) => {
  await page.goto("/days/2024-05-07?card=size-cper");
  await openCases(page);
  const cases = page.getByTestId("past-cases");
  // The pointer shortcut needs the page's script: wait until it is attached.
  await expect(cases).toHaveAttribute("data-live", "");
  // Dispatched on the line itself: lines overlap, so a click at a point could land on another.
  await cases.locator('.pc-chart__frame[data-unit="pct"] .pc-hit[data-pick="4"]').dispatchEvent("click");
  await expect(cases.getByRole("radio", { name: /CPER Apr 26, 2024/ })).toBeChecked();
  await expect(chosen(page)).toContainText("Only 7 trading days so far, so the chart’s line stops there.");
  await expect(page).toHaveURL(/[?&]case=CPER-2024-04-26/);
});

test("a case chosen, the next card, then Back: the case the address names is the one shown", async ({ page }) => {
  await page.goto("/days/2024-05-07?card=size-cper");
  const cases = page.getByTestId("past-cases");
  await expect(cases).toHaveAttribute("data-live", "");
  await openCases(page);
  const radio = cases.getByRole("radio", { name: /CPER Apr 26, 2024/ });
  await expect(radio).not.toBeChecked();
  await radio.click();
  await expect(page).toHaveURL(/\?card=size-cper&case=CPER-2024-04-26$/);
  const down = () => page.locator("dialog.detail").evaluate((d) => d.scrollTop);
  const left = await down();
  expect(left, "the card was left some way down").toBeGreaterThan(0);
  await page.getByTestId("panel-next").click();
  await expect(page).not.toHaveURL(/card=size-cper/);
  await expect(cases.getByRole("radio", { name: /CPER Apr 26, 2024/ })).toHaveCount(0);
  await page.goBack();
  await expect(page).toHaveURL(/\?card=size-cper&case=CPER-2024-04-26$/);
  await expect(radio).toBeChecked();
  await expect(page.getByTestId("case-detail").filter({ visible: true })).toHaveAttribute("data-case", "CPER-2024-04-26");
  // Its fold is opened for the reader, who stays where Back put them: where they left the card.
  await expect(page.getByTestId("panel-next")).toBeFocused();
  const back = await down();
  expect(Math.abs(back - left), "px from where it was left").toBeLessThanOrEqual(1);
  // And two frames on: a scroll that follows the opening could still have been on its way.
  await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
  expect(await down()).toBe(back);
});

test("an address naming a case that isn't in the list shows the first choice, and is left as it is", async ({ page }) => {
  await page.goto("/days/2024-05-07?card=size-cper");
  const cases = page.getByTestId("past-cases");
  const first = await cases.locator('input[name="case"]:checked').getAttribute("value");
  await page.goto("/days/2024-05-07?card=size-cper&case=CPER-1999-01-01");
  await expect(cases).toHaveAttribute("data-live", "");
  await expect(cases.locator('input[name="case"]:checked')).toHaveValue(first!);
  await expect(page).toHaveURL(/&case=CPER-1999-01-01$/);
});

test("the whole history marks every similar day; a case's marker, clicked, chooses that case", async ({ page }) => {
  await page.goto("/days/2024-05-07?card=size-cper");
  const cases = page.getByTestId("past-cases");
  await openCases(page);
  const history = cases.getByTestId("price-history");
  await expect(history.getByRole("img", { name: /CPER since 2010, each week’s close as a percent of the latest, with dividends and splits counted, on a log scale/ })).toBeVisible();
  await expect(history.locator(".pc-hit--mark")).toHaveCount(6);
  await expect(cases).toHaveAttribute("data-live", "");
  // A marker is a dot drawn as a zero-length path, so its box is empty: click where it is painted.
  const at = await history.locator('.pc-hit--mark[data-pick="3"]').evaluate((el) => {
    el.scrollIntoView({ block: "center" });
    const r = el.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  });
  await page.mouse.click(at.x, at.y);
  await expect(cases.getByRole("radio", { name: /CPER Mar 29, 2018/ })).toBeChecked();
  await expect(chosen(page)).toHaveAttribute("data-case", "CPER-2018-03-29");
  await expect(page).toHaveURL(/[?&]case=CPER-2018-03-29/);

  // Every marked day is in a table, so none is reachable only by pointer.
  await history.getByText("All 14 similar days on this chart").click();
  const table = history.getByTestId("history-markers");
  await expect(table.getByRole("row")).toHaveCount(1 + 14);
  await expect(table.getByRole("row").filter({ hasText: "Yes, as a case" })).toHaveCount(6);
  await expectNoA11yViolations(page);
  await expectNoSidewaysScroll(page);
});

test("the paths switch between % and times one day's usual swing, and each case's numbers are in a table", async ({ page }) => {
  await page.goto("/days/2024-05-07?card=size-cper&case=CPER-2018-03-29");
  const cases = page.getByTestId("past-cases");
  const frame = (unit: string) => cases.locator(`.pc-chart__frame[data-unit="${unit}"]`);
  await expect(frame("pct")).toBeVisible();
  await expect(frame("swings")).toBeHidden();
  await cases.getByRole("radio", { name: "Times one day’s usual swing" }).check();
  await expect(frame("swings")).toBeVisible();
  await expect(frame("pct")).toBeHidden();

  await expect(chosen(page)).toHaveAttribute("data-case", "CPER-2018-03-29");
  await chosen(page).getByText("The path in numbers").click();
  const table = chosen(page).getByRole("table");
  await expect(table.getByRole("rowheader", { name: "the day" })).toBeVisible();
  await expect(table.getByRole("row")).toHaveCount(1 + 26);
  await expectNoA11yViolations(page);
  await expectNoSidewaysScroll(page);
});

test("a later move that prints as zero is given no direction, whichever side of zero it is stored on", async ({ page }) => {
  // The stored figure first: CPER's 2018-03-29 case is −0.04 usual daily swings 20 trading days on, which prints as 0.0.
  type Item = { ticker: string; date: string; outcome: { swings_20: number | null } };
  type Card = { id: string; past_cases?: { items?: Item[] } };
  const brief = (packs.briefs as unknown as { date: string; data_pack: { cards: Card[] } }[]).find((b) => b.date === "2024-05-07")!;
  const item = brief.data_pack.cards.find((c) => c.id === "size-cper")!.past_cases!.items!.find((i) => i.ticker === "CPER" && i.date === "2018-03-29")!;
  expect(item.outcome.swings_20).toBe(-0.04);

  await page.goto("/days/2024-05-07?card=size-cper&case=CPER-2018-03-29");
  await expect(chosen(page)).toHaveAttribute("data-case", "CPER-2018-03-29");
  const next = chosen(page).getByTestId("case-next").getByRole("listitem");
  await expect(next.filter({ hasText: "20 trading days on:" })).toHaveText("20 trading days on: moved by under 0.1 times one day’s usual swing");
  // A non-zero move beside it keeps its direction.
  await expect(next.filter({ hasText: "5 trading days on:" })).toHaveText("5 trading days on: rose by 2.9 times one day’s usual swing");
});

test("a card with no similar past days says why, in words", async ({ page }) => {
  await page.goto("/days/2024-05-07?card=streak-axp");
  const cases = page.getByTestId("past-cases");
  await expect(cases.getByTestId("past-cases-note")).toHaveText(
    "None shown. The search goes by the size of the day’s price move and starts from about 2 usual daily swings; AXP’s was 1.3 that day.");
  await expect(cases.getByRole("img")).toHaveCount(0);
});

test("the past cases wait behind one line that says how many; it opens by keyboard and without the page's code", async ({ browser }) => {
  const context = await browser.newContext({ javaScriptEnabled: false });
  const page = await context.newPage();
  await page.goto("/days/2024-05-07?card=size-cper");
  const cases = page.getByTestId("past-cases");
  await expect(cases.getByText("6 past days of CPER’s own with a move like the one on May 7, 2024. Each is one case: not a rate and not a forecast.")).toBeVisible();
  await expect(cases.getByTestId("price-history")).toBeHidden();
  await expect(chosen(page)).toHaveCount(0);
  const line = cases.getByText("See the 6 cases: any event on those days, their paths, and what came next");
  expect((await line.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  await line.focus();
  await page.keyboard.press("Enter");
  await expect(cases.getByTestId("price-history")).toBeVisible();
  await expect(chosen(page)).toHaveCount(1);
  await context.close();
});

test("without script, the list still chooses the case", async ({ browser }) => {
  const context = await browser.newContext({ javaScriptEnabled: false });
  const page = await context.newPage();
  await page.goto("/days/2024-05-07?card=size-cper&case=CPER-2019-09-23");
  await expect(chosen(page)).toHaveAttribute("data-case", "CPER-2019-09-23");
  // By keyboard: a pointer click waits for animation frames, which a page without script may not run.
  await page.getByTestId("past-cases").getByRole("radio", { name: /CPER Sep 23, 2019/ }).focus();
  await page.keyboard.press("ArrowUp");
  await expect(chosen(page)).toHaveAttribute("data-case", "CPER-2024-04-26");
  await context.close();
});

test("a researched cause shows like a brief's: basis, what was reported with its source linked, our reading, and later sources marked", async ({ page }) => {
  await page.goto("/days/2024-05-07?card=size-cper&case=CPER-2024-02-23");
  const cause = chosen(page).getByTestId("case-cause");
  await expect(cause).toHaveAttribute("data-state", "researched");
  await expect(cause).toContainText("Researched later, with hindsight, on Nov 30, 2026.");
  await expect(cause.getByTestId("basis")).toHaveText("Cause reported by a cited source");
  await expect(cause.getByTestId("reported").getByRole("link", { name: /\[1\] Example Wire/ }))
    .toHaveAttribute("href", "https://example.com/synthetic/smelters-restart-output");
  await expect(cause.getByTestId("reading")).toContainText("Our reading, not confirmed by a source");
  await expect(cause.getByTestId("cause-source")).toHaveCount(2);
  await expect(cause.locator("[data-testid=cause-source][data-later]")).toContainText("published later");
  await expect(cause.getByTestId("later-note")).toBeVisible();
  await expectNoA11yViolations(page);
  await expectNoSidewaysScroll(page);
});

test("research that failed its checks or was withdrawn shows only its status, never its text", async ({ page }) => {
  await page.goto("/days/2024-05-07?card=size-cper&case=CPER-2018-03-29");
  await expect(chosen(page).getByTestId("case-cause")).toHaveAttribute("data-state", "withdrawn");
  await expect(chosen(page).getByTestId("case-withdrawn-reason")).toHaveText(/^Why: The cited report was about a tariff decision/);
  await page.goto("/days/2024-05-07?card=size-cper&case=CPER-2019-09-23");
  await expect(chosen(page).getByTestId("case-cause")).toHaveText("Researched, but the write-up did not pass the checks, so it is not shown.");
  await expect(page.getByText(/must never appear/)).toHaveCount(0);
});

test("the list of cases with the longest names a row can hold: whole, clear of its figure, and inside its box, in large text on a small phone too", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 720 });
  await page.goto("/days/2024-10-11?card=size-acn");
  await openCases(page);
  const list = page.locator(".pc-list");
  await codeHolds(list);
  // The longest name in data/instruments.json, and the one with the longest word.
  const said = await list.evaluate((el) => {
    const names = ["iShares Investment Grade Corporate Bond (LQD)", "Intercontinental Exchange (ICE)"];
    el.querySelectorAll(".pc-pick__name").forEach((n, i) => { (n.firstChild as Text).data = names[i % 2]!; });
    return el.textContent;
  });
  for (const percent of [100, 150, 175, 200]) {
    await largeText(page, percent);
    for (const width of [320, 344, 360, 390, 430]) {
      await page.setViewportSize({ width, height: 720 });
      await expect.poll(() => page.evaluate(() => innerWidth)).toBe(width);
      const rows = await list.locator(".pc-pick").evaluateAll((picks) => picks.map((pick) => {
        const drawn = (s: string) => { const r = document.createRange(); r.selectNodeContents(pick.querySelector(s)!); return [...r.getClientRects()]; };
        const box = pick.getBoundingClientRect(), name = drawn(".pc-pick__name"), move = drawn(".pc-pick__move");
        return {
          past: [...name, ...move].some((r) => r.right > box.right + 0.5 || r.left < box.left - 0.5),
          over: name.some((a) => move.some((b) => a.right > b.left + 0.5 && a.left < b.right - 0.5 && a.bottom > b.top + 3 && a.top < b.bottom - 3)),
        };
      }));
      expect(rows.length).toBeGreaterThan(1);
      expect.soft(rows.filter((r) => r.past || r.over), `${percent}% at ${width}px`).toEqual([]);
      expect.soft(await page.locator("dialog.detail").evaluate((d) => d.scrollWidth - d.clientWidth), `${percent}% at ${width}px: sideways`).toBeLessThanOrEqual(0);
    }
  }
  await wordsHold(list, said);
});
