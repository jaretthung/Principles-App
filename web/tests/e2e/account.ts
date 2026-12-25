import type { Page } from "@playwright/test";

/**
 * The account line the reader can see: in the header on a wide screen, at the page's foot on a phone. Both are in the
 * page; exactly one is shown at any width.
 */
export const accountLine = (page: Page) => page.getByTestId(/^account(-footer)?$/).filter({ visible: true });
