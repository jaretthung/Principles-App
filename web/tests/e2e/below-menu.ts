import { expect, type Locator } from "@playwright/test";

/** How far below the bottom of the day's pinned section menu a part of the page starts, in pixels: under 0 the menu covers it. */
const below = (part: Locator) => part.evaluate((e) => new Promise<number>((done) => requestAnimationFrame(() => requestAnimationFrame(() =>
  done(e.getBoundingClientRect().top - document.querySelector('[data-testid="section-nav"]')!.getBoundingClientRect().bottom)))));

/** A jump on the day's page lands clear of the menu, and close under it. */
export async function landsBelowMenu(part: Locator) {
  await expect.poll(async () => { const y = await below(part); return y >= 0 && y <= 24 ? "just below the menu" : `${Math.round(y)} px from the menu's bottom`; }).toBe("just below the menu");
}
