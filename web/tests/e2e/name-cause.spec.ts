import { expect, test, type Page } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { A11Y_TAGS } from "./a11y";
import { barOf, largeTextAsSet } from "./card-bar";
import { holdScripts } from "./hold-scripts";
import { settled } from "./settled";

// "Why do you think it moved?" (components/NameCause.tsx): the reader's own words, set beside the cause once it shows.
// They are never judged, never sent and never saved. Where the box is taken to is card-bar.spec.ts, in both engines; a
// recorded call with words in the box is calls-live.spec.ts.
const NONE_FOUND = "/days/2024-10-11?card=size-acn", FOUND = "/days/2023-12-19?card=own-way-smh";
const panel = (page: Page) => page.getByTestId("detail-panel");
const box = (page: Page) => panel(page).getByRole("textbox", { name: "Why do you think it moved?" });
const echo = (page: Page) => panel(page).getByTestId("what-you-wrote");
const sideways = (page: Page) => page.locator("dialog.detail").evaluate((d) => d.scrollWidth - d.clientWidth);

/** Opens a card with the page's code running. */
async function open(page: Page, url: string) {
  await page.goto(url);
  await expect(page.locator("dialog.detail:modal")).toHaveCount(1);
  await settled(page);
}

test("the words stand under Why it moved as typed, with how to use them, and the box is gone", async ({ page }) => {
  await open(page, FOUND);
  await expect(box(page)).toHaveAccessibleDescription("Optional. Not sent or saved.");
  await box(page).fill("  Chip rules\nand a weak outlook ");
  await expect(echo(page)).toBeHidden(); // it waits with the cause
  await panel(page).getByTestId("why-show").click();
  await expect(panel(page).getByRole("heading", { level: 3, name: "Why it moved" })).toBeFocused();
  await expect(echo(page).getByRole("heading", { level: 4, name: "What you wrote" })).toBeVisible();
  await expect(echo(page).locator(".why-wrote__words")).toHaveText("Chip rules\nand a weak outlook", { useInnerText: true });
  await expect(echo(page)).toContainText("Compare it with the cause below. The page does not judge it.");
  await expect(box(page)).toHaveCount(0);
  await settled(page);
  const results = await new AxeBuilder({ page }).withTags(A11Y_TAGS).analyze();
  expect(results.violations.map((v) => v.id)).toEqual([]);
});

test("where no cause was found it says so; nothing typed, or only spaces, leaves no trace", async ({ page }) => {
  await open(page, NONE_FOUND);
  await box(page).fill("Results");
  await panel(page).getByTestId("why-show").click();
  await expect(echo(page)).toContainText("No cause was found to compare it with. Set it beside what else happened that day. The page does not judge it.");
  await expect(panel(page).getByTestId("cause-candidates")).toBeVisible();
  for (const nothing of ["", "  \n "]) {
    await page.evaluate(() => localStorage.clear());
    await open(page, NONE_FOUND);
    await box(page).fill(nothing);
    await panel(page).getByTestId("why-show").click();
    await expect(panel(page).getByTestId("card-why")).toBeVisible();
    await expect(echo(page)).toHaveCount(0);
  }
});

// Code wrote this day's brief, and this card lists what else happened (tests/unit/name-cause.test.tsx has the ones that don't).
test("where code wrote the brief the words are set beside what else happened, and the card says no cause is given", async ({ page }) => {
  await open(page, NONE_FOUND);
  const usual = await barOf(page);
  await open(page, "/days/2024-12-03?card=streak-jnj-200d");
  const bar = await barOf(page);
  expect(bar.buttons.map((b) => [b.name, b.whole])).toEqual([["Name the cause first", true], ["Show the rest", true]]);
  expect(bar).toMatchObject({ rows: 1, sideways: 0 });
  expect(bar.height, "no higher than on a card the model wrote").toBeLessThanOrEqual(usual.height);
  await panel(page).getByTestId("why-name").click();
  await expect(box(page)).toBeFocused();
  await box(page).fill("Results at a rival");
  await panel(page).getByTestId("why-show").click();
  const why = panel(page).getByTestId("card-why");
  await expect(why).toContainText(/What you wrote.*Results at a rival.*There is no cause here to compare it with\. Set it beside what else happened that day\. The page does not judge it\..*No cause is given: this brief was written by code\..*Also on this day/s);
  await expect(panel(page).getByTestId("cause-candidates").getByRole("listitem")).toHaveCount(2);
});

