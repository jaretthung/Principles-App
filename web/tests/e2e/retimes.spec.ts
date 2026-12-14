import { expect, test, type Page } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { A11Y_TAGS } from "./a11y";

// Cards timed again later (brief_retimes), from fixtures/brief-retimes.json:
// on 2024-10-11, PEP was retimed against the day's pack, MA's bars never came,
// and INTC has a row for an older pack, which must never show.

async function expectNoA11yViolations(page: Page) {
  await page.evaluate(() => Promise.all(document.getAnimations().map((a) => a.finished)));
  const results = await new AxeBuilder({ page }).withTags(A11Y_TAGS).analyze();
  expect(results.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`)).toEqual([]);
}

test("a retimed card shows the later timing beside the move, and the cause check with the explanation", async ({ page }) => {
  await page.goto("/days/2024-10-11?card=streak-pep-200d");
  const panel = page.getByTestId("detail-panel");
  const note = panel.getByTestId("card-numbers").getByTestId("card-retime");
  await expect(note).toHaveText(
    "Timed later, from bars published after the brief, on Oct 12, 2024, 7:02 a.m. ET. Half the move was in place by 11:05 a.m. ET, later in the morning.",
    { useInnerText: true },
  );
  // In practice mode the cause check waits with the rest of the why; the later timing is part of the move, so it stays.
  await expect(panel.getByTestId("card-retime-fit")).toBeHidden();
  await panel.getByTestId("why-show").click();
  await expect(panel.getByTestId("why-gate").getByTestId("card-retime-fit")).toContainText("Checked again with the new timing: the brief’s cause fits this timing");
  await expect(note).toBeVisible();
  await expectNoA11yViolations(page);
});

test("a card whose bars never came says so; a row for another pack shows nothing", async ({ page }) => {
  await page.goto("/days/2024-10-11?card=size-ma");
  await expect(page.getByTestId("detail-panel").getByTestId("card-retime")).toHaveText(
    "Intraday bars for this move were still not available two trading days later, so its timing could not be checked. MA: no 5-minute bars stored.",
  );
  await expect(page.getByTestId("card-retime-fit")).toHaveCount(0);

  await page.goto("/days/2024-10-11?card=size-intc");
  await expect(page.getByTestId("detail-panel").getByTestId("card-numbers")).toBeVisible();
  await expect(page.getByTestId("card-retime")).toHaveCount(0);
  await expect(page.getByText(/must never appear/)).toHaveCount(0);

  // The tiles are unchanged: the note is the panel's.
  await page.goto("/days/2024-10-11");
  await expect(page.getByTestId("card-retime")).toHaveCount(0);
});
