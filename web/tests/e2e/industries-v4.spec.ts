import { expect, test, type Page } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { A11Y_TAGS } from "./a11y";
import v4 from "../../fixtures/industries-v4.json" with { type: "json" };
import { stored } from "../stored";
import briefs from "../../fixtures/briefs.json" with { type: "json" };
import { DRIVERS, WINDOWS, targetText } from "../../lib/industries";

// The industries page on the build session's industries/4 board (fixtures/industries-v4.json, synthetic), served on
// 3115 by MCA_INDUSTRIES_SAMPLE=v4. industries/4 keeps every field the page shows from /3, so the grid, the Returns
// table and its How unusual view are drawn as on /3: grey on each figure's beta_within_2se. /4 adds the driver view
// (driver_moves, per_typical, typical_text) and each ratio's year (levels_1y, read_as). Every count and order below is
// read from the fixture, per window and per driver: no column is assumed to have a rate.
const V4 = "http://localhost:3115";
test.use({ baseURL: V4 });

type SensCell = { beta: number | null; too_few?: boolean; beta_within_2se?: boolean | null; per_typical?: number | null };
type Score = { n_history: number; n_as_extreme: number | null };
const board = v4.industry_board[0]!.board as unknown as {
  version: string; typical_text: string; closes_60_text: string; read_as_note: string;
  driver_moves: Record<(typeof DRIVERS)[number], {
    label: string; typical: Record<(typeof WINDOWS)[number], { n: number | null; min_n: number | null; too_few: boolean } | null>;
  }>;
  ratios: { id: string; read_as?: string; levels_1y?: unknown[] }[];
  funds: { ticker: string; sens: Record<(typeof WINDOWS)[number], Record<string, SensCell | undefined>>; score: Record<"d1", Score> }[];
};

async function expectNoA11yViolations(page: Page) {
  await expect(page).toHaveTitle(/\S/);
  await page.evaluate(() => Promise.all(document.getAnimations().map((a) => a.finished)));
  const results = await new AxeBuilder({ page }).withTags(A11Y_TAGS).analyze();
  expect(results.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`)).toEqual([]);
}

/** On a phone the grid is folded: open it, as a reader would, before reading inside it. */
async function openGrid(page: Page) {
  const fold = page.getByTestId("sens-fold");
  if ((await fold.getAttribute("open")) === null) await fold.locator(":scope > summary").click();
  await expect(fold).toHaveAttribute("open", "");
}

const isWide = (page: Page) => page.viewportSize()!.width >= 768;

async function noSideScroll(page: Page) {
  const [scroll, width] = await page.evaluate(() => [document.documentElement.scrollWidth, window.innerWidth]);
  expect(scroll).toBeLessThanOrEqual(width);
}

test("the board is industries/4", () => {
  expect(board.version).toBe("industries/4");
});

test("the fixture holds a driver and window with too few sessions: the 10-year yield over the past year", () => {
  // The e2e on y10 / 250 sessions below would otherwise test only the listed case.
  expect(tooFewOf("y10", "w250")).toBe("typical");
  expect(tooFewOf("y10", "w60")).toBeNull();
});

for (const w of WINDOWS) {
  test(`industries/4, ${w}: each driver's figures grey on the board's flag, coloured otherwise, too few said; the flag's words`, async ({ page }) => {
    await page.goto(w === "w60" ? "/industries?window=60" : "/industries");
    const sens = page.getByTestId("sensitivities");
    const table = sens.getByTestId("sens-table");
    await expect(table).toHaveAttribute("data-window", w);
    for (const [i, d] of DRIVERS.entries()) {
      const cells = board.funds.map((f) => f.sens[w]?.[d]).filter((s): s is SensCell => !!s);
      const col = (state: string) => table.locator(`tr[data-ticker] td.sens:nth-of-type(${i + 1})[data-state=${state}]`);
      await expect(col("grey"), `${w} ${d} grey`).toHaveCount(cells.filter((s) => !s.too_few && s.beta_within_2se === true).length);
      await expect(col("clear"), `${w} ${d} clear`).toHaveCount(cells.filter((s) => !s.too_few && s.beta_within_2se === false).length);
      await expect(col("few"), `${w} ${d} too few`).toHaveCount(cells.filter((s) => s.too_few).length);
    }
    await expect(table.locator("td[data-state=na], td[data-state=plain]")).toHaveCount(0);
    await expect(sens).not.toContainText("How these figures are marked is not available");
    await expect(sens.getByTestId("sens-legend")).toContainText("Grey: too weak to tell apart from noise over this window.");
    await openGrid(page);
    await sens.getByTestId("sens-how").getByText("How this is decided").click();
    await expect(sens.getByTestId("sens-how")).toContainText("A figure is grey when it lies within two standard errors of zero.");
    await noSideScroll(page);
    await expectNoA11yViolations(page);
  });
}

