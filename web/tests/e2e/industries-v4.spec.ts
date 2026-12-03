import { expect, test, type Page } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { A11Y_TAGS } from "./a11y";
import v4 from "../../fixtures/industries-v4.json" with { type: "json" };
import { DRIVERS, WINDOWS } from "../../lib/industries";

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
  await expect(view.getByTestId("driver-how")).toContainText(board.typical_text);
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
