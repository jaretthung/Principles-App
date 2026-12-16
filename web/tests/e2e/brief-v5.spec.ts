import { expect, test, type Page } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { A11Y_TAGS } from "./a11y";
import { practiceOff } from "./practice";

// The analyst's brief-draft/5 sample (web/fixtures/rendered-briefs-v5.json): the writer's words on the
// day's events, with the consensus, guidance and Fed tone code accepted. Each case is served on its own
// port by MCA_WRITTEN_SAMPLE (playwright.config.ts), with the pack the brief was written over.
const ORDINARY = "http://localhost:3105";
const GUARD = "http://localhost:3106";
const DAY = "/days/2023-12-19";
const CPI = "cpi-2026-02-25";

async function settle(page: Page) {
  // Let a detail panel finish sliding in: mid-fade, text is measured at part opacity.
  await page.evaluate(() => Promise.all(document.getAnimations().map((a) => a.finished)));
}

async function expectNoA11yViolations(page: Page) {
  await settle(page);
  const results = await new AxeBuilder({ page }).withTags(A11Y_TAGS).analyze();
  expect(results.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`)).toEqual([]);
}

async function expectNoSidewaysScroll(page: Page) {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(overflow).toBeLessThanOrEqual(0);
}

test("the band reads CPI against the accepted consensus, and shows guidance and the Fed's tone", async ({ page }) => {
  await page.goto(`${ORDINARY}${DAY}`);
  await expect(page.getByTestId("brief-status")).toHaveText("Written brief, checked against the numbers");
  const band = page.getByTestId("events-band");
  await expect(band.locator(`[data-event="${CPI}"]`)).toContainText("Hotter than expected: Core CPI, m/m: 0.39% (consensus 0.3%, previous");
  await expect(band.locator(`[data-event="${CPI}"]`)).not.toContainText("stand-in");
  await expect(band.locator('[data-event="jobless-claims-2026-02-25"]')).toContainText("simple stand-in, not a consensus forecast");
  await expect(band.locator('[data-event="earnings-adi-2026-02-24"]')).toContainText("; guidance raised");
  // The compact band (the planner, 2026-12-03): the tone is said once, and the estimate's value is in the panel.
  await expect(band.locator('[data-event="fomc-2026-02-25"]')).toContainText("More hawkish than expected, as the news read the Fed’s tone");
  await expect(band.locator('[data-event="earnings-adi-2026-02-24"]')).not.toContainText("$1.95");
  await expectNoA11yViolations(page);
  await expectNoSidewaysScroll(page);
});

test("CPI's panel: the news first, the consensus quoted and linked, every verdict read against it", async ({ page }) => {
  // The panel's own content, read in full (practice-coverage.spec.ts holds why it mattered and the chain back).
  await practiceOff(page);
  await page.goto(`${ORDINARY}${DAY}`);
  await page.getByTestId("releases-summary").click();
  await page.locator(`#event-${CPI}`).click();
  await expect(page).toHaveURL(new RegExp(`${DAY}\\?event=${CPI}$`));
  const panel = page.getByTestId("detail-panel");
  await expect(page.locator("#panel-title")).toBeFocused();

  const news = panel.getByTestId("event-written");
  await expect(news.getByRole("heading", { name: "What the news said" })).toBeVisible();
  await expect(news.getByTestId("event-what-happened")).toContainText("core prices rose faster than forecasters expected");
  await expect(news.getByTestId("event-why")).toHaveText(/^Why it mattered: It kept the question of rate cuts open/);
  await expect(news.getByTestId("cause-source")).toHaveCount(1);
  // Above the glossary: what happened today comes before what the release is in general.
  const [newsTop, whatTop] = await Promise.all([
    news.evaluate((el) => el.getBoundingClientRect().top),
    panel.getByTestId("event-what").evaluate((el) => el.getBoundingClientRect().top),
  ]);
  expect(newsTop).toBeLessThan(whatTop);

  const consensus = panel.getByTestId("event-consensus");
  await expect(consensus).toContainText("The consensus forecast was 0.3%, as reported:");
  await expect(consensus.locator("q")).toHaveText("economists expected core prices to rise 0.3% last month");
  await expect(consensus.getByRole("link", { name: /\[1\] Example News/ })).toHaveAttribute("href", "https://example.com/synthetic/cpi-preview");
  await expect(panel.getByTestId("event-direction")).toContainText("Hotter than expected");
  await expect(panel.getByTestId("event-consensus-note")).toBeVisible();
  await expect(panel.getByTestId("event-proxy-note")).toHaveCount(0);
  await expect(panel.getByTestId("event-step-basis")).toHaveCount(6);
  await expect(panel.locator('[data-verdict="against"]')).toContainText("UUP moved −1.00%");
  await expect(panel.locator('[data-verdict="against"]')).toContainText("went the other way (read against the consensus)");
  await expectNoA11yViolations(page);
  await expectNoSidewaysScroll(page);
});

