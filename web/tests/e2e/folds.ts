import { expect, type Page } from "@playwright/test";

/** Opens the past cases' fold as a reader does, by its line. It needs none of the page's code. */
export async function openCases(page: Page) {
  const fold = page.getByTestId("past-cases-fold");
  await expect(fold).not.toHaveAttribute("open", "");
  await fold.locator("> summary").click();
  await expect(fold).toHaveAttribute("open", "");
}
