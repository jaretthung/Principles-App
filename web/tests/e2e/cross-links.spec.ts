import { expect, test } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { A11Y_TAGS } from "./a11y";
import ind from "../../fixtures/industries.json" with { type: "json" };
import briefs from "../../fixtures/briefs.json" with { type: "json" };
import { longDate } from "../../lib/format";
import { targetText } from "../../lib/industries";

// Links between pages (lib/entities.ts): a fund named on the day page goes to its row on the industries board, which
// says which board's date it is; a ticker the board does not have stays plain; the board's date goes to its day.
// Served by the fixtures server (3100), whose industries board (fixtures/industries.json) has a brief on its date.

const BOARD = ind.industry_board[0]!;
const ON_BOARD = new Set(BOARD.board.funds.map((f) => f.ticker));
// The fixtures' day the board is from: a regenerated fixture that moves either fails here, not quietly below.
const DAY = BOARD.date;
if (!briefs.briefs.some((b) => b.date === DAY)) throw new Error(`fixtures/briefs.json has no day for the industries board's date ${DAY}`);

async function expectNoA11yViolations(page: import("@playwright/test").Page) {
  const results = await new AxeBuilder({ page }).withTags(A11Y_TAGS).analyze();
  expect(results.violations).toEqual([]);
}

// The board's own day, and an earlier fixture day: the second says the board is not the day the reader came from.
const OTHER = briefs.briefs.map((b) => b.date).find((d) => d !== BOARD.date)!;
for (const from of [BOARD.date, OTHER]) {
  test(`a fund named in Sectors on ${from} goes to its row on the industries board, marked with the board's date; every Returns toggle keeps it`, async ({ page }) => {
    const line = targetText(BOARD.date, from);
    await page.goto(`/days/${from}`);
    await page.locator("#ctx-sectors a").click();
    const panel = page.getByRole("dialog", { name: "Sectors" });
    const links = panel.getByTestId("fund-link");
    await expect(panel.getByRole("heading", { level: 2, name: "Sectors" })).toBeVisible();
    await expect(links.first()).toBeVisible();
    // Every sector fund on the board is a link, and only those.
    const rows = await panel.locator("tbody th[scope=row]").evaluateAll((ths) => ths.map((th) => ({
      ticker: th.querySelector(".ticker")!.textContent!.trim(), linked: th.querySelector("a[data-testid=fund-link]") !== null,
    })));
    expect(rows.length).toBeGreaterThan(0);
    for (const r of rows) expect(r.linked, r.ticker).toBe(ON_BOARD.has(r.ticker));
    const tickers = await links.evaluateAll((as) => as.map((a) => a.getAttribute("data-ticker")!));
    expect(tickers.length).toBeGreaterThan(0);
    const t = tickers[tickers.length - 1]!;

    await panel.locator(`[data-testid=fund-link][data-ticker="${t}"]`).click();
    await expect(page).toHaveURL(new RegExp(`/industries\\?fund=${t}&from=${from}#fund-${t}$`));
    const marked = async () => {
      const row = page.locator(`#fund-${t}`);
      await expect(row).toHaveAttribute("data-target", "");
      await expect(row.getByTestId("fund-target")).toHaveText(line);
      await expect(page.locator("tr[data-target]")).toHaveCount(1);
      // Every toggle on the page keeps the fund and the day the link sat on.
      const hrefs = await page.locator('main a[href^="/industries?"]').evaluateAll((as) => as.map((a) => a.getAttribute("href")!));
      expect(hrefs.length).toBeGreaterThan(0);
      for (const h of hrefs) expect(h, h).toContain(`fund=${t}&from=${from}`);
    };
    await marked();
    // Found where it lands: its name, mark and date line whole on screen, with no sideways scroll at any width.
    await expect(page.locator(`#fund-${t} th.fund`)).toBeInViewport({ ratio: 1 });
    // The page's title is swapped in just after a client navigation lands: check once it has.
    await expect(page).toHaveTitle(/Industries/);
    await expectNoA11yViolations(page);

    // The reader changes the view, then the sort: the row stays marked, under the same line.
    await page.getByRole("link", { name: "Against the S&P 500" }).click();
    await expect(page).toHaveURL(/view=rel/);
    await marked();
    await page.getByTestId("returns-table").locator("a.sort").first().click();
    await expect(page).toHaveURL(/sort=/);
    await expect(page.getByTestId("returns-table").locator("th[aria-sort]")).toHaveCount(1);
    await marked();

    // And the board's date goes back to its day.
    await page.getByTestId("asof-day").click();
    await expect(page).toHaveURL(new RegExp(`/days/${BOARD.date}$`));
  });
}

// A fund that leads a card on the board's day links to that card from its Returns row (lib/board-cards.ts).
const LEADS = (briefs.briefs.find((b) => b.date === DAY)!.data_pack.cards as { id: string; ticker?: string | null }[])
  .filter((c) => c.ticker && ON_BOARD.has(c.ticker)) as { id: string; ticker: string }[];

