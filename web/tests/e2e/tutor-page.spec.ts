import { expect, test } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { A11Y_TAGS } from "./a11y";

// The fixtures copy has no database and no key: the tutor says it isn't available here, and offers nothing.
test("on the fixtures copy, /tutor says the tutor isn't available here, and passes axe", async ({ page }) => {
  const res = await page.goto("/tutor");
  expect(res?.status()).toBe(200);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Tutor");
  await expect(page.getByTestId("tutor")).toHaveAttribute("data-state", "not_here");
  await expect(page.getByTestId("tutor-unavailable")).toHaveText("The tutor isn’t available here.");
  await expect(page.getByRole("textbox")).toHaveCount(0);
  await expect(page).toHaveTitle(/Tutor/);
  const { violations } = await new AxeBuilder({ page }).withTags(A11Y_TAGS).analyze();
  expect(violations).toEqual([]);
});
