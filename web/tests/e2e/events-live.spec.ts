import { expect, test, type Page } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { A11Y_TAGS } from "./a11y";
import { settled } from "./settled";
import { practiceOff } from "./practice";

// Events today in live mode, against tests/e2e/mock-supabase.mjs: 2024-12-03
// carries the analyst's synthetic explainers (fixtures/event-explainers.json),
// every other day has no event that reacted.

const DAY = "/days/2024-12-03";
const CPI = "cpi-2026-02-25";
const EVENTS_ON = "Events on Dec 3";

async function expectNoA11yViolations(page: Page) {
  await settled(page);
  const results = await new AxeBuilder({ page }).withTags(A11Y_TAGS).analyze();
  expect(results.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`)).toEqual([]);
}

async function expectNoSidewaysScroll(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
}

async function signIn(page: Page, from: string) {
  await page.goto(from);
  await page.getByLabel("Email address").fill("owner@example.com");
  await page.getByRole("button", { name: "Email me a code" }).click();
  await page.getByLabel("Six-digit code").fill("246810");
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
}

test("the band lists each event with what came out, above the flags, and the section nav reaches it", async ({ page }) => {
  await signIn(page, DAY);
  // Folded into one line that names the day's releases; the section nav opens it.
  const line = page.getByTestId("releases");
  await expect(line).not.toHaveAttribute("open", "");
  await expect(page.getByTestId("releases-summary")).toContainText(/^This day’s releases: .+/);
  const band = page.getByTestId("events-band");
  await expect(band).toBeHidden();
  await page.getByTestId("section-nav").getByRole("link", { name: EVENTS_ON }).click();
  await expect(line).toHaveAttribute("open", "");
  await expect(band.getByRole("heading", { name: EVENTS_ON })).toBeVisible();
  await expect(band.getByTestId("event-row")).toHaveCount(7);
  await expect(band.locator(`[data-event="${CPI}"]`)).toContainText("Above the stand-in: Core CPI, m/m: 0.39%");
  await expect(band.locator('[data-state="withheld"]')).toContainText("Not shown: no glossary entry for this event.");
  await expect(band.locator('[data-state="pending"]')).toContainText("reacts next trading day");
  await expect(band.getByTestId("more-earnings")).toHaveText("1 more company result on this day, not listed.");
  // The band sits before the flags, and the nav links to it.
  const [bandTop, flagsTop] = await Promise.all([
    band.evaluate((el) => el.getBoundingClientRect().top),
    page.locator("#cards-title").evaluate((el) => el.getBoundingClientRect().top),
  ]);
  expect(bandTop).toBeLessThan(flagsTop);
  await expect(page.getByTestId("section-nav").getByRole("link", { name: EVENTS_ON })).toHaveAttribute("href", "#events");
  // The day's moves are shown once, folded.
  await expect(band.getByTestId("day-moves")).toHaveCount(1);
  await expectNoA11yViolations(page);
  await expectNoSidewaysScroll(page);
});

test("an event opens in the panel by keyboard, with its own URL; Escape closes it and focus returns to the row", async ({ page }) => {
  await signIn(page, DAY);
  await page.getByTestId("releases-summary").click();
  const link = page.locator(`#event-${CPI}`);
  await link.focus();
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(new RegExp(`/days/2024-12-03\\?event=${CPI}$`));
  const panel = page.getByTestId("detail-panel");
  await expect(panel).toBeVisible();
  await expect(page.locator("#panel-title")).toBeFocused();
  // Practice mode is on: the chain waits, alone, since code wrote this day's story and it stays in view. The owner can
  // record calls, so the bar says so.
  const bar = panel.getByTestId("why-bar");
  await expect(bar).toHaveAttribute("data-bar", "event");
  await expect(bar).toContainText("Practice mode: how this day’s moves fit its usual chain stays hidden until you have called or shown every card, or choose to show it.");
  await expect(bar.getByTestId("why-left")).toContainText("cards still to call or show.");
  await expect(panel.getByTestId("event-outcome-detail")).toBeVisible();
  await bar.getByTestId("why-show").click();
  await expect(panel.getByRole("heading", { name: "The usual chain, in general" })).toBeVisible();
  await expect(panel.getByRole("heading", { name: "The usual chain, in general" })).toBeFocused();
  // The general rule, then the proxy note, then today's verdicts.
  const order = await panel.evaluate((el) =>
    ["event-rule", "event-proxy-note", "event-step"].map((id) => {
      const n = el.querySelector(`[data-testid="${id}"]`)!;
      return n.getBoundingClientRect().top;
    }),
  );
  expect(order[0]).toBeLessThan(order[1]!);
  expect(order[1]).toBeLessThan(order[2]!);
  await expect(panel.locator('[data-verdict="fits"]').first()).toBeVisible();
  await expect(panel).toContainText("Fits or not, this does not show the release caused the move.");
  await expectNoA11yViolations(page);
  await expectNoSidewaysScroll(page);

  await page.keyboard.press("Escape");
  await expect(page).toHaveURL(/\/days\/2024-12-03$/);
  await expect(page.getByTestId("detail-panel")).toHaveCount(0);
  await expect(link).toBeFocused();
});

test("a pending report shows no moves; a withheld event shows only why", async ({ page }) => {
  await practiceOff(page);
  await signIn(page, `${DAY}?event=earnings-txn-2026-02-25`);
  const panel = page.getByTestId("detail-panel");
  await expect(panel.getByTestId("event-pending")).toBeVisible();
  // EPS is a term and its value: the value cell says the report is not out.
  await expect(panel.getByTestId("event-eps").locator("dd").first()).toHaveText("not out yet");
  await page.goto(`${DAY}?event=new-survey-2026-02-25`);
  await expect(panel).toContainText("Not shown: no glossary entry for this event.");
  await expect(panel.getByRole("heading", { name: "The usual chain, in general" })).toHaveCount(0);
  await expectNoA11yViolations(page);
});

test("a day with no event that reacted has no releases line, and no nav link", async ({ page }) => {
  await signIn(page, "/days/2024-10-11");
  await expect(page.getByTestId("releases")).toHaveCount(0);
  await expect(page.getByTestId("events-none")).toHaveCount(0);
  await expect(page.getByTestId("events-band")).toHaveCount(0);
  await expect(page.getByTestId("section-nav").getByRole("link", { name: /^Events on / })).toHaveCount(0);
  await expectNoSidewaysScroll(page);
});

test("at the front door, sign-in comes back to /, and an event opens and closes on /", async ({ page }) => {
  // The newest day is 2024-12-03, shown at / itself.
  await signIn(page, `/?event=${CPI}`);
  await expect(page).toHaveURL(new RegExp(`/\\?event=${CPI}$`));
  await expect(page.locator("dialog.detail:modal")).toHaveCount(1); // drawn by the server: it hears Escape once the code runs
  await page.keyboard.press("Escape");
  await expect(page).toHaveURL(/\/$/);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Tuesday, December 3, 2024");
  await expect(page.locator(`#event-${CPI}`)).toHaveAttribute("href", `/?event=${CPI}`);
});
