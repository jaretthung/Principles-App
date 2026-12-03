import { expect, test } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { A11Y_TAGS } from "./a11y";

// The build session's day of releases (web/fixtures/events-day-synthetic.json), served on 3109 with
// MCA_PACK_SAMPLE=events_day (playwright.config.ts): claims beyond 4 typical surprises, job openings with no size,
// PPI not fetched, the unemployment rate with no history, CPI with both series, and core CPI above the proxy but
// below a sourced consensus. The library board in the fixtures is for a later day, so this day is an older one.

const EVENTS = "http://localhost:3109";
const DAY = "2023-12-19";
const URL = `${EVENTS}/days/${DAY}`;
const row = (id: string) => `[data-testid=event-row][data-event="${id}-2026-02-25"]`;

test("each release: the consensus lead first, then its series against the proxy, on one shared scale", async ({ page }) => {
  await page.goto(URL);
  const band = page.getByTestId("events-band");
  await expect(band.getByTestId("surprise-legend")).toHaveText(
    "Against a naive proxy, not a consensus forecast. Dot: today, in typical surprises (1 = one typical surprise); blue above the proxy, orange below, at 1 or more. Ticks: earlier releases.");
  const cpi = page.locator(row("cpi"));
  await expect(cpi.getByTestId("event-label")).toHaveText("Cooler than expected");
  await expect(cpi.getByTestId("event-consensus-lead")).toHaveText(" (consensus 0.6% for Core CPI, m/m)");
  await expect(cpi.getByTestId("event-disagree")).toHaveText("The consensus and the naive proxy read this release different ways.");
  await expect(page.getByTestId("event-disagree")).toHaveCount(1);
  await expect(cpi.getByTestId("surprise-row")).toHaveCount(2);
  await expect(cpi.locator("[data-series=CPILFESL] .srow__text")).toHaveText("Core CPI, m/m 0.39%, proxy 0.2%: 0.19% points above the proxy");
  await expect(cpi.locator("[data-series=CPILFESL]").getByTestId("surprise-size")).toHaveText("+4.2 typical");
  // The old outcome line is replaced: previous and its revision are in the panel.
  await expect(cpi).not.toContainText("previous");

  // Every series' track is the same width at the same x, so a size reads the same on every row.
  const tracks = await band.locator(".srow__svg").evaluateAll((els) => els.map((e) => {
    const r = e.getBoundingClientRect(); return [Math.round(r.left), Math.round(r.width)];
  }));
  expect(tracks.length).toBe(5);
  expect(new Set(tracks.map((t) => t.join(","))).size).toBe(1);
});

test("past ±4 the dot sits at the end with a break; colour only at one typical surprise or more", async ({ page }) => {
  await page.goto(URL);
  const claims = page.locator(`${row("jobless-claims")} [data-series=ICSA]`);
  await expect(claims.getByTestId("surprise-size")).toHaveText("+8.5 typical");
  await expect(claims.getByTestId("surprise-beyond")).toHaveCount(1);
  await expect(claims).toHaveAttribute("data-tone", "up");
  const fill = await claims.locator(".srow__dot").evaluate((c) => getComputedStyle(c).fill);
  const up = await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue("--up").trim());
  expect(fill).toBe(await page.evaluate((c) => { const d = document.createElement("div"); d.style.color = c; document.body.append(d); const v = getComputedStyle(d).color; d.remove(); return v; }, up));
  // Today's row is left out of the ticks: 24 releases stored, 23 drawn.
  await expect(claims.getByTestId("surprise-tick")).toHaveCount(23);
});

test("no size, no history, no number: each says why, and nothing is drawn that isn't stored", async ({ page }) => {
  await page.goto(URL);
  const jolts = page.locator(`${row("jolts")} [data-series=JTSJOL]`);
  await expect(jolts.getByTestId("surprise-unsized")).toHaveText("; not sized: 6 earlier releases, 12 needed");
  await expect(jolts.locator("svg")).toHaveCount(0);
  await expect(jolts.getByTestId("surprise-size")).toHaveCount(0);
  const unrate = page.locator(`${row("jobs")} [data-series=UNRATE]`);
  await expect(unrate.getByTestId("surprise-dot")).toHaveCount(1);
  await expect(unrate.getByTestId("surprise-tick")).toHaveCount(0);
  await expect(page.locator(row("ppi")).getByTestId("surprise-missing")).toHaveText("PPI final demand, m/m: not available tonight.");
  await expect(page.getByTestId("events-band")).not.toContainText("ConnectionError");
});

test("every other row is a name, a time and one line; guidance stays on the row", async ({ page }) => {
  await page.goto(URL);
  await expect(page.locator(row("fomc"))).toHaveText("Fed rate decision (FOMC) · 2:00 p.m. ETMore hawkish than expected, as the news read the Fed’s tone");
  await expect(page.locator('[data-event="earnings-adi-2026-02-24"]')).toContainText("Beat Finnhub's estimate: EPS $2.10; guidance raised");
  await expect(page.locator('[data-event="earnings-adi-2026-02-24"]')).not.toContainText("$1.95");
  await expect(page.locator(row("earnings-txn"))).toContainText("after the close, reacts next session");
});

test("the panel keeps what left the row: previous and its revision, and the estimate's value", async ({ page }) => {
  await page.goto(`${URL}?event=cpi-2026-02-25`);
  await expect(page.getByTestId("event-rows")).toContainText("revised to 0.26%");
  await page.goto(`${URL}?event=earnings-adi-2026-02-24`);
  await expect(page.getByTestId("event-eps")).toContainText("$1.95");
});

test("principles tested: on an older day, one sentence; no row draws a principle line", async ({ page }) => {
  await page.goto(URL);
  await expect(page.getByTestId("links-older")).toHaveText("Which principles a release tested is kept for the latest day only (see Principles).");
  await expect(page.getByTestId("tested-gate")).toHaveCount(0);
  await expect(page.getByTestId("links-error")).toHaveCount(0);
});

test("the band fits: no sideways scroll, and the screen reader hears each series once", async ({ page }) => {
  await page.goto(URL);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
  // The track and the visible text are hidden from assistive tech; the one sentence carries the row.
  await expect(page.locator(".srow__svg[aria-hidden=true]")).toHaveCount(5);
  await expect(page.locator(".srow__text[aria-hidden=true]")).toHaveCount(6);
  await expect(page.locator(`${row("jobless-claims")} [data-series=ICSA] .visually-hidden`)).toHaveText(
    "Initial jobless claims: 246,000 claims against a naive proxy of 203,510 claims, 42,490 claims above the proxy. 8.5 typical surprises, past the drawn scale.");
  const results = await new AxeBuilder({ page }).include("[data-testid=events-band]").withTags(A11Y_TAGS).analyze();
  expect(results.violations).toEqual([]);
});