test("industries/4: How unusual and its sort as on /3; a different-length history listed last; per typical move only in the driver view", async ({ page }) => {
  await page.goto("/industries?view=unusual&sort=d1");
  const returns = page.getByTestId("returns");
  const table = returns.getByTestId("returns-table");
  await expect(table).toHaveAttribute("data-view", "unusual");
  await expect(table.locator("th[aria-sort=ascending]")).toHaveCount(1);
  // The funds whose 1-day count is over a history of another length than most: each is listed last in its group.
  // This assumes at most one such fund per group, as in the fixture; two in one group would both sit at the end.
  const lengths = board.funds.map((f) => f.score.d1.n_history);
  const shared = [...new Set(lengths)].sort((a, b) => lengths.filter((x) => x === b).length - lengths.filter((x) => x === a).length)[0]!;
  const other = board.funds.filter((f) => f.score.d1.n_history !== shared).map((f) => f.ticker);
  expect(other.length).toBeGreaterThan(0);
  for (const t of other) {
    const group = table.locator("tbody").filter({ has: page.locator(`tr[data-ticker=${t}]`) });
    await expect(group.locator("tr[data-ticker]").last()).toHaveAttribute("data-ticker", t);
  }
  await expect(returns.getByTestId("other-length-note")).toBeVisible();
  // Per typical move is the driver view's alone: the Returns table and the grid print none of it.
  for (const id of ["returns", "sensitivities"]) {
    const t = await page.getByTestId(id).innerText();
    expect(t, id).not.toMatch(/typical move|per typical/i);
    expect(t, id).not.toContain(board.typical_text.slice(0, 40));
  }
  expect(await page.locator("main").innerText()).not.toContain(board.closes_60_text.slice(0, 40));
  if (test.info().project.name === "ind4-desktop") {
    await expect(page.getByTestId("fund-spark").locator("svg path")).toHaveCount(board.funds.length);
  }
  await noSideScroll(page);
  await expectNoA11yViolations(page);
});

/**
 * Why a driver and window list no funds, from the fixture: its typical move has too few sessions, or every fund does.
 * Null when the funds are listed.
 */
function tooFewOf(d: (typeof DRIVERS)[number], w: (typeof WINDOWS)[number]): "typical" | "funds" | null {
  if (board.driver_moves[d].typical[w]?.too_few) return "typical";
  return board.funds.every((f) => f.sens[w]?.[d]?.too_few) ? "funds" : null;
}

/** The driver view's three groups, worked out from the fixture: a figure that stands out by its sign, largest first. */
function groupsOf(d: (typeof DRIVERS)[number], w: (typeof WINDOWS)[number]) {
  const pt = (f: (typeof board.funds)[number]) => f.sens[w]?.[d]?.per_typical as number;
  const clear = board.funds.filter((f) => { const s = f.sens[w]?.[d]; return !!s && !s.too_few && s.beta_within_2se === false; });
  const rise = clear.filter((f) => pt(f) > 0).sort((a, b) => pt(b) - pt(a)).map((f) => f.ticker);
  const fall = clear.filter((f) => pt(f) < 0).sort((a, b) => pt(a) - pt(b)).map((f) => f.ticker);
  return { rise, fall, none: board.funds.length - rise.length - fall.length };
}

for (const d of DRIVERS) {
  test(`industries/4, by driver, ${d}: its stored label, then the funds in three groups in both windows`, async ({ page }) => {
    for (const w of WINDOWS) {
      await page.goto(`/industries?driver=${d}${w === "w60" ? "&window=60" : ""}`);
      const view = page.getByTestId("by-driver");
      await expect(view).toHaveAttribute("data-driver", d);
      await expect(view).toHaveAttribute("data-window", w);
      await expect(view.getByTestId("driver-head")).toContainText(board.driver_moves[d].label);
      const few = tooFewOf(d, w);
      if (few) {
        // No funds listed, and the section says why; the pickers stay.
        const t = board.driver_moves[d].typical[w]!;
        if (few === "typical") await expect(view.getByTestId("driver-typical")).toContainText(`too few sessions (${t.n} sessions, ${t.min_n} needed)`);
        await expect(view.getByTestId("driver-too-few")).toHaveAttribute("data-cause", few);
        for (const id of ["driver-table", "driver-none", "driver-key", "driver-empty"]) await expect(view.getByTestId(id)).toHaveCount(0);
        await expect(view.getByRole("navigation", { name: "Window, by driver" })).toBeVisible();
        continue;
      }
      await expect(view.getByTestId("driver-too-few")).toHaveCount(0);
      const g = groupsOf(d, w);
      for (const k of ["rise", "fall"] as const) {
        const body = view.locator(`tbody[data-group=${k}]`);
        expect(await body.locator("tr[data-ticker]").evaluateAll((r) => r.map((x) => x.getAttribute("data-ticker"))), `${d} ${w} ${k}`).toEqual(g[k]);
        await expect(body.getByTestId("driver-empty")).toHaveCount(g[k].length === 0 ? 1 : 0);
      }
      // No link: closed until asked, its count in the summary.
      const none = view.getByTestId("driver-none");
      await expect(none.locator("summary")).toContainText(`: ${g.none} fund`);
      await expect(none.locator("tbody[data-group=none] tr[data-ticker]").first()).toBeHidden();
      await none.locator("summary").click();
      await expect(none.locator("tbody[data-group=none] tr[data-ticker]")).toHaveCount(g.none);
    }
  });
}

