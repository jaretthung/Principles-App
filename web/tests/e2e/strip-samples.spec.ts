import { expect, test, type Page } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { A11Y_TAGS } from "./a11y";
import packs from "../../fixtures/briefs.json" with { type: "json" };
import stale from "../../fixtures/briefs-glance-stale-missing.json" with { type: "json" };
import noDisplay from "../../fixtures/briefs-no-display.json" with { type: "json" };

// The latest fixture day in two other states, each from its own server (MCA_PACK_SAMPLE, playwright.config.ts):
//   3107  Markets today with an earlier day's values (stale) and a market with no value (missing);
//   3108  an older pack, with no `display`, as every day stored before 2026-12-02 looks;
//   3121  a VIX change over two sessions: no VIX close is stored for the session before.
// Each sample carries its own pack_hash, so the day's written brief, rendered from the other pack, is withheld.

const HEALTHY = "http://localhost:3100";
const STALE = "http://localhost:3107";
const NO_DISPLAY = "http://localhost:3108";
const VIX_SPANS = "http://localhost:3121";
const DAY = "2024-12-03";

type GlanceRow = { id: string; stale?: boolean | null; missing?: string | null; observed?: string | null };
const rowsOf = (file: { briefs: { date: string; data_pack: unknown }[] }) =>
  (file.briefs.find((b) => b.date === DAY)!.data_pack as { display: { glance: { rows: GlanceRow[] } } }).display.glance.rows;

/** Each strip row's sentence (what a screen reader hears), by id. */
const sentences = async (page: Page) =>
  Object.fromEntries(await page.getByTestId("strip-row").evaluateAll((els) =>
    els.map((e) => [(e as HTMLElement).dataset.id!, e.querySelector(".visually-hidden")!.textContent!])));

/** The day's top block, measured: its children in order, the notice and the key numbers, and anything drawn beside
 * the notice (an element in the top block that starts right of the notice while overlapping it vertically). */
const measureTop = (page: Page) => page.evaluate(() => {
  const top = document.querySelector("[data-testid=day-top]")!;
  const box = (s: string) => document.querySelector(s)?.getBoundingClientRect() ?? null;
  const notice = box("[data-testid=brief-withheld]")!;
  const beside = [...top.querySelectorAll("*")].filter((e) => {
    const r = e.getBoundingClientRect();
    return r.height > 0 && r.left >= notice.right - 1 && r.top < notice.bottom - 1 && r.bottom > notice.top + 1;
  });
  const keys = box("[data-testid=key-numbers]");
  const items = [...document.querySelectorAll("[data-testid=key-numbers] dl > div")].map((d) => Math.round(d.getBoundingClientRect().top));
  return {
    children: [...top.children].map((c) => c.getAttribute("data-testid") ?? c.className),
    notice: { top: notice.top, bottom: notice.bottom, left: notice.left, width: notice.width },
    keys: keys && { top: keys.top, left: keys.left, width: keys.width },
    topWidth: top.getBoundingClientRect().width,
    beside: beside.map((e) => e.getAttribute("data-testid") ?? e.tagName.toLowerCase()),
    keyLines: new Set(items).size,
    keyItems: items.length,
  };
});

test("the samples are the latest fixture day, and differ from it only where they say", () => {
  expect(packs.briefs[0]!.date).toBe(DAY);
  // Stale and missing: exactly three rows differ, as the fixture's note says.
  const healthy = rowsOf(packs), sample = rowsOf(stale);
  expect(sample.map((r) => r.id)).toEqual(healthy.map((r) => r.id));
  const differ = sample.filter((r, i) => JSON.stringify(r) !== JSON.stringify(healthy[i])).map((r) => r.id);
  expect(differ).toEqual(["RSP", "DGS10", "2s10s"]);
  // No display: the pack has none, and its hash is its own.
  const bare = noDisplay.briefs.find((b) => b.date === DAY)!;
  expect((bare.data_pack as { display?: unknown }).display).toBeUndefined();
  expect(bare.pack_hash).not.toBe(packs.briefs[0]!.pack_hash);
});

