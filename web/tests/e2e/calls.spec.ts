import { expect, test, type Page } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { A11Y_TAGS } from "./a11y";
import { settled } from "./settled";

// "Your call" on the synthetic copy: the form shows, switched off with a note,
// and practice mode (the explanation waits for a call) is on unless switched off.

async function expectNoA11yViolations(page: Page) {
  await settled(page);
  const results = await new AxeBuilder({ page }).withTags(A11Y_TAGS).analyze();
  expect(results.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`)).toEqual([]);
}

test("a card's panel goes move, history, your call, then why and the evidence; here the form is switched off", async ({ page }) => {
  await page.goto("/days/2024-10-11?card=size-acn");
  const panel = page.getByTestId("detail-panel");
  const call = panel.getByTestId("your-call");
  await expect(call.getByRole("heading", { level: 3, name: "Your call" })).toBeVisible();
  await expect(call.getByTestId("call-disabled")).toContainText("Calls are recorded only on the live site");
  // The day is over: a call from now is folded away, for a reader who can't record one too.
  await expect(call.getByRole("radio", { name: "Up" })).toBeHidden();
  await call.getByText("Make a call from now").click();
  await expect(call.getByRole("radio", { name: "Up" })).toBeDisabled();
  await expect(call.getByRole("button", { name: "Record my call" })).toBeDisabled();
  await expect(call.getByTestId("call-fixed")).toHaveText("A recorded call can’t be edited or deleted. To change your mind, record a new one.");
  // The owner's order: what happened, what usually follows, your call, then why it moved and the evidence.
  const order = await page.evaluate(() => {
    const all = [...document.querySelectorAll("dialog *")];
    const at = (sel: string) => all.indexOf(document.querySelector(`dialog ${sel}`)!);
    return ["[data-testid=card-numbers]", "[data-testid=card-history]", "[data-testid=why-ask]", "[data-testid=your-call]", "[data-testid=why-gate]", "[data-testid=why-gate-more]"].map(at);
  });
  expect(order.every((i) => i >= 0)).toBe(true);
  expect([...order].sort((a, b) => a - b)).toEqual(order);
  // The question comes before the form, and the bar leads to it or shows the explanation: no second sentence asks.
  await expect(panel.getByTestId("why-bar")).toHaveAttribute("data-bar", "ask");
  await expect(panel.getByRole("textbox", { name: "Why do you think it moved?" })).toBeVisible();
  await expect(panel.getByTestId("why-lead")).toHaveCount(0);
  await expect(panel.getByTestId("why-record")).toHaveCount(0);
  await expectNoA11yViolations(page);
});

test("a day that is over says so in the form and gives no figure for a call; the newest day asks, with its figures", async ({ page }) => {
  await page.goto("/days/2024-10-11?card=size-acn");
  const call = page.getByTestId("your-call");
  await expect(call.getByTestId("call-ask")).toHaveText("This day is over.");
  await call.getByText("Make a call from now").click();
  await expect(call.getByRole("group", { name: "ACN from now" })).toBeVisible();
  await expect(call.getByTestId("call-base")).toHaveCount(0);
  // What followed days like it is still told, in its own section above.
  await expect(page.getByTestId("trigger-short").getByRole("listitem")).toHaveCount(3);

  await page.goto("/days/2024-12-03?card=own-way-hd");
  await expect(call.getByTestId("call-ask")).toHaveText("Before reading why: where does it go from here?");
  await expect(call.getByRole("group", { name: "HD from here" })).toBeVisible();
  await expect(call.getByTestId("call-base-line")).toHaveCount(4);
});

test("the benchmark field shows only for a call against one; a pair card offers only that", async ({ page }) => {
  await page.goto("/days/2024-10-11?card=size-acn");
  const call = page.getByTestId("your-call");
  await call.getByText("Make a call from now").click();
  await expect(call.getByLabel("Benchmark", { exact: true })).toBeHidden();
  await expect(call.getByRole("radio", { name: "Up" })).toBeVisible();

  const pair = await firstCardId(page, "2024-07-16");
  await page.goto(`/days/2024-07-16?card=${pair}`);
  const pairCall = page.getByTestId("your-call");
  await pairCall.getByText("Make a call from now").click();
  await expect(pairCall.getByRole("group", { name: "SPY from now" }).getByRole("radio")).toHaveCount(2);
  await expect(pairCall.getByRole("radio", { name: "Up" })).toHaveCount(0);
  await expect(pairCall.getByLabel("Benchmark", { exact: true })).toHaveValue("TLT");
});

test("practice mode is on at first: the why waits, history stays, and showing it lands on the answer", async ({ page }) => {
  await page.goto("/days/2024-10-11?card=size-acn");
  const panel = page.getByTestId("detail-panel");
  await expect(page.locator("html")).toHaveAttribute("data-hide-why", "");
  await expect(panel.getByTestId("practice-switch")).toHaveAttribute("aria-checked", "true");
  await expect(panel.getByTestId("card-why")).toBeHidden();
  await expect(panel.getByTestId("cause-candidates")).toBeHidden();
  await expect(panel.getByTestId("card-takeaway")).toBeHidden();
  // History is a base rate for the call: it stays in view.
  await expect(panel.getByTestId("past-cases").getByRole("heading", { name: "Similar past days" })).toBeVisible();
  await expect(panel.getByTestId("similar-trigger")).toBeVisible();
  await expectNoA11yViolations(page);

  // Shown on request: focus moves to "Why it moved", and it is remembered for this card.
  await panel.getByTestId("why-show").click();
  await expect(panel.getByRole("heading", { level: 3, name: "Why it moved" })).toBeFocused();
  await expect(panel.getByTestId("card-why")).toBeVisible();
  await expect(panel.getByTestId("cause-candidates")).toBeVisible();
  await expect(panel.getByTestId("why-bar")).toBeHidden();
  await expectNoA11yViolations(page);

  // The tiles: this card's cause is back; the others show what happened, in the pack's words, and no cause yet.
  await page.goto("/days/2024-10-11");
  // The synthetic copy records no calls, so the wording promises only what is true here.
  await expect(page.getByTestId("practice-on")).toHaveText("Practice mode is on: causes stay hidden until you choose to show them.", { useInnerText: true });
  await expect(page.locator("#card-size-acn").getByTestId("cause-line")).toBeVisible();
  const other = page.locator("article.tile").nth(1);
  await expect(other.getByTestId("cause-line")).toBeHidden();
  await expect(other.getByTestId("card-takeaway-pack")).toBeVisible();
  // The day's own story waits until every card is open, or the reader shows it: one card of six is open here.
  await expect(page.getByTestId("day-cause")).toBeHidden();
  await expect(page.locator("#brief-headline")).toBeHidden();
  await expect(page.getByTestId("brief").getByTestId("why-bar")).toHaveAttribute("data-bar", "day");
  await expect(page.getByTestId("brief").getByTestId("why-bar")).toContainText("Practice mode: the day’s story stays hidden until you have shown every card, or choose to show it.");
  await expect(page.getByTestId("brief").getByTestId("why-left")).toHaveText("5 of 6 cards still to show.");
  await expectNoA11yViolations(page);
});

test("practice mode switched off stays off, across a reload and on other days, and can be turned back on", async ({ page }) => {
  await page.goto("/days/2024-10-11");
  const sw = page.getByTestId("practice").getByTestId("practice-switch");
  await expect(sw).toHaveAccessibleName("Practice mode");
  await sw.click();
  await expect(sw).toHaveAttribute("aria-checked", "false");
  await expect(page.locator("html")).not.toHaveAttribute("data-hide-why", "");
  await expect(page.getByTestId("practice-on")).toBeHidden();
  await expect(page.getByTestId("cause-line").first()).toBeVisible();
  await expect(page.getByTestId("day-cause")).toBeVisible();

  await page.reload();
  await expect(page.getByTestId("cause-line").first()).toBeVisible();
  await expect(sw).toHaveAttribute("aria-checked", "false");
  await page.goto("/days/2024-07-16");
  await expect(page.getByTestId("cause-line").first()).toBeVisible();
  // The panel's switch is the same setting.
  await page.locator("article.tile a.tile__link").first().click();
  const panel = page.getByTestId("detail-panel");
  await expect(panel.getByTestId("practice-switch")).toHaveAttribute("aria-checked", "false");
  await expect(panel.getByTestId("card-why")).toBeVisible();
  await panel.getByTestId("practice-switch").click();
  await expect(panel.getByTestId("card-why")).toBeHidden();
  await expect(panel.getByTestId("why-bar")).toBeVisible();
  await page.goto("/days/2024-07-16");
  await expect(page.getByTestId("practice-switch")).toHaveAttribute("aria-checked", "true");
  await expect(page.getByTestId("cause-line").first()).toBeHidden();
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
