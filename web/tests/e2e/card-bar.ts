import { type Page } from "@playwright/test";

/** Larger text, as a reader's browser setting makes it: every rem grows. */
export const largeText = (page: Page) => page.addStyleTag({ content: "html { font-size: 200%; }" });
