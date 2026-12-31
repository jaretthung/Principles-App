import { expect, test, type Locator, type Page } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { A11Y_TAGS } from "./a11y";
import { practiceOff } from "./practice";
import { settled } from "./settled";

// Practice mode on the principles: the list keeps each principle and holds its record back; an opened principle asks
// three questions, each behind its own Show, and asks them again each time it is opened (nothing is stored).
// 3111 serves the links board (library-links-synthetic.json), where claims_up_2y_down fired and an earlier firing of
// it was scored at that same close, so "At the close" has a result to hold back.
const LINKS = "http://localhost:3111";
const LIST = "/principles";
const CLAIM = "cpi_hot_2y_up";
const ONE = `/principles?claim=${CLAIM}`;
const BUNDLE = /\/_next\/static\/.*\.js(\?|$)/;

/** Everything in an opened principle that waits, by the Show that opens it. */
const ANSWERS = {
  chain: ["chain"],
  record: ["count-sentence", "track-history", "track-since", "detail-cases", "claim-regimes", "detail-where", "version-note"],
  fails: ["fails-when"],
} as const;
type Part = keyof typeof ANSWERS;
const PARTS = Object.keys(ANSWERS) as Part[];
const HEADINGS: Record<Part, string> = { chain: "Why it should work", record: "How often it held", fails: "When it fails" };

const panelOf = (page: Page) => page.getByTestId("detail-panel");
const show = (page: Page, part: Part) => panelOf(page).getByTestId(`show-${part}`);

async function open(page: Page, parts: readonly Part[]) {
  for (const part of PARTS) {
    const shown = parts.includes(part);
    for (const id of ANSWERS[part]) {
      const at = panelOf(page).getByTestId(id);
      await expect(at, `${id} is in the page`).toHaveCount(1);
      await expect(at, `${id}, ${shown ? "shown" : "waiting"}`).toBeVisible({ visible: shown });
    }
    await expect(show(page, part), `Show under ${HEADINGS[part]}`).toBeVisible({ visible: !shown });
    await expect(panelOf(page).getByRole("heading", { level: 3, name: HEADINGS[part], exact: true })).toBeVisible();
  }
}

const stores = (page: Page) => page.evaluate(() => JSON.stringify([{ ...localStorage }, { ...sessionStorage }]));
const live = (page: Page) => expect(page.locator("html")).toHaveAttribute("data-live", "");

