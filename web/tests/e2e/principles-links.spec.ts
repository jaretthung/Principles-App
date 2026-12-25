import { expect, test, type Page } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { A11Y_TAGS } from "./a11y";
import { settled } from "./settled";
import sides from "../../fixtures/library-links-sides-synthetic.json" with { type: "json" };
import links from "../../fixtures/library-links-synthetic.json" with { type: "json" };
import { stored } from "../stored";
import { num } from "../../lib/format";
import { SIDES_RELEASE } from "../../lib/library";

// The principles page with the build session's links board (fixtures/library-links-synthetic.json, served on 3111
// by MCA_LIBRARY_SAMPLE=links; made-up cards and releases, 2025-06-30, a day with no brief), and its twin that could
// not build its links (library-links-error-synthetic.json, 3112: card_links and release_links null).
//   release_links: JOBLESS_CLAIMS → claims_up_2y_down fired; CPI → cpi_hot_2y_up and cpi_hot_spx_down not fired.
//   card_links: synthetic-xle (XLE, target of oil_up_energy_over, fired); synthetic-uso (USO, read by three oil
//   claims' conditions, fired); synthetic-gld (GLD, target of dollar_up_gold_down, fired Jun 26, window open).
// 3114 serves the same day where both CPI claims fire on the pack's figure while the stored first prints size the same
// print below their threshold (library-links-sides-synthetic.json: sides_differ on their release links and readings).
const LINKS = "http://localhost:3111";
const ERROR = "http://localhost:3112";
const SIDES = "http://localhost:3114";
const DAY = "2025-06-30";
const BUNDLE = /\/_next\/static\/.*\.js(\?|$)/;
// A principle's line when its release did not fire it: the page's "Not fired:", then the board's stored reason verbatim.
const notFired = (claim: string) => `Not fired: ${stored((links.library_board.release_links as { claim: string; reason?: string | null }[])
  .find((l) => l.claim === claim)!.reason, `release_links ${claim}.reason`)}.`;

const practiceOff = (page: Page) => page.addInitScript(() => localStorage.setItem("mca.hideWhy", "0"));
const revealed = (page: Page, ids: string[]) =>
  page.addInitScript(([d, k]) => localStorage.setItem("mca.revealed", JSON.stringify({ [d as string]: k })), [DAY, ids] as const);
const card = (page: Page, id: string) => page.locator(`[data-testid=today-card][data-why-key=${id}]`);

