import { expect, test, type Page } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { A11Y_TAGS } from "./a11y";
import industries from "../../fixtures/industries.json" with { type: "json" };
import library from "../../fixtures/library.json" with { type: "json" };
import briefs from "../../fixtures/briefs.json" with { type: "json" };
import { stored } from "../stored";

// Search on 3100 (fixtures): the header link on every page, /search with and without script, the field keeping its
// focus while the URL follows it, and one live-region update per settled query.
type F = { ticker: string; label: string };
const XLE = (industries.industry_board[0]!.board.funds as F[]).find((f) => f.ticker === "XLE")!;
const XLE_LABEL = stored(XLE.label, "industry_board XLE.label");
const DATES = briefs.briefs.map((b) => b.date);
const V = library.library_versions[0]!;
const STATEMENT = stored(V.statement, `library_versions ${V.id}.statement`).replace(/^Claim: /, "");
// Three words of the statement that begin it: a title-leading query that finds this principle.
const LEAD = STATEMENT.split(/\s+/).slice(0, 3).join(" ");

// The funds' and stocks' names match "energy" too, and are too many to look up: the count is what the page lists.
const ENERGY = "2 results for “energy”. More than 5 stocks or funds match by name; add a word to see their cards.";

const isPhone = (page: Page) => (page.viewportSize()?.width ?? 1000) <= 640;
const live = (page: Page) => page.getByTestId("search-live");
const field = (page: Page) => page.getByTestId("search-input");

async function noA11yViolations(page: Page, what: string) {
  const results = await new AxeBuilder({ page }).withTags(A11Y_TAGS).analyze();
  expect(results.violations.map((v) => `${what} ${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`)).toEqual([]);
}

test("the fixture holds what the tests look for", () => {
  expect(DATES).toContain("2024-12-03");
  expect(DATES.filter((d) => d.slice(5) === "12-03")).toHaveLength(1);
  expect(XLE_LABEL).toBe("Energy");
});

test("the header links to search on every page, in one row that never runs past the screen", async ({ page }) => {
  for (const path of ["/days", `/days/${DATES[0]}`, "/principles", "/industries", "/glossary", "/search"]) {
    await page.goto(path);
    const link = page.getByTestId("search-link");
    await expect(link, path).toHaveAccessibleName("Search");
    await expect(link, path).toHaveAttribute("href", "/search");
    const box = (await link.boundingBox())!;
    expect(box.height, path).toBeGreaterThanOrEqual(44);
    expect(box.width, path).toBeGreaterThanOrEqual(44);
    const header = await page.locator(".site-header__inner").evaluate((h) => ({ sw: h.scrollWidth, cw: h.clientWidth }));
    expect(header.sw, path).toBeLessThanOrEqual(header.cw);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), path).toBe(true);
    // On a phone, beside the site name: the same row.
    const name = (await page.locator(".site-name").boundingBox())!;
    expect(Math.abs(name.y + name.height / 2 - (box.y + box.height / 2)), path).toBeLessThan(4);
  }
  // On a phone the word gives way to the magnifier; it stays the link's name.
  await expect(page.locator(".search-link__text")).toHaveCSS("position", isPhone(page) ? "absolute" : "static");
});

test("opened from the header by a click (client navigation): the field, the hint, an empty live region", async ({ page }) => {
  await page.goto("/principles");
  await page.getByTestId("search-link").click();
  await expect(page).toHaveURL(/\/search$/);
  await expect(page.getByRole("heading", { level: 1, name: "Search" })).toBeVisible();
  await expect(field(page)).toHaveAccessibleDescription(/Search days by date, cards by stock or fund, principles by what they say/);
  await expect(page.getByTestId("search-item")).toHaveCount(0);
  await expect(live(page)).toHaveText("");
  await expect(live(page)).toHaveAttribute("aria-live", "polite");
  await noA11yViolations(page, "empty");
});

