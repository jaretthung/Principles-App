import type { Page } from "@playwright/test";

/**
 * Practice mode is on by default (lib/hide-why.ts), so a card's explanation and
 * the day's cause wait for a call. Tests about that explanation's own content
 * read it as a reader who has switched practice mode off: set before the page's
 * head script runs, on every page the test visits.
 */
export async function practiceOff(page: Page) {
  await page.addInitScript(() => {
    try { localStorage.setItem("mca.hideWhy", "0"); } catch { /* storage blocked: practice stays on */ }
  });
}
