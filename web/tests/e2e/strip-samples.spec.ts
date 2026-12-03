import { expect, test, type Page } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { A11Y_TAGS } from "./a11y";
import packs from "../../fixtures/briefs.json" with { type: "json" };
import stale from "../../fixtures/briefs-glance-stale-missing.json" with { type: "json" };
import noDisplay from "../../fixtures/briefs-no-display.json" with { type: "json" };

// The latest fixture day in two other states, each from its own server (MCA_PACK_SAMPLE, playwright.config.ts):
//   3107  Markets today with an earlier day's values (stale) and a market with no value (missing);
//   3108  an older pack, with no `display`, as every day stored before 2026-12-02 looks.
// Each sample carries its own pack_hash, so the day's written brief, rendered from the other pack, is withheld.

const HEALTHY = "http://localhost:3100";
const STALE = "http://localhost:3107";
const NO_DISPLAY = "http://localhost:3108";
const DAY = "2024-12-03";

type GlanceRow = { id: string; stale?: boolean | null; missing?: string | null; observed?: string | null };
const rowsOf = (file: { briefs: { date: string; data_pack: unknown }[] }) =>
  (file.briefs.find((b) => b.date === DAY)!.data_pack as { display: { glance: { rows: GlanceRow[] } } }).display.glance.rows;

/** Each strip row's sentence (what a screen reader hears), by id. */
const sentences = async (page: Page) =>
  Object.fromEntries(await page.getByTestId("strip-row").evaluateAll((els) =>
    els.map((e) => [(e as HTMLElement).dataset.id!, e.querySelector(".visually-hidden")!.textContent!])));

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

  test("no accessibility violations in the strip with stale and missing rows", async ({ page }) => {
    await page.goto(`${STALE}/days/${DAY}`);
    const results = await new AxeBuilder({ page }).include("[data-testid=market-strip]").withTags(A11Y_TAGS).analyze();
    expect(results.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`)).toEqual([]);
  });
});

test.describe("an older pack, with no display", () => {
  test("no Markets today: the key numbers sit beside the story, before the cards", async ({ page }, info) => {
    await page.goto(`${NO_DISPLAY}/days/${DAY}`);
    await expect(page.locator("[data-day]")).toHaveAttribute("data-day", DAY);
    await expect(page.getByTestId("market-strip")).toHaveCount(0);
    const keys = page.getByTestId("key-numbers");
    await expect(keys).toBeVisible();
    const top = page.getByTestId("day-top");
    await expect(top).toHaveClass(/day-top--beside/);
    // The brief was rendered from the pack with display, so the hash rule holds it back; its notice is the story here.
    const story = page.getByTestId("brief-withheld");
    await expect(story).toBeVisible();
    await expect(page.getByTestId("brief")).toHaveCount(0);

    const order = await page.evaluate(() => ["[data-testid=day-top]", "[data-testid=cards]"].map((s) =>
      [...document.querySelectorAll("*")].indexOf(document.querySelector(s)!)));
    expect(order[0]).toBeLessThan(order[1]!);
    const [k, s] = [await keys.boundingBox(), await story.boundingBox()];
    if (info.project.name === "samples-desktop") {
      // Side by side on a wide screen: the numbers to the right of the story, their tops level.
      expect(k!.x).toBeGreaterThan(s!.x + s!.width - 1);
      expect(Math.abs(k!.y - s!.y)).toBeLessThan(2);
    } else {
      // One column on a narrow one: the story, then the numbers.
      expect(k!.y).toBeGreaterThanOrEqual(s!.y + s!.height - 1);
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  });

  test("the front door shows the same latest day the same way", async ({ page }) => {
    await page.goto(`${NO_DISPLAY}/`);
    await expect(page.locator("[data-day]")).toHaveAttribute("data-day", DAY);
    await expect(page.getByTestId("market-strip")).toHaveCount(0);
    await expect(page.getByTestId("key-numbers")).toBeVisible();
  });

  test("no accessibility violations on the day's top", async ({ page }) => {
    await page.goto(`${NO_DISPLAY}/days/${DAY}`);
    const results = await new AxeBuilder({ page }).include("[data-testid=day-top]").withTags(A11Y_TAGS).analyze();
    expect(results.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`)).toEqual([]);
  });
});
