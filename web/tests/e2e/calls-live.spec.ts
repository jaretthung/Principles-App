import { expect, test, type Page } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { A11Y_TAGS } from "./a11y";
import { holdScripts } from "./hold-scripts";

// "Your call" in live mode, against tests/e2e/mock-supabase.mjs: the call is
// written through the Server Action with the reader's session, and the
// database's answer, yes or no, is shown as it is.

async function expectNoA11yViolations(page: Page) {
  await page.evaluate(() => Promise.all(document.getAnimations().map((a) => a.finished)));
  const results = await new AxeBuilder({ page }).withTags(A11Y_TAGS).analyze();
  expect(results.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`)).toEqual([]);
}

async function signIn(page: Page, from: string) {
  await page.goto(from);
  await page.getByLabel("Email address").fill("owner@example.com");
  await page.getByRole("button", { name: "Email me a code" }).click();
  await page.getByLabel("Six-digit code").fill("246810");
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByTestId("detail-panel")).toBeVisible();
}

test("a call is recorded, said back in words, and listed under Your calls", async ({ page }) => {
  await signIn(page, "/days/2024-10-11?card=size-acn");
  const call = page.getByTestId("your-call");
  await expect(call.getByTestId("call-disabled")).toHaveCount(0);

  // Nothing chosen: the form says what is missing, and nothing is sent.
  await call.getByRole("button", { name: "Record my call" }).click();
  await expect(call.getByText("Choose up, down, over or under.")).toBeVisible();
  await expect(call.getByText(/Write the reason in a line/)).toBeVisible();

  await call.getByRole("radio", { name: "Beats a benchmark" }).check();
  await expect(call.getByLabel("Benchmark", { exact: true })).toHaveValue("SPY");
  await call.getByRole("radio", { name: "20 sessions" }).check();
  await call.getByLabel("Reason, in a line").fill("Results beat and the sector is strong");
  await call.getByRole("button", { name: "Record my call" }).click();
  await expect(call.getByTestId("call-status")).toContainText("Recorded: ACN to beat SPY over 20 sessions. It starts at the next market close.");
  await expectNoA11yViolations(page);

  await call.getByRole("link", { name: "See your calls" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Your calls" })).toBeVisible();
  // A client-side navigation commits the title a frame after the page; wait before axe.
  await expect(page).toHaveTitle("Your calls | Market Close Analyst");
  const rows = page.getByTestId("call-row");
  await expect(rows.filter({ hasText: "ACN to beat SPY over 20 sessions" }).first()).toContainText("Not started yet");
  await expect(rows.filter({ hasText: "SMH to beat SPY over 5 sessions" })).toContainText("Hit, +1.84 pts vs SPY");
  await expect(rows.filter({ hasText: "TLT down over 20 sessions" })).toContainText("Waiting for the close");
  // The record by horizon: the count always, no rate below ten scored calls.
  const record = page.getByTestId("running-record");
  await expect(record.locator('tr[data-horizon="5"]')).toContainText("1 scored so far");
  await expect(record.locator('tr[data-horizon="20"]')).toContainText("0 scored so far");
  await expect(record).not.toContainText("%)");
  // Hiding the explanation is a choice in this browser, not proof: the record says so.
  await expect(page.getByTestId("record-caveat")).toHaveText("The record doesn’t show whether you had read a card’s explanation before you made the call.");
  await expectNoA11yViolations(page);
});

test("with the explanation held back, recording a call opens that card's own, and only that card's", async ({ page }) => {
  await signIn(page, "/days/2024-10-11?card=size-acn");
  const panel = page.getByTestId("detail-panel");
  // Practice mode is on at first, and a call can be recorded here, so the bar offers both.
  await expect(panel.getByTestId("cause-candidates")).toBeHidden();
  await expect(panel.getByTestId("why-bar")).toHaveAttribute("data-bar", "record");
  // The owner can record a call, so here the top line offers one.
  await expect(page.getByTestId("practice-on")).toHaveText("Practice mode is on: causes stay hidden until you make a call or choose to show them.", { useInnerText: true });
  await panel.getByTestId("why-record").click();
  await expect(panel.getByTestId("your-call").getByRole("radio", { name: "Up" })).toBeFocused();
  const call = panel.getByTestId("your-call");
  // The confirmation is a live status region from the start, so it is announced although focus moves on.
  await expect(call.getByTestId("call-status")).toHaveAttribute("role", "status");
  await expect(call.getByTestId("call-status")).toBeEmpty();
  await call.getByRole("radio", { name: "Up" }).check();
  await call.getByLabel("Reason, in a line").fill("Momentum");
  await call.getByRole("button", { name: "Record my call" }).click();
  await expect(call.getByRole("status")).toContainText("Recorded: ACN up over 5 sessions.");
  await expect(panel.getByRole("heading", { level: 3, name: "Why it moved" })).toBeFocused();
  await expectNoA11yViolations(page);
  await expect(panel.getByTestId("cause-candidates")).toBeVisible();
  // Only this card opens: the day's story waits until every card is open or it is shown (practice-coverage.spec.ts).
  expect(JSON.parse((await page.evaluate(() => localStorage.getItem("mca.revealed"))) ?? "{}")["2024-10-11"]).toEqual(["size-acn"]);
  await page.keyboard.press("Escape");
  await expect(page.locator("#card-size-acn").getByTestId("cause-line")).toBeVisible();
  await expect(page.locator("article.tile").nth(1).getByTestId("cause-line")).toBeHidden();
});

test("the database's refusal is shown plainly, in its own words too", async ({ page }) => {
  await signIn(page, "/days/2024-10-11?card=size-acn");
  const call = page.getByTestId("your-call");
  await call.getByRole("radio", { name: "Down" }).check();
  await call.getByLabel("Reason, in a line").fill("Signed in, but not the owner");
  await call.getByRole("button", { name: "Record my call" }).click();
  const alert = call.getByRole("alert");
  await expect(alert).toContainText("The database refused this call: only the owner’s account can record calls.");
  await expect(alert).toContainText('new row violates row-level security policy for table "market_views"');
});

test("typing begun before the page's code runs goes on into the same field after it runs", async ({ page }) => {
  // A reader on a slow phone opens a card's address and starts the reason before the page's code has run. When it
  // runs, the sheet becomes a modal dialog (components/DetailPanel.tsx): the focus must stay in the field, and what
  // was typed must stay, so no keystroke is lost. The page's code is held (./hold-scripts.ts) so this happens every time.
  await signIn(page, "/days/2024-10-11?card=size-acn");
  const release = await holdScripts(page);
  await page.goto("/days/2024-10-11?card=size-acn", { waitUntil: "commit" });
  const reason = page.getByTestId("your-call").getByLabel("Reason, in a line");
  await reason.click();
  await page.keyboard.type("Results beat");
  await expect(page.locator("dialog.detail:modal")).toHaveCount(0); // the page's code has not run

  await release();
  await expect(page.locator("dialog.detail:modal")).toHaveCount(1);
  await expect(reason).toBeFocused();
  await page.keyboard.type(" and the sector is strong");
  await expect(reason).toHaveValue("Results beat and the sector is strong");
});