test.describe("an earlier day's value and a missing one", () => {
  test("stale rows say the date their value is for, are quieter, and claim no rarity; a stale row with no score has no mark", async ({ page }) => {
    await page.goto(`${STALE}/days/${DAY}`);
    await expect(page.locator("[data-day]")).toHaveAttribute("data-day", DAY);
    const strip = page.getByTestId("market-strip");
    await expect(strip.getByTestId("strip-row")).toHaveCount(12);

    // DGS10: the prior day's value, and no score for the day, so no mark.
    const dgs10 = strip.locator("[data-id=DGS10]");
    await expect(dgs10).toHaveAttribute("data-stale", "");
    await expect(dgs10.getByTestId("strip-from")).toHaveText("from Dec 2");
    await expect(dgs10.getByTestId("strip-mark")).toHaveCount(0);
    await expect(dgs10.getByTestId("strip-rarity")).toHaveCount(0);
    await expect(dgs10.locator(".visually-hidden")).toHaveText(/as of Dec 2, 2024\. No score for the day\.$/);

    // 2s10s: stale too, with a score: a hollow dot, never coloured, and no badge.
    const curve = strip.locator("[data-id='2s10s']");
    await expect(curve).toHaveAttribute("data-stale", "");
    await expect(curve).toHaveAttribute("data-tone", "neutral");
    await expect(curve.getByTestId("strip-from")).toHaveText(/from Dec 2$/);
    await expect(curve.getByTestId("strip-mark")).toHaveCount(1);
    await expect(curve.getByTestId("strip-rarity")).toHaveCount(0);
    // Hollow: filled with the page's surface colour and drawn by its outline.
    const [fill, surface, ring] = await curve.locator(".mstrip__dot").evaluate((e) => {
      const probe = document.createElement("div");
      probe.style.color = "var(--surface)";
      e.closest("section")!.append(probe);
      const surface = getComputedStyle(probe).color;
      probe.remove();
      return [getComputedStyle(e).fill, surface, getComputedStyle(e).strokeWidth];
    });
    expect(fill).toBe(surface);
    expect(ring).toBe("2px");
    await expect(curve.locator(".visually-hidden")).toContainText("as of Dec 2, 2024");
  });

  test("a missing row prints the analyst's reason in place of its figures, with no track", async ({ page }) => {
    await page.goto(`${STALE}/days/${DAY}`);
    const rsp = page.getByTestId("market-strip").locator("[data-id=RSP]");
    await expect(rsp).toHaveAttribute("data-missing", "");
    await expect(rsp.getByTestId("strip-missing")).toHaveText("No return for 2024-12-03");
    await expect(rsp.locator(".mstrip__track, [data-testid=strip-change], [data-testid=strip-level], [data-testid=strip-rarity]")).toHaveCount(0);
    await expect(rsp.locator(".visually-hidden")).toHaveText("S&P 500 equal weight (RSP): no return for 2024-12-03.");
  });

  test("the other nine rows read exactly as on the healthy day", async ({ page, browser }) => {
    await page.goto(`${STALE}/days/${DAY}`);
    const other = await browser.newPage();
    await other.goto(`${HEALTHY}/days/${DAY}`);
    const [sample, healthy] = [await sentences(page), await sentences(other)];
    await other.close();
    for (const id of ["RSP", "DGS10", "2s10s"]) {
      expect(sample[id]).not.toBe(healthy[id]);
      delete sample[id];
      delete healthy[id];
    }
    expect(Object.keys(sample)).toHaveLength(9);
    expect(sample).toEqual(healthy);
  });

  // The same condition with Markets today: this sample's brief is withheld too (its own pack hash). The two cases agree:
  // the notice alone in the top block, at the same width, under the strip; no key numbers (the strip has them), no
  // column beside it.
  test("with Markets today and a withheld brief: the notice alone under the strip, as wide as on a day with no display", async ({ page, browser }) => {
    await page.goto(`${STALE}/days/${DAY}`);
    await expect(page.getByTestId("market-strip")).toBeVisible();
    await expect(page.getByTestId("brief-withheld")).toBeVisible();
    await expect(page.getByTestId("brief")).toHaveCount(0);
    await expect(page.getByTestId("key-numbers")).toHaveCount(0);
    await expect(page.locator(".day-top--beside")).toHaveCount(0);
    const m = await measureTop(page);
    expect(m.children).toEqual(["brief-withheld"]);
    expect(m.beside).toEqual([]);
    const strip = (await page.getByTestId("market-strip").boundingBox())!;
    expect(m.notice.top).toBeGreaterThanOrEqual(strip.y + strip.height - 1);

    const other = await browser.newPage({ viewport: page.viewportSize()! });
    await other.goto(`${NO_DISPLAY}/days/${DAY}`);
    const bare = await measureTop(other);
    await other.close();
    expect(Math.abs(bare.notice.width - m.notice.width)).toBeLessThan(1);
  });

  test("no accessibility violations in the strip with stale and missing rows", async ({ page }) => {
    await page.goto(`${STALE}/days/${DAY}`);
    const results = await new AxeBuilder({ page }).include("[data-testid=market-strip]").withTags(A11Y_TAGS).analyze();
    expect(results.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`)).toEqual([]);
  });
});

test.describe("an older pack, with no display", () => {
  // Behaviour changed by the planner's decision (strip samples): a withheld brief is treated like no story. The notice
  // is a line, full width above the key numbers, which stay the compact row; nothing sits in a column beside it.
  test("no Markets today, and a withheld brief: the notice above the compact key numbers, and no empty column", async ({ page }, info) => {
    await page.goto(`${NO_DISPLAY}/days/${DAY}`);
    await expect(page.locator("[data-day]")).toHaveAttribute("data-day", DAY);
    await expect(page.getByTestId("market-strip")).toHaveCount(0);
    // The brief was rendered from the pack with display, so the hash rule holds it back.
    await expect(page.getByTestId("brief-withheld")).toBeVisible();
    await expect(page.getByTestId("brief")).toHaveCount(0);
    await expect(page.getByTestId("key-numbers")).toBeVisible();
    // No empty column: no side-by-side layout, and nothing drawn beside the notice.
    await expect(page.locator(".day-top--beside")).toHaveCount(0);
    const m = await measureTop(page);
    expect(m.children).toEqual(["brief-withheld", "key-numbers"]);
    expect(m.beside).toEqual([]);
    // The numbers start under the notice, at its left edge, after the usual spacing and no more.
    expect(m.keys!.top).toBeGreaterThanOrEqual(m.notice.bottom - 1);
    expect(m.keys!.top - m.notice.bottom).toBeLessThanOrEqual(32);
    expect(Math.abs(m.keys!.left - m.notice.left)).toBeLessThan(1);
    // The compact row: the whole width of the top block, all five numbers on one line on a wide screen.
    expect(Math.abs(m.keys!.width - m.topWidth)).toBeLessThan(1);
    expect(m.keyItems).toBe(5);
    if (info.project.name === "samples-desktop") expect(m.keyLines).toBe(1);

    const order = await page.evaluate(() => ["[data-testid=day-top]", "[data-testid=cards]"].map((s) =>
      [...document.querySelectorAll("*")].indexOf(document.querySelector(s)!)));
    expect(order[0]).toBeLessThan(order[1]!);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  });

  test("the front door shows the same latest day the same way", async ({ page }) => {
    await page.goto(`${NO_DISPLAY}/`);
    await expect(page.locator("[data-day]")).toHaveAttribute("data-day", DAY);
    await expect(page.getByTestId("market-strip")).toHaveCount(0);
    await expect(page.getByTestId("key-numbers")).toBeVisible();
    await expect(page.locator(".day-top--beside")).toHaveCount(0);
  });

  test("no accessibility violations on the day's top", async ({ page }) => {
    await page.goto(`${NO_DISPLAY}/days/${DAY}`);
    const results = await new AxeBuilder({ page }).include("[data-testid=day-top]").withTags(A11Y_TAGS).analyze();
    expect(results.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`)).toEqual([]);
  });
});

