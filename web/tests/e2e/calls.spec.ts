import { expect, test, type Page } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { A11Y_TAGS } from "./a11y";

// "Your call" on the synthetic copy: the form shows, switched off with a note,
// and "hide the explanation until I've written my call" is remembered per browser.

async function expectNoA11yViolations(page: Page) {
  await page.evaluate(() => Promise.all(document.getAnimations().map((a) => a.finished)));
  const results = await new AxeBuilder({ page }).withTags(A11Y_TAGS).analyze();
  expect(results.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`)).toEqual([]);
}

test("a card's panel puts the cause first, then the move, your call, and the evidence; here the form is switched off", async ({ page }) => {
  await page.goto("/days/2024-10-11?card=size-acn");
  const panel = page.getByTestId("detail-panel");
  const call = panel.getByTestId("your-call");
  await expect(call.getByRole("heading", { level: 3, name: "Your call" })).toBeVisible();
  await expect(call.getByTestId("call-disabled")).toContainText("Calls are recorded only on the live site");
  await expect(call.getByRole("radio", { name: "Up" })).toBeDisabled();
  await expect(call.getByRole("button", { name: "Record my call" })).toBeDisabled();
  await expect(call.getByTestId("call-fixed")).toHaveText("A recorded call can’t be edited or deleted. To change your mind, record a new one.");
  // The owner's order: the cause, then history, then the move, then the call, then the evidence.
  const order = await page.evaluate(() => {
    const all = [...document.querySelectorAll("dialog *")];
    const at = (sel: string) => all.indexOf(document.querySelector(`dialog ${sel}`)!);
    return ["[data-testid=why-gate]", "[data-testid=card-history]", "[data-testid=card-numbers]", "[data-testid=your-call]", "[data-testid=why-gate-more]"].map(at);
  });
  expect(order.every((i) => i >= 0)).toBe(true);
  expect([...order].sort((a, b) => a - b)).toEqual(order);
  await expectNoA11yViolations(page);
});

test("the benchmark field shows only for a call against one; a pair card offers only that", async ({ page }) => {
  await page.goto("/days/2024-10-11?card=size-acn");
  const call = page.getByTestId("your-call");
  await expect(call.getByLabel("Benchmark", { exact: true })).toBeHidden();
  await expect(call.getByRole("radio", { name: "Up" })).toBeVisible();

  const pair = await firstCardId(page, "2024-07-16");
  await page.goto(`/days/2024-07-16?card=${pair}`);
  const pairCall = page.getByTestId("your-call");
  await expect(pairCall.getByRole("group", { name: "SPY from here" }).getByRole("radio")).toHaveCount(2);
  await expect(pairCall.getByRole("radio", { name: "Up" })).toHaveCount(0);
  await expect(pairCall.getByLabel("Benchmark", { exact: true })).toHaveValue("TLT");
});

test("hiding the explanation is remembered, hides the tiles' cause lines too, and can be undone", async ({ page }) => {
  await page.goto("/days/2024-10-11?card=size-acn");
  const panel = page.getByTestId("detail-panel");
  await expect(panel.getByTestId("why-gate").getByRole("heading", { name: /^Why/ })).toBeVisible();
  await panel.getByTestId("hide-why").check();
  await expect(panel.getByText("Explanation hidden until you record a call.")).toBeVisible();
  await expect(panel.getByTestId("cause-candidates")).toBeHidden();
  // History is a base rate for the call: it stays in view.
  await expect(panel.getByTestId("past-cases").getByRole("heading", { name: "Similar past days" })).toBeVisible();
  await expect(panel.getByTestId("similar-trigger")).toBeVisible();
  await expectNoA11yViolations(page);

  // Remembered on the next visit, before anything paints: the tiles' causes and the day's own wait too.
  await page.goto("/days/2024-10-11");
  await expect(page.getByTestId("cause-line").first()).toBeHidden();
  await expect(page.getByTestId("day-cause")).toBeHidden();
  await expect(page.getByTestId("brief").getByText("Explanation hidden until you record a call.")).toBeVisible();
  await page.goto("/days/2024-10-11?card=size-acn");
  await expect(page.getByTestId("hide-why")).toBeChecked();
  await expect(page.getByTestId("cause-candidates")).toBeHidden();

  // Shown on request, for this card, and remembered.
  await page.getByTestId("detail-panel").getByRole("button", { name: "Show it" }).click();
  await expect(page.getByTestId("cause-candidates")).toBeVisible();
  await page.goto("/days/2024-10-11");
  await expect(page.locator("#card-size-acn").getByTestId("cause-line")).toBeVisible();
  await expect(page.locator("article.tile").nth(1).getByTestId("cause-line")).toBeHidden();
  await expect(page.getByTestId("day-cause")).toBeHidden();
  await page.goto("/days/2024-10-11?card=size-acn");

  // Turned off: everything is back.
  await page.getByTestId("hide-why").uncheck();
  await page.goto("/days/2024-10-11");
  await expect(page.getByTestId("cause-line").first()).toBeVisible();
});

test("Your calls says there are none on the synthetic copy", async ({ page }) => {
  await page.goto("/days");
  await page.getByRole("link", { name: "Your calls" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Your calls" })).toBeVisible();
  await expect(page).toHaveTitle("Your calls | Market Close Analyst");
  await expect(page.getByTestId("calls-off")).toBeVisible();
  await expectNoA11yViolations(page);
});

async function firstCardId(page: Page, date: string) {
  await page.goto(`/days/${date}`);
  return page.locator("article.tile").first().getAttribute("data-card-id");
}
