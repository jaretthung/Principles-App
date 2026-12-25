import { expect, test, type Page } from "@playwright/test";
import { caveatOf } from "@/lib/glossary";
import { CAVEATS, type CaveatView } from "../caveats";
import { practiceOff } from "./practice";

// A caveat about how far a figure can be trusted is never popover-only (the planner's rule): on each view in
// tests/caveats.ts it is visible as the page stands, no popover opened. innerText, not textContent, so text a closed
// popover or a hidden element holds does not count. Runs at 1280, at 320 and in dark.

async function open(page: Page, v: CaveatView) {
  // A principle's figures and their caveats wait together in practice mode (principles-practice.spec.ts).
  if (v.url.startsWith("/principles")) await practiceOff(page);
  await page.goto(v.url);
  if (v.card) await page.locator(v.card).click();
  const scope = page.getByTestId(v.scope).first();
  await expect(scope).toBeAttached();
  // Below 48rem the industries table and its key are folded: open the fold, as a reader would (it is not a popover).
  const fold = scope.getByText("Show the table for every fund");
  if (await fold.isVisible()) await fold.click();
  await expect(scope).toBeVisible();
  await expect(page.locator(":popover-open")).toHaveCount(0);
  return scope;
}

for (const [id, c] of Object.entries(CAVEATS)) {
  for (const v of c.views) {
    test(`${id}: its caveat is visible on ${v.url}, no popover opened`, async ({ page }) => {
      const scope = await open(page, v);
      await expect(scope).toContainText(caveatOf(id), { useInnerText: true });
      // Visible, not merely present in the text: the element holding it is on screen once scrolled to. (The term's
      // closed popover holds the same sentence in its read, so only a visible match counts.)
      const line = scope.locator("p, li").filter({ hasText: caveatOf(id) }).filter({ visible: true }).first();
      await line.scrollIntoViewIfNeeded();
      await expect(line).toBeVisible();
    });
  }
  for (const v of c.stored ?? []) {
    test(`${id}: on ${v.url} the stored note says it, so the caveat is not said twice`, async ({ page }) => {
      const scope = await open(page, v);
      await expect(scope.getByTestId(v.note)).toBeVisible();
      expect(await scope.evaluate((e) => (e as HTMLElement).innerText)).not.toContain(caveatOf(id));
    });
  }
}

test("a card reached by a click carries its flag caveat; closed, the day shows no card's caveat line", async ({ page }) => {
  await page.goto("/days/2023-12-19");
  await page.locator("#card-own-way-smh a.tile__link").click();
  const panel = page.getByTestId("detail-panel");
  await expect(panel.getByTestId("flag-caveat")).toHaveText(caveatOf("flag"));
  await page.getByTestId("detail-close").click();
  await expect(page).toHaveURL(/\/days\/2023-12-19$/);
  await expect(page.getByTestId("flag-caveat")).toBeHidden();
});

// Chance needs no caveat of its own (the planner's ruling) on one condition, pinned here: every view that prints a
// count of flags or the number chance would produce also shows, as it stands, what chance alone produces.
for (const url of ["/days", "/days/2023-12-19"]) {
  test(`chance: ${url} prints flags against chance, and says what chance alone produces`, async ({ page }) => {
    await page.goto(url);
    const main = page.locator("main");
    await expect(main).toContainText(/chance/, { useInnerText: true });
    await expect(main).toContainText(/chance alone/i, { useInnerText: true });
  });
}