test("industries/4, by driver: the pickers change the driver and the window in place, keeping the rest", async ({ page }) => {
  await page.goto("/industries?view=rel");
  const view = page.getByTestId("by-driver");
  await expect(view.getByTestId("driver-how")).toContainText(stored(board.typical_text, "typical_text"));
  await expect(view.getByTestId("driver-how").getByText(board.typical_text)).toBeHidden();
  await page.locator("#driver-title").scrollIntoViewIfNeeded();
  await page.evaluate(() => window.scrollBy(0, 120));
  // A mark on the window: a full reload would lose it, a client navigation keeps it.
  await page.evaluate(() => { (window as unknown as { __kept: number }).__kept = 1; });
  const top = await page.locator("#driver-title").evaluate((h) => h.getBoundingClientRect().top);
  await view.getByRole("navigation", { name: "Driver", exact: true }).getByRole("link", { name: "Oil" }).click();
  await expect(page).toHaveURL(/\/industries\?view=rel&driver=oil#driver-title$/);
  await expect(view).toHaveAttribute("data-driver", "oil");
  await expect(view.getByRole("navigation", { name: "Driver", exact: true }).locator("[aria-current]")).toHaveText("Oil");
  expect(Math.abs((await page.locator("#driver-title").evaluate((h) => h.getBoundingClientRect().top)) - top)).toBeLessThanOrEqual(2);
  expect(await page.evaluate(() => (window as unknown as { __kept?: number }).__kept)).toBe(1);

  await view.getByRole("navigation", { name: "Window, by driver" }).getByRole("link", { name: /^Past 60/ }).click();
  await expect(page).toHaveURL(/\/industries\?view=rel&window=60&driver=oil#driver-title$/);
  await expect(view).toHaveAttribute("data-window", "w60");
  // One window for the page: the grid follows.
  await expect(page.getByTestId("sens-table")).toHaveAttribute("data-window", "w60");
  await expect(page.getByTestId("returns-table")).toHaveAttribute("data-view", "rel");
  expect(await page.evaluate(() => (window as unknown as { __kept?: number }).__kept)).toBe(1);

  // The no-link fold, opened, starts closed again on another driver or window: it is another list.
  const none = view.getByTestId("driver-none");
  await none.locator("summary").click();
  await expect(none).toHaveAttribute("open", "");
  await view.getByRole("navigation", { name: "Driver", exact: true }).getByRole("link", { name: "Credit" }).click();
  await expect(view).toHaveAttribute("data-driver", "credit");
  await expect(none).not.toHaveAttribute("open");
  await none.locator("summary").click();
  await expect(none).toHaveAttribute("open", "");
  await view.getByRole("navigation", { name: "Window, by driver" }).getByRole("link", { name: /^Past year/ }).click();
  await expect(view).toHaveAttribute("data-window", "w250");
  await expect(none).not.toHaveAttribute("open");
  expect(await page.evaluate(() => (window as unknown as { __kept?: number }).__kept)).toBe(1);
  await noSideScroll(page);
  await expectNoA11yViolations(page);
});

test("industries/4, by driver: 10-year yield over the past year reached by click from 60 sessions, as the fixture has it", async ({ page }) => {
  await page.goto("/industries?window=60");
  await page.evaluate(() => { (window as unknown as { __kept: number }).__kept = 1; });
  const view = page.getByTestId("by-driver");
  await expect(view).toHaveAttribute("data-driver", "y10");
  await expect(view.getByTestId("driver-too-few")).toHaveCount(tooFewOf("y10", "w60") ? 1 : 0);
  await view.getByRole("navigation", { name: "Window, by driver" }).getByRole("link", { name: /^Past year/ }).click();
  await expect(view).toHaveAttribute("data-window", "w250");
  const few = tooFewOf("y10", "w250");
  if (few) {
    const t = board.driver_moves.y10.typical.w250!;
    if (few === "typical") await expect(view.getByTestId("driver-typical")).toContainText(`too few sessions (${t.n} sessions, ${t.min_n} needed)`);
    await expect(view.getByTestId("driver-too-few")).toHaveAttribute("data-cause", few);
    for (const id of ["driver-table", "driver-none", "driver-key", "driver-empty"]) await expect(view.getByTestId(id)).toHaveCount(0);
    // And back: the 60-session window lists its funds again.
    await view.getByRole("navigation", { name: "Window, by driver" }).getByRole("link", { name: /^Past 60/ }).click();
    await expect(view).toHaveAttribute("data-window", "w60");
    await expect(view.getByTestId("driver-too-few")).toHaveCount(tooFewOf("y10", "w60") ? 1 : 0);
  } else {
    await expect(view.getByTestId("driver-too-few")).toHaveCount(0);
    await expect(view.getByTestId("driver-none")).toHaveCount(1);
  }
  expect(await page.evaluate(() => (window as unknown as { __kept?: number }).__kept)).toBe(1);
  await noSideScroll(page);
  await expectNoA11yViolations(page);
});

test("industries/4: the definitions stay open across a picker click: none of them changes with the driver or window", async ({ page }) => {
  await page.goto("/industries");
  await page.evaluate(() => { (window as unknown as { __kept: number }).__kept = 1; });
  const view = page.getByTestId("by-driver");
  const figured = view.getByTestId("driver-how");
  const decided = page.getByTestId("sens-how");
  const read = page.getByTestId("ratio-read").first();
  await openGrid(page);
  for (const f of [figured, decided, read]) {
    await f.locator("summary").click();
    await expect(f).toHaveAttribute("open", "");
  }
  // A driver and a window by the driver view's pickers, then a window by the grid's own toggle.
  await view.getByRole("navigation", { name: "Driver", exact: true }).getByRole("link", { name: "Credit" }).click();
  await expect(view).toHaveAttribute("data-driver", "credit");
  for (const f of [figured, decided, read]) await expect(f).toHaveAttribute("open", "");
  await view.getByRole("navigation", { name: "Window, by driver" }).getByRole("link", { name: /^Past 60/ }).click();
  await expect(view).toHaveAttribute("data-window", "w60");
  for (const f of [figured, decided, read]) await expect(f).toHaveAttribute("open", "");
  await page.getByTestId("sensitivities").getByRole("navigation", { name: "Window", exact: true }).getByRole("link", { name: /^Past year/ }).click();
  await expect(page.getByTestId("sens-table")).toHaveAttribute("data-window", "w250");
  for (const f of [figured, decided, read]) await expect(f).toHaveAttribute("open", "");
  expect(await page.evaluate(() => (window as unknown as { __kept?: number }).__kept)).toBe(1);
});

test("industries/4: ratios, returns, by driver, all four drivers, each reached from the links under the heading", async ({ page }) => {
  await page.goto("/industries");
  const ids = await page.locator("main section[data-testid]").evaluateAll((s) => s.map((x) => x.getAttribute("data-testid")));
  expect(ids).toEqual(["ratios", "returns", "by-driver", "sensitivities"]);
  const nav = page.getByRole("navigation", { name: "On this page" });
  await expect(nav.getByRole("link")).toHaveText(["Signal ratios", "Returns", "By driver", "All four drivers at once"]);
  // One or two lines on any width, and not sticky.
  const h = await nav.evaluate((n) => [n.getBoundingClientRect().height, parseFloat(getComputedStyle(n.querySelector("a")!).lineHeight) || 24]);
  expect(h[0]!).toBeLessThanOrEqual(2 * Math.max(h[1]!, 24) + 4);
  expect(await nav.evaluate((n) => getComputedStyle(n).position)).toBe("static");
  await nav.getByRole("link", { name: "By driver" }).click();
  await expect(page).toHaveURL(/#driver-title$/);
  // The heading is in view and not under anything fixed at the top.
  const top = await page.locator("#driver-title").evaluate((h2) => h2.getBoundingClientRect().top);
  expect(top).toBeGreaterThanOrEqual(0);
  expect(top).toBeLessThan(120);
  await expect(page.getByRole("heading", { level: 2, name: "All four drivers at once" })).toBeVisible();
  const withYear = board.ratios.filter((r) => Array.isArray(r.levels_1y));
  await expect(page.getByTestId("ratio-year")).toHaveCount(withYear.length);
  const read = page.getByTestId("ratio-read");
  await expect(read).toHaveCount(board.ratios.filter((r) => r.read_as).length);
  await read.first().locator("summary").click();
  await expect(read.first()).toContainText(board.read_as_note);
  await noSideScroll(page);
  await expectNoA11yViolations(page);
});

// The grid's fold: closed on a phone, open on a wider screen, decided before the first paint. Each frame before paint
// records the fold's state and its heading's place in the page, from the first frame the fold exists. The place is
// measured in the page, not on screen: while it is still loading, the browser paints a long page from its top and
// only then scrolls to the address's section, on any page; what the fold must not do is move the heading in the page.
// `shown` is whether the table is drawn at all (null until it is parsed): the fault a reader would see. Measured with
// checkVisibility, not by size: a closed <details> hides its content with content-visibility, which keeps a size.
type Frame = { open: boolean; top: number; shown: boolean | null };
async function recordFrames(page: Page) {
  await page.addInitScript(() => {
    const w = window as unknown as { __frames: Frame[] };
    w.__frames = [];
    const tick = () => {
      const fold = document.getElementById("sens-fold") as HTMLDetailsElement | null;
      const h = document.getElementById("sens-title");
      const table = document.querySelector<HTMLElement>("[data-testid=sens-table]");
      if (fold && h) w.__frames.push({ open: fold.open, top: h.getBoundingClientRect().top + window.scrollY, shown: table ? table.checkVisibility() : null });
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
}
const framesOf = (page: Page) => page.evaluate(() => (window as unknown as { __frames: Frame[] }).__frames);
/** Hydrated: the server-only script inside the fold is gone. */
const hydrated = (page: Page) => expect(page.locator("#sens-fold > script")).toHaveCount(0);

test("industries/4, the grid's fold: landing on its heading, it is drawn in its final state from the first paint", async ({ page }) => {
  await recordFrames(page);
  await page.goto("/days");
  await page.goto("/industries#sens-title");
  await hydrated(page);
  const fold = page.getByTestId("sens-fold");
  // Landing on the section opens it at any width: the reader asked for it.
  await expect(fold).toHaveAttribute("open", "");
  const frames = await framesOf(page);
  expect(frames.length).toBeGreaterThan(0);
  // The fault a reader sees first, then the attribute behind it.
  expect(frames.some((f) => f.shown !== null)).toBe(true);
  expect(frames.filter((f) => f.shown === false), "a frame painted without the table").toEqual([]);
  expect(frames.filter((f) => !f.open), "a frame painted closed").toEqual([]);
  const inPage = await page.locator("#sens-title").evaluate((h) => h.getBoundingClientRect().top + window.scrollY);
  expect(Math.max(...frames.map((f) => Math.abs(f.top - inPage))), "the heading moved after first paint").toBeLessThanOrEqual(2);
  // And the reader is left on it.
  const top = await page.locator("#sens-title").evaluate((h) => h.getBoundingClientRect().top);
  expect(top).toBeGreaterThanOrEqual(0);
  expect(top).toBeLessThan(120);
});

test("industries/4, the grid's fold: open on a wide screen and closed on a phone, from the first paint, by a full load and by a click from another page", async ({ page }) => {
  await recordFrames(page);
  const fold = page.getByTestId("sens-fold");
  const wide = isWide(page);
  await page.goto("/industries");
  await hydrated(page);
  const full = await framesOf(page);
  expect(full.length).toBeGreaterThan(0);
  expect(full.some((f) => f.shown !== null)).toBe(true);
  expect(full.filter((f) => f.shown !== null && f.shown !== wide), "a frame with the table in the other state").toEqual([]);
  expect(full.filter((f) => f.open !== wide), "a frame painted in the other state").toEqual([]);
  await expect(fold.locator(":scope > summary")).toHaveText("Show the table for every fund");
  // The summary is shown only where the fold is closed or on a phone; no count on it.
  await expect(fold.locator(":scope > summary")).toBeVisible({ visible: !wide });
  await expect(page.getByTestId("sens-table")).toBeVisible({ visible: wide });
  // Heading, its label and the window toggle are outside the fold.
  const sens = page.getByTestId("sensitivities");
  for (const outside of [sens.locator("#sens-title"), sens.getByTestId("sens-label"), sens.getByRole("navigation", { name: "Window", exact: true })]) {
    await expect(outside).toBeVisible();
    expect(await outside.evaluate((e) => !!e.closest("#sens-fold"))).toBe(false);
  }
  // A client navigation from another page decides the same way, before that paint.
  await page.goto("/days");
  await page.evaluate(() => { (window as unknown as { __kept: number; __frames: Frame[] }).__kept = 1; (window as unknown as { __frames: Frame[] }).__frames = []; });
  await page.getByRole("link", { name: "Industries", exact: true }).first().click();
  await expect(page).toHaveURL(/\/industries$/);
  await expect(fold).toHaveAttribute("data-decided", "");
  expect(await page.evaluate(() => (window as unknown as { __kept?: number }).__kept)).toBe(1);
  const client = await framesOf(page);
  expect(client.length).toBeGreaterThan(0);
  expect(client.filter((f) => f.shown !== null && f.shown !== wide), "a frame with the table in the other state").toEqual([]);
  expect(client.filter((f) => f.open !== wide), "a frame painted in the other state").toEqual([]);
  await noSideScroll(page);
  await expectNoA11yViolations(page);
});

test("industries/4, the grid's fold: the reader's choice is kept across a By driver click, the grid's own window and the returns view", async ({ page }) => {
  await page.goto("/industries");
  await hydrated(page);
  await page.evaluate(() => { (window as unknown as { __kept: number }).__kept = 1; });
  const fold = page.getByTestId("sens-fold");
  const view = page.getByTestId("by-driver");
  const gridWindow = page.getByTestId("sensitivities").getByRole("navigation", { name: "Window", exact: true });
  if (!isWide(page)) {
    // On a phone: opened by the reader, it stays open.
    await fold.locator(":scope > summary").click();
    await expect(fold).toHaveAttribute("open", "");
    await view.getByRole("navigation", { name: "Driver", exact: true }).getByRole("link", { name: "Credit" }).click();
    await expect(view).toHaveAttribute("data-driver", "credit");
    await expect(fold).toHaveAttribute("open", "");
    await gridWindow.getByRole("link", { name: /^Past 60/ }).click();
    await expect(page.getByTestId("sens-table")).toHaveAttribute("data-window", "w60");
    await expect(fold).toHaveAttribute("open", "");
    // Closed again by the reader, it stays closed.
    await fold.locator(":scope > summary").click();
    await expect(fold).not.toHaveAttribute("open");
    await gridWindow.getByRole("link", { name: /^Past year/ }).click();
    await expect(page.getByTestId("sens-table")).toHaveAttribute("data-window", "w250");
    await expect(fold).not.toHaveAttribute("open");
    await view.getByRole("navigation", { name: "Driver", exact: true }).getByRole("link", { name: "Oil" }).click();
    await expect(view).toHaveAttribute("data-driver", "oil");
    await expect(fold).not.toHaveAttribute("open");
  } else {
    // On a wide screen: narrowed, it stays open; closed by the reader there and widened again, it stays closed.
    await page.setViewportSize({ width: 320, height: 720 });
    await expect(fold).toHaveAttribute("open", "");
    await fold.locator(":scope > summary").click();
    await expect(fold).not.toHaveAttribute("open");
    await page.setViewportSize({ width: 1280, height: 900 });
    await expect(fold).not.toHaveAttribute("open");
    await expect(fold.locator(":scope > summary")).toBeVisible();
    await view.getByRole("navigation", { name: "Driver", exact: true }).getByRole("link", { name: "Credit" }).click();
    await expect(view).toHaveAttribute("data-driver", "credit");
    await expect(fold).not.toHaveAttribute("open");
    await gridWindow.getByRole("link", { name: /^Past 60/ }).click();
    await expect(page.getByTestId("sens-table")).toHaveAttribute("data-window", "w60");
    await expect(fold).not.toHaveAttribute("open");
    // Reopened, it stays open across the same clicks.
    await fold.locator(":scope > summary").click();
    await expect(fold).toHaveAttribute("open", "");
    await gridWindow.getByRole("link", { name: /^Past year/ }).click();
    await expect(page.getByTestId("sens-table")).toHaveAttribute("data-window", "w250");
    await expect(fold).toHaveAttribute("open", "");
  }
  // And across the returns table's view toggle.
  const before = await fold.getAttribute("open");
  await page.getByTestId("returns").getByRole("navigation", { name: "Returns shown" }).getByRole("link", { name: "Against the S&P 500" }).click();
  await expect(page.getByTestId("returns-table")).toHaveAttribute("data-view", "rel");
  expect(await fold.getAttribute("open")).toBe(before);
  expect(await page.evaluate(() => (window as unknown as { __kept?: number }).__kept)).toBe(1);
});

test("industries/4, the grid's fold: the link under the page heading opens it, on a phone too, and lands on its heading", async ({ page }) => {
  await page.goto("/industries");
  await hydrated(page);
  const fold = page.getByTestId("sens-fold");
  if (isWide(page)) {
    // Closed by the reader first, so the link has something to open.
    await page.setViewportSize({ width: 320, height: 720 });
    await fold.locator(":scope > summary").click();
    await page.setViewportSize({ width: 1280, height: 900 });
  }
  await expect(fold).not.toHaveAttribute("open");
  const link = page.getByRole("navigation", { name: "On this page" }).getByRole("link", { name: "All four drivers at once" });
  await link.click();
  await expect(page).toHaveURL(/#sens-title$/);
  await expect(fold).toHaveAttribute("open", "");
  await expect(page.getByTestId("sens-table")).toBeVisible();
  const top = await page.locator("#sens-title").evaluate((h) => h.getBoundingClientRect().top);
  expect(top).toBeGreaterThanOrEqual(0);
  expect(top).toBeLessThan(120);
  // Closed again and the same link clicked again (the address already ends in it): opened again. Open on a wide
  // screen the summary is not shown, so that is done narrow.
  if (isWide(page)) await page.setViewportSize({ width: 320, height: 720 });
  await fold.locator(":scope > summary").click();
  await expect(fold).not.toHaveAttribute("open");
  await link.click();
  await expect(fold).toHaveAttribute("open", "");
});

test.describe("without script", () => {
  test.use({ javaScriptEnabled: false });
  test("industries/4, the grid's fold: closed at any width, its summary opens it", async ({ page }) => {
    await page.goto("/industries");
    const fold = page.getByTestId("sens-fold");
    await expect(fold).not.toHaveAttribute("open");
    await expect(fold.locator(":scope > summary")).toBeVisible();
    await fold.locator(":scope > summary").click();
    await expect(fold).toHaveAttribute("open", "");
    await expect(page.getByTestId("sens-table")).toBeVisible();
  });
});

test("industries/4, How unusual: each count's mark at its stored percentile, in the cell's padding, with no row taller for it", async ({ page }) => {
  await page.goto("/industries");
  const returns = page.getByTestId("returns");
  const table = page.getByTestId("returns-table");
  const shown = returns.getByRole("navigation", { name: "Returns shown" });
  await expect(table.getByTestId("rarity")).toHaveCount(0);
  // Reached by click, a client navigation.
  await shown.getByRole("link", { name: "How unusual" }).click();
  await expect(table).toHaveAttribute("data-view", "unusual");
  const expected = board.funds.flatMap((f) => (["d1", "d5", "d20"] as const).map((k) => ({ t: f.ticker, k, p: (f.score as Record<string, { percentile?: number | null } | undefined>)[k]?.percentile })))
    .filter((x) => typeof x.p === "number" && x.p >= 0 && x.p <= 1);
  await expect(table.getByTestId("rarity")).toHaveCount(expected.length);
  const first = expected[0]!;
  const col = ["d1", "d5", "d20"].indexOf(first.k);
  await expect(table.locator(`tr[data-ticker="${first.t}"] [data-testid=unusual-cell]`).nth(col).getByTestId("rarity")).toHaveAttribute("data-at", String(first.p));
  await expect(returns.getByTestId("score-text")).toHaveText((board as unknown as { score_text: string }).score_text);
  // Each mark below its return and inside its cell.
  const fits = await table.locator("[data-testid=unusual-cell]").evaluateAll((cells) => cells.every((td) => {
    const mark = td.querySelector(".rarity__at");
    if (!mark) return true;
    const m = mark.getBoundingClientRect(), c = td.getBoundingClientRect(), r = td.querySelector(".unusual__ret")!.getBoundingClientRect();
    return m.top >= r.bottom - 0.5 && m.bottom <= c.bottom + 0.5 && m.left >= c.left - 1 && m.right <= c.right + 1;
  }));
  expect(fits).toBe(true);
  // No row is taller for the marks.
  const heights = () => table.locator("tr[data-ticker]").evaluateAll((rows) => rows.map((r) => r.getBoundingClientRect().height));
  const withMarks = await heights();
  await page.addStyleTag({ content: ".rarity { display: none !important; }" });
  expect(await heights()).toEqual(withMarks);
  await page.addStyleTag({ content: ".rarity { display: block !important; }" });
  // A sibling view by click keeps the view and its marks; Own return has none.
  await page.getByTestId("by-driver").getByRole("navigation", { name: "Driver", exact: true }).getByRole("link", { name: "Credit" }).click();
  await expect(page.getByTestId("by-driver")).toHaveAttribute("data-driver", "credit");
  await expect(table.getByTestId("rarity")).toHaveCount(expected.length);
  await shown.getByRole("link", { name: "Own return" }).click();
  await expect(table).toHaveAttribute("data-view", "abs");
  await expect(table.getByTestId("rarity")).toHaveCount(0);
  await expect(returns.getByTestId("rarity-key")).toHaveCount(0);
  await noSideScroll(page);
  await expectNoA11yViolations(page);
});

// Markets today on the day page links each row the board names as a driver's (driver_moves.<d>.strip_id) to that
// driver's view here, carrying the day. Every id is read from the fixtures: the board's strip_ids, and the day's rows.
const BOARD_DATE = stored(v4.industry_board[0]!.date, "industry_board[0].date");
const stripIds = new Map(DRIVERS.map((d) => [d, stored(
  (v4.industry_board[0]!.board.driver_moves as Record<string, { strip_id?: string | null }>)[d]?.strip_id, `driver_moves.${d}.strip_id`)]));
const dayRows = (date: string) => (briefs.briefs.find((b) => b.date === date)!.data_pack as unknown as {
  display: { glance: { rows: { id: string }[] } };
}).display.glance.rows.map((r) => r.id);
const OLDER = "2024-10-11";
const stripLink = (page: Page, id: string) => page.locator(`[data-testid=strip-row][data-id="${id}"]`).getByTestId("strip-link");

test.describe("Markets today rows to their driver", () => {
  test("the fixtures: each driver's strip_id is a row on both days, and the board is the latest day's", () => {
    for (const date of [BOARD_DATE, OLDER]) for (const id of stripIds.values()) expect(dayRows(date)).toContain(id);
    expect(briefs.briefs[0]!.date).toBe(BOARD_DATE);
    expect(OLDER).not.toBe(BOARD_DATE);
  });

  test("tapped on the day page (390 and 320): Industries, that driver, its heading in view, and the board's date", async ({ page }) => {
    await page.setViewportSize({ width: isWide(page) ? 390 : 320, height: 800 });
    await page.goto(`/days/${BOARD_DATE}`);
    // Only the four driver rows are links, by id; the rest are not.
    const linked = page.locator("[data-testid=strip-row][data-linked]");
    await expect(linked).toHaveCount(stripIds.size);
    expect((await linked.evaluateAll((rs) => rs.map((r) => r.getAttribute("data-id")))).sort()).toEqual([...stripIds.values()].sort());
    await expect(page.locator("[data-testid=strip-row][data-id=SPY] a")).toHaveCount(0);
    await noSideScroll(page);
    await expectNoA11yViolations(page);

    for (const d of DRIVERS) {
      await page.goto(`/days/${BOARD_DATE}`);
      const link = stripLink(page, stripIds.get(d)!);
      await expect(link).toHaveAttribute("href", `/industries?driver=${d}&from=${BOARD_DATE}#driver-title`);
      // The whole row is the target: a tap at its right edge (the track) lands too.
      const row = page.locator(`[data-testid=strip-row][data-id="${stripIds.get(d)}"]`);
      // Every point across the row, the track's drawing included, is the link's.
      await row.evaluate((r) => r.scrollIntoView({ block: "center" }));
      expect(await row.evaluate((r) => {
        const b = r.getBoundingClientRect();
        return [0.03, 0.5, 0.97].map((f) => document.elementFromPoint(b.left + b.width * f, b.top + b.height / 2)?.closest("a")?.dataset.testid ?? null);
      })).toEqual(["strip-link", "strip-link", "strip-link"]);
      const box = (await row.boundingBox())!;
      // Scrolled into view first; the point is checked to land on the row (its link's cover), not on what is over it.
      await row.click({ position: { x: box.width - 6, y: box.height / 2 } });
      await expect(page).toHaveURL(new RegExp(`/industries\\?driver=${d}&from=${BOARD_DATE}#driver-title$`));
      await expect(page.getByTestId("by-driver")).toHaveAttribute("data-driver", d);
      await expect(page.locator("#driver-title")).toBeInViewport();
      // On the board's own day, its date alone.
      await expect(page.getByTestId("driver-target")).toHaveText(`${targetText(BOARD_DATE, BOARD_DATE)}.`);
      await expect(page.getByTestId("driver-target")).not.toContainText("not the day you came from");
    }
  });

  test("from an older day: the driver, and plainly not that day's board", async ({ page }) => {
    await page.setViewportSize({ width: isWide(page) ? 390 : 320, height: 800 });
    await page.goto(`/days/${OLDER}`);
    await stripLink(page, stripIds.get("oil")!).click();
    await expect(page).toHaveURL(new RegExp(`/industries\\?driver=oil&from=${OLDER}#driver-title$`));
    await expect(page.getByTestId("by-driver")).toHaveAttribute("data-driver", "oil");
    await expect(page.locator("#driver-title")).toBeInViewport();
    await expect(page.getByTestId("driver-target")).toHaveText(`${targetText(BOARD_DATE, OLDER)}.`);
    await expect(page.getByTestId("driver-target")).toContainText("the latest board, not the day you came from");
    await expectNoA11yViolations(page);
  });

  test("loaded directly: the line only when the link carried a day", async ({ page }) => {
    await page.goto(`/industries?driver=credit&from=${OLDER}#driver-title`);
    await expect(page.getByTestId("by-driver")).toHaveAttribute("data-driver", "credit");
    await expect(page.getByTestId("driver-target")).toHaveText(`${targetText(BOARD_DATE, OLDER)}.`);
    await page.goto("/industries?driver=credit#driver-title");
    await expect(page.getByTestId("driver-target")).toHaveCount(0);
    // A day that is not a date, or a fund's link: no line under By driver.
    await page.goto("/industries?driver=credit&from=yesterday");
    await expect(page.getByTestId("driver-target")).toHaveCount(0);
  });

  test("by keyboard: the row's link is reached by Tab, ringed round the row, and named by its visible label, then the row's sentence", async ({ page }) => {
    await page.goto(`/days/${BOARD_DATE}`);
    const link = stripLink(page, stripIds.get("y10")!);
    await link.focus();
    await expect(link).toBeFocused();
    await expect(link).toHaveAccessibleName(/^10-year yield\. 10-year Treasury yield: .* Industries, by this driver\.$/);
    const ring = await page.locator(`[data-testid=strip-row][data-id="${stripIds.get("y10")}"]`).evaluate((r) => getComputedStyle(r).outlineStyle);
    expect(ring).toBe("solid");
    await page.keyboard.press("Enter");
    await expect(page.getByTestId("by-driver")).toHaveAttribute("data-driver", "y10");
  });

  test("an industries/3 board (no drivers): the rows are not links", async ({ page }) => {
    await page.goto(`http://localhost:3100/days/${BOARD_DATE}`);
    await expect(page.getByTestId("strip-row").first()).toBeVisible();
    await expect(page.getByTestId("strip-link")).toHaveCount(0);
    await expect(page.locator("[data-testid=strip-row][data-linked]")).toHaveCount(0);
  });

  test.describe("without script", () => {
    test.use({ javaScriptEnabled: false });
    test("the row's link is a plain link: Industries, that driver", async ({ page }) => {
      await page.goto(`/days/${BOARD_DATE}`);
      await stripLink(page, stripIds.get("dollar")!).click();
      await expect(page.getByTestId("by-driver")).toHaveAttribute("data-driver", "dollar");
      await expect(page.getByTestId("driver-target")).toHaveText(`${targetText(BOARD_DATE, BOARD_DATE)}.`);
    });
  });
});