async function noA11yViolations(page: Page) {
  await settled(page);
  const results = await new AxeBuilder({ page }).withTags(A11Y_TAGS).analyze();
  expect(results.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`)).toEqual([]);
}

test("releases: one line per release, fired in the board's words, not fired with the stored reason; always visible", async ({ page }) => {
  await page.goto(`${LINKS}/principles`);
  await expect(page.locator("html")).toHaveAttribute("data-hide-why", "");
  const releases = page.getByTestId("today-release");
  await expect(releases).toHaveCount(2);
  const claims = releases.filter({ has: page.locator("[data-claim=claims_up_2y_down]") });
  await expect(claims).toContainText("Weekly jobless claims: tests 1 principle.");
  await expect(claims.locator("li")).toHaveText(
    ["Principle: Initial jobless claims well above their recent level pull the 2-year Treasury yield down on the day. Fired (may not count as a new case)."]);
  const cpi = page.locator("[data-testid=today-release][data-key=CPI]");
  await expect(cpi).toContainText("Consumer prices (CPI): tests 2 principles.");
  await expect(cpi.locator("li")).toHaveCount(2);
  for (const id of ["cpi_hot_2y_up", "cpi_hot_spx_down"]) {
    await expect(cpi.locator(`li[data-claim=${id}]`)).toContainText(notFired(id));
  }
  await expect(cpi.locator("li").first().getByRole("link")).toHaveAttribute("href", "/principles?claim=cpi_hot_2y_up");
  await expect(releases.first()).toBeVisible();
  // No raw event key reaches a reader: each release by the board's stored name.
  expect(await page.getByTestId("today").innerText()).not.toMatch(/JOBLESS_CLAIMS|\bCPI:/);
  await noA11yViolations(page);
});

test("cards, practice on: only how many are tied, no card named, until that card is open on the day", async ({ page }) => {
  await page.goto(`${LINKS}/principles`);
  const count = page.getByTestId("today-card-count");
  await expect(count).toBeVisible();
  await expect(count).toHaveText(
    "3 of today’s cards are tied to a principle. Each shows here once you have called or shown that card on the day page.");
  // No brief for this day, so no link to it.
  await expect(count.getByRole("link")).toHaveCount(0);
  for (const id of ["synthetic-xle", "synthetic-uso", "synthetic-gld"]) await expect(card(page, id)).toBeHidden();
  // What a reader sees (the lines are in the page, hidden): no ticker.
  expect(await page.getByTestId("today").innerText()).not.toMatch(/XLE|USO|GLD/);
});

test("cards: a card opened on the day shows its own lines, and only its own", async ({ page }) => {
  await revealed(page, ["synthetic-xle", "synthetic-gld"]);
  await page.goto(`${LINKS}/principles`);
  await expect(card(page, "synthetic-xle")).toBeVisible();
  await expect(card(page, "synthetic-xle").locator(".today__name")).toHaveText("XLE");
  await expect(card(page, "synthetic-xle").locator("li")).toHaveText([
    "Principle: After a month-long oil rally, energy stocks beat the S&P 500 over the following month. "
    + "XLE is the principle’s target; fired today (may not count as a new case).",
  ]);
  await expect(card(page, "synthetic-gld")).toContainText("GLD is the principle’s target; fired Jun 26, 2025, and its window takes in today.");
  await expect(card(page, "synthetic-uso")).toBeHidden();
  await noA11yViolations(page);
});

test("cards: arriving by a link, the page's code marks the opened card", async ({ page }) => {
  await revealed(page, ["synthetic-uso"]);
  await page.goto(`${LINKS}/days`);
  await page.getByRole("navigation", { name: "Pages" }).getByRole("link", { name: "Principles" }).click();
  await expect(page).toHaveURL(/\/principles$/);
  await expect(card(page, "synthetic-uso")).toBeVisible();
  await expect(card(page, "synthetic-uso").locator("li")).toHaveCount(3);
  for (const li of await card(page, "synthetic-uso").locator("li").all()) await expect(li).toContainText("The principle’s condition reads USO; fired today (may not count as a new case).");
  await expect(card(page, "synthetic-xle")).toBeHidden();
});

test("cards: a card opened on the day shows in a claim's detail opened by a click on the index", async ({ page }) => {
  await revealed(page, ["synthetic-xle"]);
  // Practice mode stays on, for the cards' own rule: the record they stand in is opened by its Show.
  await page.goto(`${LINKS}/principles`);
  await page.locator("[data-testid=claim-row][data-claim=oil_up_energy_over]").getByRole("link").click();
  await expect(page).toHaveURL(/\?claim=oil_up_energy_over$/);
  const panel = page.getByTestId("detail-panel");
  await expect(panel.locator("[data-testid=detail-card][data-why-key=synthetic-xle]")).toBeHidden();
  await panel.getByTestId("show-record").click();
  await expect(panel.locator("[data-testid=detail-card][data-why-key=synthetic-xle]")).toBeVisible();
  await expect(panel.locator("[data-testid=detail-card][data-why-key=synthetic-uso]")).toBeHidden();
});

test("cards, practice off: every card's lines, and no count", async ({ page }) => {
  await practiceOff(page);
  await page.goto(`${LINKS}/principles`);
  await expect(page.getByTestId("today-card-count")).toBeHidden();
  for (const id of ["synthetic-xle", "synthetic-uso", "synthetic-gld"]) await expect(card(page, id)).toBeVisible();
});

test("cards: with only the head script, an opened card still shows", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await revealed(page, ["synthetic-gld"]);
  await page.route(BUNDLE, (r) => r.abort());
  await page.goto(`${LINKS}/principles`);
  await expect(card(page, "synthetic-gld")).toBeVisible();
  await expect(card(page, "synthetic-xle")).toBeHidden();
  expect(errors).toEqual([]);
});

test.describe("without JavaScript", () => {
  test.use({ javaScriptEnabled: false });
  test("nothing can be revealed, so nothing is held back", async ({ page }) => {
    await page.goto(`${LINKS}/principles`);
    for (const id of ["synthetic-xle", "synthetic-uso", "synthetic-gld"]) await expect(card(page, id)).toBeVisible();
    await expect(page.getByTestId("today-card-count")).toBeHidden();
  });
});

test("a claim's detail: where it fired lists today's release and card lines, the cards by the same rule", async ({ page }) => {
  await page.goto(`${LINKS}/principles?claim=cpi_hot_2y_up`);
  const panel = page.getByTestId("detail-panel");
  await panel.getByTestId("show-record").click();
  await expect(panel.getByTestId("detail-release")).toBeVisible();
  await expect(panel.getByTestId("detail-release")).toContainText("Consumer prices (CPI): tests 1 principle.");
  await expect(panel.getByTestId("detail-release")).toContainText(notFired("cpi_hot_2y_up"));
  await expect(panel.getByTestId("detail-card")).toHaveCount(0);

  await page.goto(`${LINKS}/principles?claim=oil_up_energy_over`);
  await panel.getByTestId("show-record").click();
  await expect(panel.getByTestId("detail-card-count")).toBeVisible();
  await expect(panel.getByTestId("detail-card-count")).toHaveText(
    "2 of today’s cards are tied to a principle. Each shows here once you have called or shown that card on the day page.");
  await expect(panel.getByTestId("detail-card")).toHaveCount(2);
  await expect(panel.getByTestId("detail-card").first()).toBeHidden();
  await expect(panel.getByTestId("cases-side")).toHaveText("expected: XLE ahead of SPY");
  await noA11yViolations(page);
});

test("a busy day: the first claim row's place is measured, and nothing scrolls sideways", async ({ page }, info) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`${LINKS}/principles`);
  const top = await page.getByTestId("claim-row").first().evaluate((e) => Math.round(e.getBoundingClientRect().top + scrollY));
  info.annotations.push({ type: "first claim row at 390", description: `${top}px` });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

// The sides board's facts, read from the fixture: today's figure and the stored history's for cpi_hot_2y_up.
const SIDES_LINE = SIDES_RELEASE;
const SIZE_TEXT = stored(sides.library_board.today_size_text, "today_size_text");
const CPI_READING = (() => {
  const e = (sides.library_board.entries as { id: string; today_reading?: { label: string; value: number; board_value: number }[] }[])
    .find((x) => x.id === "cpi_hot_2y_up")!;
  const r = e.today_reading![0]!;
  return `At this close, ${r.label}: ${num(r.value, 2)} — today’s figure, which decided. `
    + `The stored history reads ${num(r.board_value, 2)}, on the other side of the threshold.`;
})();

test("today's figure decided: said on each such line, and the board's rule once in each view", async ({ page }) => {
  await practiceOff(page);
  await page.goto(`${SIDES}/principles`);
  const today = page.getByTestId("today");
  await expect(today.locator("[data-testid=today-release][data-key=CPI]").getByTestId("sides-differ")).toHaveText([SIDES_LINE, SIDES_LINE]);
  await expect(today.locator("[data-testid=today-release][data-key=JOBLESS_CLAIMS]").getByTestId("sides-differ")).toHaveCount(0);
  await expect(page.getByTestId("today-size-text")).toHaveCount(1);
  await expect(page.getByTestId("today-size-text")).toHaveText(SIZE_TEXT);

  // Opened by a click on its row (client navigation): the reading and the release line say it, the rule once more.
  await page.locator("[data-testid=claim-row][data-claim=cpi_hot_2y_up]").getByRole("link", { name: /^Principle: / }).click();
  await expect(page).toHaveURL(/\/principles\?claim=cpi_hot_2y_up$/);
  const panel = page.getByTestId("detail-panel");
  await expect(panel.locator("[data-testid=claim-reading][data-sides-differ]")).toHaveText(CPI_READING);
  await expect(panel.getByTestId("sides-differ")).toHaveText(SIDES_LINE);
  await expect(panel.getByTestId("today-size-text")).toHaveCount(1);
  await expect(panel.getByTestId("today-size-text")).toHaveText(SIZE_TEXT);
  // No raw series id anywhere in the panel.
  expect(await panel.innerText()).not.toMatch(/surprise:[A-Z]|CPILFESL/);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await noA11yViolations(page);
});

test("where nothing differs, nothing is said: no line, no rule", async ({ page }) => {
  await page.goto(`${LINKS}/principles`);
  await expect(page.getByTestId("sides-differ")).toHaveCount(0);
  await expect(page.getByTestId("today-size-text")).toHaveCount(0);
  await page.goto(`${SIDES}/principles?claim=claims_up_2y_down`);
  await expect(page.getByTestId("detail-panel").getByTestId("claim-reading")).toHaveText(/^At this close, Initial jobless claims surprise: /);
  await expect(page.getByTestId("detail-panel").getByTestId("today-size-text")).toHaveCount(0);
});

test("the board that could not build its links: one quiet line each, never the error", async ({ page }) => {
  await page.goto(`${ERROR}/principles`);
  await expect(page.getByTestId("today-releases-error")).toHaveText("Not available tonight.");
  await expect(page.getByTestId("today-cards-error")).toHaveText("Not available tonight.");
  await expect(page.getByTestId("today-release")).toHaveCount(0);
  await expect(page.getByTestId("today-card")).toHaveCount(0);
  await expect(page.locator("body")).not.toContainText(/KeyError|AttributeError/);
  // The rest of the board is the same.
  await expect(page.getByTestId("today-fired")).toContainText("Principle: Initial jobless claims");
  await page.goto(`${ERROR}/principles?claim=cpi_hot_2y_up`);
  await page.getByTestId("show-record").click();
  await expect(page.getByTestId("detail-releases-error")).toBeVisible();
  await expect(page.getByTestId("detail-releases-error")).toHaveText("Releases: not available tonight.");
  await noA11yViolations(page);
});