async function noA11yViolations(page: Page) {
  await settled(page);
  const results = await new AxeBuilder({ page }).withTags(A11Y_TAGS).analyze();
  expect(results.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`)).toEqual([]);
}

/** Nothing of the records: not a mark, not a word, not a heading over an empty column. */
async function listWaits(page: Page) {
  await expect(page.getByTestId("claim-row").first()).toBeVisible();
  for (const id of ["track-history", "track-since", "track-marks", "library-reading", "track-key"]) {
    expect(await page.getByTestId(id).count(), id).toBeGreaterThan(0);
    await expect(page.getByTestId(id).filter({ visible: true }), id).toHaveCount(0);
  }
  await expect(page.getByTestId("principle-meaning"), "what a principle is: no answer, so it stays").toBeVisible();
  await expect(page.locator(".lede"), "the line under the title").toBeHidden();
  await expect(page.getByRole("columnheader", { name: /How often it held/ })).toHaveCount(0);
  await expect(page.getByTestId("practice-list")).toBeVisible();
}

const spoken = async (at: Locator) => at.ariaSnapshot();

test("the list keeps each principle and its label, and holds every record back behind one line and the switch", async ({ page }) => {
  await page.goto(LIST);
  await live(page);
  await listWaits(page);
  await expect(page.getByTestId("practice-on").filter({ visible: true })).toHaveCount(1);
  await expect(page.getByTestId("practice-on")).toHaveText(
    "Practice mode is on: how often each principle held stays hidden until you open it and choose to show it.", { useInnerText: true });
  // Each principle is still named, with its evidence label, in a table with one column.
  const rows = page.getByTestId("claim-row");
  for (let i = 0; i < await rows.count(); i++) await expect(rows.nth(i).getByRole("link", { name: /^Principle: / })).toBeVisible();
  const table = page.locator("[data-testid=library-theme] table").first();
  await expect(table.getByRole("columnheader")).toHaveCount(1);
  await expect(table.getByRole("cell")).toHaveCount(0);
  // No figure of a record is read out either: every rate on the page is a percentage or a count of cases.
  expect(await spoken(page.getByTestId("library-theme").first())).not.toMatch(/\d+%|of \d+|base rate|n = /i);
  // The watched trackers have no record to hold back.
  await expect(page.getByTestId("library-watched")).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await noA11yViolations(page);
});

test("the switch on the list shows every record without a reload, and holds them back again", async ({ page }) => {
  await page.goto(LIST);
  await live(page);
  const toggle = page.getByTestId("practice-list").getByRole("switch", { name: "Practice mode" });
  await expect(toggle).toHaveAttribute("aria-checked", "true");
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-checked", "false");
  await expect(page.getByTestId("reading-sentence")).toBeVisible();
  await expect(page.getByTestId("track-key")).toBeVisible();
  await expect(page.locator(".lede")).toBeVisible();
  await expect(page.getByTestId("track-history").filter({ visible: true })).toHaveCount(await page.getByTestId("claim-row").count());
  await expect(page.getByTestId("practice-on")).toBeHidden();
  await toggle.click();
  await listWaits(page);
});

test("at the close, a due principle says only that it was due; its result waits", async ({ page }) => {
  await page.goto(`${LINKS}/principles`);
  await live(page);
  const line = page.getByTestId("today-fired").locator("[data-claim=claims_up_2y_down]");
  await expect(line).toContainText("Due at this close.", { useInnerText: true });
  await expect(line).not.toContainText(/went the expected way|did not/i, { useInnerText: true });
  expect(await spoken(page.getByTestId("today"))).not.toMatch(/went the expected way|did not/i);
  // What isn't a result stays: which principles fired, and why a release did not fire one.
  await expect(page.getByTestId("today-release").first()).toBeVisible();

  await page.getByTestId("practice-list").getByTestId("practice-switch").click();
  await expect(line).toContainText("Went the expected way", { useInnerText: true });
  await expect(line).not.toContainText("Due at this close.", { useInnerText: true });
});

for (const how of ["by its address", "by a click on the list"] as const) {
  test(`opened ${how}, a principle asks its three questions; each Show opens its own answer and stores nothing`, async ({ page }) => {
    if (how === "by its address") await page.goto(ONE);
    else {
      await page.goto(LIST);
      await page.locator(`[data-testid=claim-row][data-claim=${CLAIM}]`).getByRole("link", { name: /^Principle: / }).click();
      await expect(page).toHaveURL(new RegExp(`\\?claim=${CLAIM}$`));
    }
    await live(page);
    const panel = panelOf(page);
    await expect(panel.getByRole("heading", { level: 2 })).toBeVisible();
    await expect(panel.getByTestId("claim-terms")).toBeVisible();
    await open(page, []);
    // Only the three questions are headed: no heading of a part that waits gives its shape away.
    await expect(panel.getByRole("heading", { level: 3 })).toHaveText(Object.values(HEADINGS));
    expect(await spoken(panel)).not.toMatch(/\d+%|base rate|p = |n = |Did not|Earlier versions/i);
    await noA11yViolations(page);

    const before = await stores(page);
    const opened: Part[] = [];
    for (const part of ["fails", "chain", "record"] as const) {
      await panel.getByRole("button", { name: `Show ${HEADINGS[part].toLowerCase()}`, exact: true }).click();
      opened.push(part);
      await open(page, opened);
      // The button goes, so focus goes to the heading it stood under.
      await expect(panel.getByRole("heading", { level: 3, name: HEADINGS[part], exact: true })).toBeFocused();
    }
    expect(await stores(page)).toBe(before);
    await noA11yViolations(page);
  });
}

test("closed and opened again, or after a reload, a principle asks again", async ({ page }) => {
  await page.goto(ONE);
  await live(page);
  for (const part of PARTS) await show(page, part).click();
  await open(page, PARTS);
  await panelOf(page).getByTestId("detail-close").click();
  await expect(panelOf(page)).toHaveCount(0);
  await listWaits(page);
  await page.locator(`[data-testid=claim-row][data-claim=${CLAIM}]`).getByRole("link", { name: /^Principle: / }).click();
  await expect(panelOf(page)).toBeVisible();
  await open(page, []);
  await show(page, "record").click();
  await open(page, ["record"]);
  await page.reload();
  await open(page, []);
});

test("the switch in an opened principle shows it all without a reload, and leaves what was shown open", async ({ page }) => {
  await page.goto(ONE);
  await live(page);
  await show(page, "chain").click();
  const toggle = panelOf(page).getByRole("switch", { name: "Practice mode" });
  await toggle.click();
  for (const id of PARTS.flatMap((p) => ANSWERS[p])) await expect(panelOf(page).getByTestId(id), id).toBeVisible();
  for (const part of PARTS) await expect(show(page, part)).toBeHidden();
  await toggle.click();
  await open(page, ["chain"]);
});

test("with practice off, nothing waits and no Show is drawn", async ({ page }) => {
  await practiceOff(page);
  await page.goto(ONE);
  await live(page);
  for (const id of PARTS.flatMap((p) => ANSWERS[p])) await expect(panelOf(page).getByTestId(id), id).toBeVisible();
  for (const part of PARTS) await expect(show(page, part)).toBeHidden();
  await expect(panelOf(page).getByTestId("practice-on")).toBeHidden();
});

test("with only the head script, the records wait from the start, and each Show and the switch still work", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.route(BUNDLE, (r) => r.abort());
  await page.goto(LIST);
  await listWaits(page);
  await page.goto(ONE);
  await open(page, []);
  const before = await stores(page);
  await show(page, "record").click();
  await open(page, ["record"]);
  await expect(panelOf(page).getByRole("heading", { level: 3, name: HEADINGS.record, exact: true })).toBeFocused();
  await show(page, "chain").click();
  await open(page, ["record", "chain"]);
  expect(await stores(page)).toBe(before);
  await panelOf(page).getByTestId("practice-switch").click();
  await expect(panelOf(page).getByTestId("fails-when")).toBeVisible();
  expect(errors).toEqual([]);
});

test("shown before the page's code arrives, an answer stays shown once it does", async ({ page }) => {
  let go = () => {};
  const held = new Promise<void>((r) => { go = r; });
  await page.route(BUNDLE, async (r) => { await held; await r.continue(); });
  await page.goto(ONE, { waitUntil: "commit" });
  await show(page, "record").click();
  await open(page, ["record"]);
  go();
  await live(page);
  await open(page, ["record"]);
  await show(page, "fails").click();
  await open(page, ["record", "fails"]);
});

test.describe("without JavaScript", () => {
  // The panel slides in unless the reader asked for less motion; without script nothing else would settle it.
  test.use({ javaScriptEnabled: false, contextOptions: { reducedMotion: "reduce" } });
  test("nothing can be shown, so nothing waits: no line, no switch, no Show", async ({ page }) => {
    await page.goto(LIST);
    await expect(page.getByTestId("reading-sentence")).toBeVisible();
    await expect(page.getByTestId("track-history").first()).toBeVisible();
    await expect(page.getByTestId("practice-list")).toBeHidden();
    await page.goto(ONE);
    for (const id of PARTS.flatMap((p) => ANSWERS[p])) await expect(panelOf(page).getByTestId(id), id).toBeVisible();
    for (const part of PARTS) await expect(show(page, part)).toBeHidden();
    await expect(panelOf(page).getByTestId("practice-switch")).toBeHidden();
  });
});