test("claims say why no consensus is used, without its value; FOMC and ADI quote what the news said", async ({ page }) => {
  await practiceOff(page);
  await page.goto(`${ORDINARY}${DAY}?event=jobless-claims-2026-02-25`);
  const panel = page.getByTestId("detail-panel");
  await expect(panel.getByTestId("event-refused")).toHaveText(
    "A forecast in the news couldn’t be confirmed against its source, so it isn’t used.",
  );
  await expect(panel.getByTestId("event-proxy-note")).toBeVisible();
  await expect(panel.getByTestId("event-consensus")).toHaveCount(0);
  await expectNoA11yViolations(page);

  await page.goto(`${ORDINARY}${DAY}?event=fomc-2026-02-25`);
  await expect(panel.getByTestId("event-tone")).toContainText("Tone, as the news read it: Hawkish.");
  await expect(panel.getByTestId("event-tone").locator("q")).toHaveText("In this made-up story, investors read the Fed's statement as hawkish, with fewer cuts ahead.");
  // The tone is FOMC's basis: its note above the chain, and every judged verdict tagged with it.
  await expect(panel.getByTestId("event-direction")).toContainText("More hawkish than expected");
  await expect(panel.getByTestId("event-tone-note")).toBeVisible();
  await expect(panel.getByTestId("event-proxy-note")).toHaveCount(0);
  await expect(panel.getByTestId("event-step-basis")).toHaveCount(5);
  await expect(panel.getByTestId("event-step-basis").first()).toHaveText(" (read against the news’s reading of the Fed’s tone)");

  await page.goto(`${ORDINARY}${DAY}?event=earnings-adi-2026-02-24`);
  await expect(panel.getByTestId("event-guidance")).toContainText("Guidance: Raised.");
  await expect(panel.getByTestId("event-guidance").locator("q")).toHaveText("In this made-up story, ADI raised its outlook for the next quarter above its earlier range.");
  await expect(panel.getByTestId("event-guidance-note")).toHaveText(/^Guidance is shown as the source states it\. It isn’t scored/);
  await expectNoA11yViolations(page);
  await expectNoSidewaysScroll(page);
});

test("on the guard's day, CPI is not judged: the guard once, every step not judged, no verdict tagged", async ({ page }) => {
  await page.goto(`${GUARD}${DAY}?event=${CPI}`);
  const panel = page.getByTestId("detail-panel");
  await expect(panel.getByTestId("event-guard")).toHaveCount(1);
  await expect(panel.getByTestId("event-guard")).toContainText("not judged: the day's move is far larger");
  await expect(panel.locator('[data-verdict="not_judged"]')).toHaveCount(6);
  // The guard's text carries its own lead-in, and each step it left unjudged says it once.
  await expect(panel.getByTestId("event-step").filter({ hasText: "not judged: not judged" })).toHaveCount(0);
  await expect(panel.getByTestId("event-step").filter({ hasText: "not judged: the day's move is far larger" })).toHaveCount(6);
  await expect(panel.getByTestId("event-step-basis")).toHaveCount(0);
  await expect(panel.getByTestId("event-consensus")).toContainText("0.35%");
  await expectNoA11yViolations(page);

  // FOMC too: a tone has no size, so the guard wins over it.
  await page.goto(`${GUARD}${DAY}?event=fomc-2026-02-25`);
  await expect(panel.getByTestId("event-guard")).toHaveCount(1);
  await expect(panel.locator('[data-verdict="not_judged"]')).toHaveCount(6);
  await expect(panel.getByTestId("event-step-basis")).toHaveCount(0);
  await expect(panel.getByTestId("event-tone")).toContainText("Hawkish");
});

test("an event panel opened here closes by going back, so Back after Close leaves the day", async ({ page }) => {
  await page.goto(`${ORDINARY}/days`);
  await page.goto(`${ORDINARY}${DAY}`);
  await page.getByTestId("releases-summary").click();
  await page.locator(`#event-${CPI}`).click();
  await expect(page).toHaveURL(new RegExp(`${DAY}\\?event=${CPI}$`));
  await page.getByTestId("detail-close").click();
  await expect(page).toHaveURL(new RegExp(`${DAY}$`));
  await expect(page.getByTestId("detail-panel")).toHaveCount(0);
  // Closing went back, not forward: the next Back leaves the day instead of landing on it again.
  await page.goBack();
  await expect(page).toHaveURL(new RegExp(`/days$`));
});
