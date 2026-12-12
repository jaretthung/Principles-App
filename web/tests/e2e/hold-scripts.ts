import type { Page } from "@playwright/test";

/**
 * Holds the page's own code (its script chunks) until the test lets it go, so a test can act on the server-drawn page
 * before hydration (as a reader on a slow phone can) and then let the code run, with no dependence on timing.
 * Call before page.goto; go with waitUntil "commit", since the held scripts are what the page waits on.
 */
export async function holdScripts(page: Page): Promise<() => Promise<void>> {
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  let held = 0;
  await page.route(/\/_next\/static\/chunks\/.+\.js(\?|$)/, async (route) => {
    held++;
    await gate;
    await route.continue();
  });
  return async () => {
    // Proof the hold held: the page asked for its code and got none until now.
    if (held === 0) throw new Error("holdScripts: no script was held, so nothing here ran before the page's code");
    release();
  };
}