test("a fund that leads a card on the board's day links to it: the card opens on that day, Back returns to the table, Close shows the day", async ({ page }) => {
  expect(LEADS.length).toBeGreaterThan(0);
  await page.goto("/industries");
  const links = page.getByTestId("fund-card");
  // Those rows only: not a pair's, and not a fund grouped under another's card.
  expect(await links.evaluateAll((as) => as.map((a) => a.closest("tr")!.getAttribute("data-ticker")))).toEqual(LEADS.map((c) => c.ticker));
  await expectNoA11yViolations(page);
  for (const c of LEADS) {
    // Its name begins with the words seen and says which fund and day, so no two rows' links sound the same.
    const link = page.locator(`#fund-${c.ticker}`).getByRole("link", { name: `Card for this day (${c.ticker}, ${longDate(DAY)})`, exact: true });
    await link.click();
    await expect(page).toHaveURL(new RegExp(`/days/${DAY}\\?card=${c.id}$`));
    const panel = page.getByTestId("detail-panel");
    await expect(panel).toBeVisible();
    await expect(panel.locator("article[data-card-id]")).toHaveAttribute("data-card-id", c.id);
    await page.goBack();
    await expect(page).toHaveURL(/\/industries$/);
    await expect(link).toBeVisible();
    await link.click();
    await expect(panel).toBeVisible();
    await panel.getByRole("button", { name: "Close" }).or(panel.getByRole("link", { name: "Close" })).first().click();
    await expect(page.getByTestId("detail-panel")).toHaveCount(0);
    await expect(page).toHaveURL(new RegExp(`/days/${DAY}$`));
    await page.goto("/industries");
  }
});

test("the card links are there from the first paint: no row moves while the industries page loads", async ({ page }) => {
  await page.addInitScript(() => {
    const w = window as unknown as { shifts: string[] };
    w.shifts = [];
    new PerformanceObserver((l) => {
      for (const e of l.getEntries() as (PerformanceEntry & { value: number; sources?: { node?: Node | null }[] })[]) {
        w.shifts.push(`${e.value.toFixed(4)} ${(e.sources ?? []).map((s) => (s.node as Element | null)?.nodeName).join(",")}`);
      }
    }).observe({ type: "layout-shift", buffered: true });
  });
  const res = await page.goto("/industries");
  expect((await res!.text()).match(/data-testid="fund-card"/g)).toHaveLength(LEADS.length);
  await page.waitForLoadState("networkidle");
  await expect(page.getByTestId("fund-card")).toHaveCount(LEADS.length);
  expect(await page.evaluate(() => (window as unknown as { shifts: string[] }).shifts)).toEqual([]);
});

test("in the day at a glance, only tickers on the board are links; the rest stay plain", async ({ page }) => {
  await page.goto(`/days/${DAY}?ref=glance`);
  const panel = page.getByRole("dialog", { name: "The day at a glance" });
  const heads = panel.locator("tbody th[scope=row]");
  const rows = await heads.evaluateAll((ths) => ths.map((th) => ({ text: th.textContent!.trim(), linked: !!th.querySelector("a") })));
  expect(rows.some((r) => r.linked)).toBe(true);
  expect(rows.some((r) => !r.linked)).toBe(true);
  for (const r of rows) expect(r.linked, r.text).toBe(ON_BOARD.has(r.text));
});

test("a fund the board does not have: one plain line with the board's date, nothing marked", async ({ page }) => {
  await page.goto("/industries?fund=ZZZZ#fund-ZZZZ");
  await expect(page.getByTestId("fund-missing")).toHaveText(`ZZZZ is not on the industries board for ${longDate(BOARD.date)}.`);
  await expect(page.getByTestId("fund-missing")).toHaveCount(1);
  await expect(page.getByTestId("fund-missing")).toBeInViewport();
  await expect(page.locator("tr[data-target]")).toHaveCount(0);
  await expectNoA11yViolations(page);
});

// The fixtures' day has no principle links at all; the events day (3109) has them inside each release's gate.
for (const [where, url, principles] of [["the fixtures' day", `/days/${DAY}`, false], ["the events day", "http://localhost:3109/days/2023-12-19", true]] as const) {
  test(`practice on, ${where}: before anything is revealed, no link leads to a principle, and no fund link sits in a card or a gate`, async ({ page }) => {
    await page.goto(url);
    await expect(page.locator("html")).toHaveAttribute("data-hide-why", "");
    const all = page.locator('a[href^="/principles?claim="]');
    if (principles) expect(await all.count()).toBeGreaterThan(0);
    const shown = await all.evaluateAll((as) => as.filter((a) => (a as HTMLElement).checkVisibility()).map((a) => a.getAttribute("href")));
    expect(shown).toEqual([]);
    await expect(page.locator(".why-gate [data-testid=fund-link], article.card [data-testid=fund-link]")).toHaveCount(0);
    if (principles) {
      // Shown once the reader opens the day's releases and that release's gate, and only its own.
      await page.getByTestId("releases-summary").click();
      const cpi = page.locator('[data-testid=event-row][data-event="cpi-2026-02-25"] [data-testid=tested-gate]');
      await cpi.getByTestId("tested-show").click();
      await expect(cpi.locator('a[href^="/principles?claim="]').first()).toBeVisible();
      const after = await all.evaluateAll((as) => as.filter((a) => (a as HTMLElement).checkVisibility()).length);
      expect(after).toBe(await cpi.locator('a[href^="/principles?claim="]').count());
    }
  });
}
