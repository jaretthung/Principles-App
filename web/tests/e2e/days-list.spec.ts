import { expect, test, type Page } from "@playwright/test";
import packs from "../../fixtures/briefs.json" with { type: "json" };

// The day list's rows: the S&P 500's move as a figure and a signed bar, and the
// shared rarity badge only on a rare move. The list shows no written text.

const row = (page: Page, date: string) =>
  page.getByTestId("day-row").filter({ has: page.locator(`a[href="/days/${date}"]`) });
const pctText = (r: number) => `${r < 0 ? "−" : "+"}${Math.abs(r * 100).toFixed(2)}%`;
const RARE = new Set(["2024-10-11", "2024-07-16", "2023-12-19"]);

test("each row shows SPY's move with its sign, and the rarity badge only when the move was rare", async ({ page }) => {
  await page.goto("/days");
  for (const b of packs.briefs) {
    const spy = b.data_pack.glance.find((g) => g.ticker === "SPY")!;
    const r = row(page, b.date);
    await expect(r.getByTestId("spy-move")).toContainText(pctText(spy.return));
    await expect(r.getByTestId("spy-move")).toHaveAttribute("data-dir", spy.return < 0 ? "down" : "up");
    await expect(r.getByTestId("spy-rarity")).toHaveCount(RARE.has(b.date) ? 1 : 0);
  }
  // The rate keeps its hedge: a screen reader hears "About" at every width; on a phone "≈" stands in for it on
  // screen, on one line.
  const badge = row(page, "2024-07-16").getByTestId("spy-rarity");
  const narrow = (page.viewportSize()?.width ?? 1000) <= 640;
  if (narrow) {
    // "About" is clipped to a 1px box: on screen the badge reads "≈ 1 in 230 days".
    await expect(badge.locator(".spy__approx")).toBeVisible();
    expect((await badge.locator(".spy__about").boundingBox())!.width).toBeLessThanOrEqual(1);
    await expect(badge).toHaveText(/≈\u00a01 in 230 days$/, { useInnerText: true });
  } else {
    await expect(badge.locator(".spy__approx")).toBeHidden();
    await expect(badge).toHaveText("About 1 in 230 days", { useInnerText: true });
  }
  await expect(badge).toMatchAriaSnapshot("- text: About 1 in 230 days");
  const lh = await badge.evaluate((b) => parseFloat(getComputedStyle(b).lineHeight) || 20);
  expect((await badge.boundingBox())!.height).toBeLessThan(lh * 1.9);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
});

test("one fixed bar scale, stated once in the header; a move past it ends in a break mark and keeps its true figure", async ({ page }) => {
  await page.goto("/days");
  await expect(page.getByRole("columnheader", { name: /S&P 500 bar to ±3%/ })).toHaveCount(1);
  for (const b of packs.briefs) {
    const spy = b.data_pack.glance.find((g) => g.ticker === "SPY")!;
    await expect(row(page, b.date).getByTestId("spy-beyond")).toHaveCount(Math.abs(spy.return) > 0.03 ? 1 : 0);
  }
  await expect(row(page, "2024-07-16").getByTestId("spy-move")).toContainText("−4.42%");
  // A 0.6% day is clearly drawn: at least a fifth of its half of the track.
  const small = row(page, "2024-12-03");
  const [fill, track] = await Promise.all([small.locator(".spy__fill").boundingBox(), small.locator("svg.spy__bar").boundingBox()]);
  expect(fill!.width / (track!.width / 2)).toBeGreaterThan(0.18);
});

test("at 390 too, the phone badge reads \"≈ 1 in 230 days\" on one line and is read as \"About 1 in 230 days\"", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/days");
  const badge = row(page, "2024-07-16").getByTestId("spy-rarity");
  await expect(badge.locator(".spy__approx")).toBeVisible();
  await expect(badge).toHaveText(/≈\u00a01 in 230 days$/, { useInnerText: true });
  await expect(badge).toMatchAriaSnapshot("- text: About 1 in 230 days");
  const lh = await badge.evaluate((b) => parseFloat(getComputedStyle(b).lineHeight) || 20);
  expect((await badge.boundingBox())!.height).toBeLessThan(lh * 1.9);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
});