test("direct load of ?q=: the results are there, grouped, linked; the live region stays quiet", async ({ page }) => {
  await page.goto(`/search?q=${encodeURIComponent("energy")}`);
  await expect(field(page)).toHaveValue("energy");
  const fund = page.getByTestId("search-group-fund").getByTestId("search-item");
  await expect(fund).toHaveCount(1);
  await expect(fund.getByRole("link")).toHaveText(XLE_LABEL);
  await expect(fund.getByRole("link")).toHaveAttribute("href", "/industries?fund=XLE#fund-XLE");
  await expect(fund).toContainText("XLE, Sectors");
  await expect(page.getByRole("heading", { level: 2 })).toHaveText(["Principles", "Funds"]);
  await expect(live(page)).toHaveText("");
  await noA11yViolations(page, "results");
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

test("a stock's cards: its days with what flagged each, and the card a day leads to still asks its question", async ({ page }) => {
  await page.goto("/search?q=johnson");
  const items = page.getByTestId("search-group-card").getByTestId("search-item");
  await expect(items).toHaveText(["Johnson & Johnson (JNJ), Dec 3, 2024Streaks and extremes", "Johnson & Johnson (JNJ), Jul 16, 2024Volume"]);
  await noA11yViolations(page, "cards");
  await items.nth(1).getByRole("link").click();
  await expect(page).toHaveURL(/\/days\/2024-07-16\?card=volume-jnj$/);
  await expect(page.getByTestId("detail-panel").getByTestId("why-show")).toBeVisible();
  await page.goBack();
  await expect(field(page)).toHaveValue("johnson");
  // A card's "See every day": one stock's alone, until something else is searched for.
  await page.goto("/search?q=JNJ&stock=JNJ");
  await expect(field(page)).toHaveValue("JNJ");
  await expect(items).toHaveCount(2);
  await field(page).fill("cper");
  await expect(page).toHaveURL(/\/search\?q=cper$/);
  await expect(items.first()).toContainText("(CPER)");
  await page.goto("/search?q=nike");
  await expect(page.getByTestId("search-none")).toHaveText("No results for “nike”.");
  await expect(page.getByTestId("search-note-card")).toHaveText("No card on the days stored: Nike, Inc. (NKE).");
});

test("a result is a link that lands: a fund's row is marked; Back returns to the results", async ({ page }) => {
  await page.goto("/search?q=xle");
  await page.getByTestId("search-group-fund").getByRole("link", { name: XLE_LABEL }).click();
  await expect(page).toHaveURL(/\/industries\?fund=XLE#fund-XLE$/);
  await expect(page.locator("#fund-XLE")).toHaveAttribute("data-target", "");
  await page.goBack();
  await expect(page).toHaveURL(/\/search\?q=xle$/);
  await expect(field(page)).toHaveValue("xle");
});

test("a day and a principle land on their pages", async ({ page }) => {
  await page.goto(`/search?q=${encodeURIComponent("dec 3")}`);
  const day = page.getByTestId("search-item");
  await expect(day).toHaveCount(1);
  await expect(day).toHaveAttribute("data-key", "2024-12-03");
  await expect(day.getByRole("link")).toHaveText("Tuesday, December 3, 2024");
  await day.getByRole("link").click();
  await expect(page).toHaveURL(/\/days\/2024-12-03$/);

  await page.goto(`/search?q=${encodeURIComponent(LEAD)}`);
  const first = page.getByTestId("search-group-principle").getByTestId("search-item").first();
  await expect(first.getByRole("link")).toHaveText(STATEMENT);
  await first.getByRole("link").click();
  await expect(page).toHaveURL(new RegExp(`/principles\\?claim=${V.id}$`));
  await expect(page.getByTestId("detail-panel")).toContainText(STATEMENT);
});

test("typing: the URL follows the field; focus and caret stay; one announcement for the settled query", async ({ page }) => {
  await page.goto("/days");
  await page.getByTestId("search-link").click();
  await expect(page).toHaveURL(/\/search$/);
  // Every change the region makes, in order.
  await page.evaluate(() => {
    const w = window as unknown as { said: string[] };
    w.said = [];
    const el = document.querySelector("[data-testid=search-live]")!;
    new MutationObserver(() => w.said.push(el.textContent ?? "")).observe(el, { childList: true, characterData: true, subtree: true });
  });
  await field(page).click();
  await field(page).pressSequentially("energy", { delay: 30 });
  await expect(page).toHaveURL(/\/search\?q=energy$/);
  await expect(live(page)).toHaveText(ENERGY);
  await expect(page.getByTestId("search-item")).toHaveCount(2);
  // The field kept its identity: still focused, the caret at the end of what was typed.
  expect(await page.evaluate(() => document.activeElement?.id)).toBe("search-q");
  expect(await field(page).evaluate((e: HTMLInputElement) => [e.selectionStart, e.value.length])).toEqual([6, 6]);
  // Typed in one go: one announcement, never one per letter.
  expect(await page.evaluate(() => (window as unknown as { said: string[] }).said)).toEqual([ENERGY]);

  await field(page).pressSequentially("x", { delay: 30 });
  await expect(live(page)).toHaveText("No results for “energyx”.");
  await expect(page.getByTestId("search-none")).toHaveText("No results for “energyx”.");
  // replace, not push: Back leaves search for the page before it.
  await page.goBack();
  await expect(page).toHaveURL(/\/days$/);
  await page.goForward();
  await expect(page).toHaveURL(/\/search\?q=energyx$/);
  await expect(field(page)).toHaveValue("energyx");
});

test("a reply for a query the reader has typed past is dropped, never announced", async ({ page }) => {
  await page.goto("/search");
  await page.evaluate(() => {
    const w = window as unknown as { said: string[] };
    w.said = [];
    const el = document.querySelector("[data-testid=search-live]")!;
    new MutationObserver(() => w.said.push(el.textContent ?? "")).observe(el, { childList: true, characterData: true, subtree: true });
  });
  // Hold the results for "en" until the reader has typed on.
  let release!: () => void;
  const held = new Promise<void>((ok) => { release = ok; });
  await page.route(/\/search\?q=en(&|$)/, async (r) => { await held; await r.continue(); });
  await field(page).click();
  await field(page).pressSequentially("en", { delay: 30 });
  await page.waitForTimeout(500); // past the 300 ms settle: "en" is asked for
  await field(page).pressSequentially("ergy", { delay: 30 });
  release();
  await expect(live(page)).toHaveText(ENERGY);
  await expect(field(page)).toHaveValue("energy");
  expect((await page.evaluate(() => (window as unknown as { said: string[] }).said)).filter((s) => s.includes("“en”"))).toEqual([]);
});

test("Back before a typed query lands, then Forward: the field and the results always agree", async ({ page }) => {
  // Two entries of /search: the search layout stays mounted across Back and Forward between them.
  await page.goto("/search?q=xle");
  await page.getByTestId("search-link").click();
  await expect(page).toHaveURL(/\/search$/);
  await expect(field(page)).toHaveValue("");

  // Typed, and Back before the 300 ms settle: nothing typed is asked for afterwards.
  await field(page).click();
  await field(page).pressSequentially("energy", { delay: 20 });
  await page.goBack();
  await expect(page).toHaveURL(/\/search\?q=xle$/);
  await expect(field(page)).toHaveValue("xle");
  await page.waitForTimeout(600);
  await expect(page).toHaveURL(/\/search\?q=xle$/);
  await expect(page.getByTestId("search-group-fund").getByTestId("search-item")).toHaveAttribute("data-key", "XLE");

  // Typed, asked for, and Back before its results land (held): the field follows Back, then Forward.
  let release!: () => void;
  const held = new Promise<void>((ok) => { release = ok; });
  await page.route(/\/search\?q=oil(&|$)/, async (r) => { await held; await r.continue(); });
  await page.goForward();
  await expect(page).toHaveURL(/\/search$/);
  await expect(field(page)).toHaveValue("");
  await field(page).click();
  await field(page).pressSequentially("oil", { delay: 20 });
  await page.waitForTimeout(500);
  await page.goBack();
  await expect(page).toHaveURL(/\/search\?q=xle$/);
  await expect(field(page)).toHaveValue("xle");
  release();
  await page.goForward();
  await expect(field(page)).toHaveValue(new URL(page.url()).searchParams.get("q") ?? "");
  // Whatever Forward reached, typing again is announced as before: nothing is left stuck.
  await field(page).fill("");
  await field(page).pressSequentially("energy", { delay: 20 });
  await expect(page).toHaveURL(/\/search\?q=energy$/);
  await expect(live(page)).toHaveText(ENERGY);
  await expect(field(page)).toHaveValue("energy");
});

test.describe("without script", () => {
  test.use({ javaScriptEnabled: false });

  test("the header link goes to /search; the form submits; a result link lands", async ({ page }) => {
    await page.goto("/principles");
    await page.getByTestId("search-link").click();
    await expect(page).toHaveURL(/\/search$/);
    await field(page).fill("xle");
    await field(page).press("Enter");
    await expect(page).toHaveURL(/\/search\?q=xle$/);
    const fund = page.getByTestId("search-group-fund").getByTestId("search-item");
    await expect(fund).toHaveCount(1);
    await fund.getByRole("link").click();
    await expect(page).toHaveURL(/\/industries\?fund=XLE#fund-XLE$/);
  });
});

test("a long query is cut to 100 characters and printed only as text", async ({ page }) => {
  const q = `<b>${"x".repeat(150)}`;
  await page.goto(`/search?q=${encodeURIComponent(q)}`);
  const cut = q.slice(0, 100);
  await expect(field(page)).toHaveValue(cut);
  await expect(page.getByTestId("search-none")).toHaveText(`No results for “${cut}”.`);
  await expect(page.locator("main b")).toHaveCount(0);
});