test.describe("a VIX change over two sessions", () => {
  const SAID = "This change covers 2 sessions: no VIX close is stored for Dec 2.";
  const SIZE = "The change’s size is measured against a history of mostly one-session changes; this change covers 2 sessions.";

  test("its row says so under its figures, inside the row, and the row beside it keeps its figures on its first line", async ({ page }) => {
    await page.goto(`${VIX_SPANS}/days/${DAY}`);
    await expect(page.locator("[data-day]")).toHaveAttribute("data-day", DAY);
    const strip = page.getByTestId("market-strip");
    // Two lines, so the count of sessions is never read twice in one.
    await expect(strip.getByTestId("strip-spans")).toHaveCount(1);
    await expect(strip.getByTestId("strip-spans").locator("> span")).toHaveText([SAID, SIZE]);
    const vix = strip.locator("[data-id=VIX]");
    await expect(vix.getByTestId("strip-spans")).toBeVisible();
    await expect(vix.locator(".visually-hidden")).toContainText(SAID);
    await expect(vix.locator(".visually-hidden")).toContainText(SIZE);
    const at = await vix.evaluate((row) => {
      const box = (e: Element) => { const r = e.getBoundingClientRect(); return { top: r.top, bottom: r.bottom, left: r.left, right: r.right }; };
      const part = (s: string) => box(row.querySelector(s)!);
      // The row drawn beside this one, where the rows sit in two blocks.
      const beside = [...row.parentElement!.children].find((r) => r !== row && Math.abs(box(r).top - box(row).top) < 1);
      return {
        row: box(row), note: part(".mstrip__spans"), change: part(".mstrip__change"),
        beside: beside ? box(beside.querySelector(".mstrip__change")!).top : null,
      };
    });
    expect(at.note.top).toBeGreaterThanOrEqual(at.change.bottom - 1);
    expect(at.note.bottom).toBeLessThanOrEqual(at.row.bottom + 0.5);
    expect(at.note.left).toBeGreaterThanOrEqual(at.row.left - 0.5);
    expect(at.note.right).toBeLessThanOrEqual(at.row.right + 0.5);
    if (page.viewportSize()!.width >= 1152) {
      expect(at.beside).not.toBeNull();
      expect(Math.abs(at.beside! - at.change.top)).toBeLessThanOrEqual(1);
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
    expect((await new AxeBuilder({ page }).withTags(A11Y_TAGS).analyze()).violations).toEqual([]);
  });

  test("the VIX's card says so before the reader's call, and the day at a glance beside its figure", async ({ page }) => {
    await page.goto(`${VIX_SPANS}/days/${DAY}?card=fear-gauge-vix`);
    const said = page.getByTestId("card-spans");
    await expect(said).toBeVisible();
    await expect(said).toHaveText(SAID);
    await expect(page.getByTestId("card-spans-size")).toHaveText(SIZE);
    await expect(page.getByTestId("card-spans-size")).toBeVisible();
    await expect(page.locator("html")).toHaveAttribute("data-hide-why", /.*/);
    expect((await new AxeBuilder({ page }).withTags(A11Y_TAGS).analyze()).violations).toEqual([]);
    await page.goto(`${VIX_SPANS}/days/${DAY}?ref=glance`);
    await expect(page.getByTestId("macro-spans")).toHaveText([SAID]);
    await expect(page.getByTestId("macro-spans")).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
  });
});

test("the conditions the day was matched on say where the day had no 10-year yield of its own, readable at every width", async ({ page }) => {
  await page.goto(`${STALE}/days/${DAY}?ref=analogs`);
  await expect(page.locator("html")).toHaveAttribute("data-live", "");
  await page.getByTestId("detail-panel").getByText("This day’s conditions, as matched").click();
  const none = page.locator('tr[data-feature="y10_chg_1d_bp"]').getByTestId("feature-none");
  await expect(none).toHaveText("No value for this day; matched as no change");
  const carried = page.locator('tr[data-feature="curve_2s10s"]').getByTestId("feature-carried");
  await expect(carried).toHaveText("10-year yield carried from Dec 2, 2024");
  // Whole inside the table's own box, with nothing to scroll sideways for.
  for (const words of [none, carried]) {
    await expect(words).toBeVisible();
    const cut = await words.evaluate((e) => {
      const box = e.closest(".table-scroll")!, r = e.getBoundingClientRect(), b = box.getBoundingClientRect();
      return [box.scrollWidth - box.clientWidth, r.left < b.left - 0.5, r.right > b.right + 0.5];
    });
    expect(cut).toEqual([0, false, false]);
  }
  // The words end where the column's figures do, and a measure's name over two lines starts both at the left.
  const off = await none.evaluate((cell) => {
    const lines = (e: Element) => { const r = document.createRange(); r.selectNodeContents(e); return [...r.getClientRects()]; };
    const box = (e: Element) => e.getBoundingClientRect();
    const terms = [...cell.closest("table")!.querySelectorAll(".term-pop")];
    return {
      words: lines(cell).map((l) => Math.round(box(cell).right - l.right)).filter((d) => d !== 0),
      terms: terms.flatMap((t) => lines(t).map((l) => Math.round(l.left - box(t).left))).filter((d) => d !== 0),
      looked: terms.length > 0,
    };
  });
  expect(off).toEqual({ words: [], terms: [], looked: true });
  expect((await new AxeBuilder({ page }).withTags(A11Y_TAGS).analyze()).violations).toEqual([]);
});