test("the words are each card's own while the page is open, and in no request, address or store; a reload forgets them", async ({ page }) => {
  const WORD = "zqxmarked";
  const sent: string[] = [];
  page.on("request", (r) => sent.push(`${r.url()} ${JSON.stringify(r.headers())} ${r.postData() ?? ""}`));
  await open(page, NONE_FOUND);
  await box(page).fill(WORD);
  await panel(page).getByTestId("panel-next").click();
  await expect(page).not.toHaveURL(/size-acn/);
  await expect(box(page)).toHaveValue("");
  await panel(page).getByTestId("panel-prev").click();
  await expect(page).toHaveURL(/size-acn/);
  await expect(box(page)).toHaveValue(WORD);
  // Closed and opened again from the day.
  await panel(page).getByTestId("detail-close").click();
  await expect(panel(page)).toHaveCount(0);
  await page.locator("#card-size-acn a.tile__link").click();
  await expect(box(page)).toHaveValue(WORD);
  await panel(page).getByTestId("why-show").click();
  await expect(echo(page)).toContainText(WORD);
  const kept = await page.evaluate(() => [location.href, JSON.stringify(history.state), document.cookie, JSON.stringify({ ...localStorage }), JSON.stringify({ ...sessionStorage })].join(" "));
  expect(kept).toContain("size-acn"); // the store is read: it holds the card that was opened
  expect(kept).not.toContain(WORD);
  expect(sent.length).toBeGreaterThan(0);
  expect(sent.filter((s) => s.includes(WORD))).toEqual([]);

  await page.reload();
  await expect(panel(page).getByTestId("card-why")).toBeVisible();
  await expect(page.locator("dialog.detail:modal")).toHaveCount(1);
  await expect(echo(page)).toHaveCount(0);
  // Not put back by the browser either, where the box still stands.
  await page.evaluate(() => localStorage.clear());
  await open(page, NONE_FOUND);
  await box(page).fill(WORD);
  await page.reload();
  await expect(page.locator("dialog.detail:modal")).toHaveCount(1);
  await expect(box(page)).toHaveValue("");
});

test("before the page's code runs: the button leads to the box, what is typed stays, and Show keeps it for the answer", async ({ page }) => {
  const release = await holdScripts(page);
  await page.goto(NONE_FOUND, { waitUntil: "commit" });
  await panel(page).getByTestId("why-name").click();
  await expect(box(page)).toBeFocused();
  await page.keyboard.type("Results beat");
  await panel(page).getByTestId("why-show").click();
  await expect(panel(page).getByTestId("card-why")).toBeVisible();
  await expect(page.locator("dialog.detail:modal")).toHaveCount(0); // the page's code has not run
  await release();
  await expect(page.locator("dialog.detail:modal")).toHaveCount(1);
  await expect(echo(page).locator(".why-wrote__words")).toHaveText("Results beat");
});

test("typing begun before the page's code runs goes on in the box after it", async ({ page }) => {
  const release = await holdScripts(page);
  await page.goto(NONE_FOUND, { waitUntil: "commit" });
  await box(page).click();
  await page.keyboard.type("Results");
  await expect(page.locator("dialog.detail:modal")).toHaveCount(0);
  await release();
  await expect(page.locator("dialog.detail:modal")).toHaveCount(1);
  await expect(box(page)).toBeFocused();
  await page.keyboard.type(" beat");
  await expect(box(page)).toHaveValue("Results beat");
  await panel(page).getByTestId("why-show").click();
  await expect(echo(page).locator(".why-wrote__words")).toHaveText("Results beat");
});

test("turning practice mode off with words in the box shows them with the cause; a card already shown asks nothing", async ({ page }) => {
  await open(page, NONE_FOUND);
  await box(page).fill("Results");
  await panel(page).getByTestId("practice-switch").click();
  await expect(box(page)).toHaveCount(0);
  await expect(echo(page)).toContainText("Results");
  await panel(page).getByTestId("practice-switch").click();
  await expect(box(page)).toHaveValue("Results");
  await panel(page).getByTestId("why-show").click();
  await open(page, NONE_FOUND);
  await expect(panel(page).getByTestId("card-why")).toBeVisible();
  await expect(box(page)).toHaveCount(0);
  await expect(panel(page).getByTestId("why-name")).toBeHidden();
});

test("one long word widens neither the box nor the answer, in large text too", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 568 });
  for (const large of [false, true]) {
    await page.evaluate(() => localStorage.clear()).catch(() => {});
    await open(page, NONE_FOUND);
    if (large) await largeTextAsSet(page);
    const before = await sideways(page);
    await box(page).fill("w".repeat(500));
    expect((await box(page).inputValue()).length).toBe(500);
    expect(await sideways(page)).toBe(before);
    await panel(page).getByTestId("why-show").click();
    await expect(echo(page)).toBeVisible();
    expect(await echo(page).evaluate((e) => e.scrollWidth - e.clientWidth)).toBe(0);
  }
});
