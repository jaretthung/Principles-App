import { expect, test, type Page } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { A11Y_TAGS } from "./a11y";

// Live mode, against tests/e2e/mock-supabase.mjs, before migration 1400: the
// stand-in has no library_versions, library_board or industry_board route and
// answers 404, as PostgREST does for a missing table. Each page says it isn't
// available, and nothing else breaks.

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
  await expect(page).toHaveURL(new RegExp(`${from.replace(/[?]/g, "\\?")}$`));
}

test("before the boards exist, each page says it isn't available, with no error", async ({ page }) => {
  await signIn(page, "/principles");
  await expect(page.getByTestId("library-unavailable")).toHaveText("The principles library isn’t available right now.");
  await expect(page.getByText(/library_versions|library_board|went wrong|PGRST|schema cache/i)).toHaveCount(0);
  await expectNoA11yViolations(page);

  await page.getByRole("navigation", { name: "Pages" }).getByRole("link", { name: "Industries" }).click();
  await expect(page).toHaveURL(/\/industries$/);
  await expect(page.getByTestId("industries-unavailable")).toHaveText("Tonight’s board isn’t available.");
  await expect(page.getByText(/industry_board|went wrong|PGRST|schema cache/i)).toHaveCount(0);
  await expectNoA11yViolations(page);

  // The rest of the site is untouched.
  await page.goto("/days");
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
});

test("a claim's URL before the library exists is the same quiet page", async ({ page }) => {
  await signIn(page, "/principles?claim=claims_up_2y_down");
  await expect(page.getByTestId("library-unavailable")).toBeVisible();
  await expect(page.getByTestId("detail-panel")).toHaveCount(0);
});
