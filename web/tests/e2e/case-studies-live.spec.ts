import { expect, test, type Page } from "@playwright/test";
import { openCases } from "./folds";
import AxeBuilder from "@axe-core/playwright";
import { A11Y_TAGS } from "./a11y";
import { settled } from "./settled";

// Researched causes in live mode, against tests/e2e/mock-supabase.mjs: the
// page reads case_studies with the reader's session and only the allowed
// columns (the mock refuses model, usage and cost). A read that fails, as it
// does here for ACN, shows every case as not researched and none of the text.

async function expectNoA11yViolations(page: Page) {
  await settled(page);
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

const chosen = (page: Page) => page.getByTestId("past-cases").getByTestId("case-detail").filter({ visible: true });

test("each case shows the state its research is in, read with the reader's session", async ({ page }) => {
  await signIn(page, "/days/2024-05-07?card=size-cper&case=CPER-2024-02-23");
  const states = page.getByTestId("past-cases").getByTestId("case-cause");
  const all = await states.evaluateAll((els) => els.map((e) => [e.closest("[data-case]")!.getAttribute("data-case"), e.getAttribute("data-state")]));
  expect(Object.fromEntries(all)).toEqual({
    "CPER-2016-05-09": "none",
    "CPER-2024-02-23": "researched",
    "CPER-2023-12-19": "researched",
    "CPER-2018-03-29": "withdrawn",
    "CPER-2024-04-26": "researched",
    "CPER-2019-09-23": "failed",
  });
  await expect(chosen(page).getByTestId("reported")).toContainText("Copper futures fell after a group of smelters");
  await expect(page.getByText(/must never appear/)).toHaveCount(0);
  await expectNoA11yViolations(page);
});

test("when the read fails, every case says not researched yet and shows no research", async ({ page }) => {
  await signIn(page, "/days/2024-10-11?card=size-acn");
  const states = page.getByTestId("past-cases").getByTestId("case-cause");
  await expect(states).toHaveCount(6);
  for (const s of await states.all()) await expect(s).toHaveAttribute("data-state", "none");
  await openCases(page);
  await expect(chosen(page).getByTestId("case-cause")).toHaveText("Not researched yet.");
});

test("before brief_retimes exists the card opens as it always has, with no error", async ({ page }) => {
  // The stand-in has no brief_retimes route: it answers 404, as PostgREST does for a missing table.
  await signIn(page, "/days/2024-10-11?card=streak-pep-200d");
  const panel = page.getByTestId("detail-panel");
  await expect(panel.getByTestId("card-numbers")).toBeVisible();
  await expect(panel.getByTestId("card-retime")).toHaveCount(0);
  await expect(panel.getByTestId("card-retime-fit")).toHaveCount(0);
  await expect(page.getByText(/brief_retimes|went wrong|could not load/i)).toHaveCount(0);
});
