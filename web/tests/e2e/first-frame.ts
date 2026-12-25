import type { Browser } from "@playwright/test";

/** Long enough to call a page blank: when WebKit drew one at all it was within 0.4 s (measured, 2026-12-25). */
const BLANK_AFTER_MS = 2000;

export type Look = { url: string; width: number; height: number; baseURL: string; userAgent?: string; css?: (sheet: string) => string };

/**
 * Whether a page draws anything while its code is still on the way: its scripts are held for good, and the page says
 * itself when its first frame comes. The test asks it nothing: a question can wake it.
 */
export async function firstFrame(browser: Browser, look: Look): Promise<"drawn" | "blank"> {
  const c = await browser.newContext({ baseURL: look.baseURL, userAgent: look.userAgent, viewport: { width: look.width, height: look.height } });
  try {
    const page = await c.newPage();
    let held = 0;
    let frame!: () => void;
    const drawn = new Promise<void>((r) => (frame = r));
    page.on("console", (m) => { if (m.text() === "first frame") frame(); });
    await page.addInitScript(() => requestAnimationFrame(() => console.log("first frame")));
    await page.route(/\/_next\/static\/chunks\/.+\.js(\?|$)/, () => void held++);
    const { css } = look;
    if (css) await page.route(/\/_next\/static\/.+\.css(\?|$)/, async (r) => {
      const response = await r.fetch();
      await r.fulfill({ response, body: css(await response.text()) });
    });
    await page.goto(look.url, { waitUntil: "commit" });
    const seen = await Promise.race([drawn.then(() => "drawn" as const), new Promise<"blank">((r) => setTimeout(() => r("blank"), BLANK_AFTER_MS))]);
    if (held === 0) throw new Error("firstFrame: no script was held, so this says nothing about a page whose code is late");
    return seen;
  } finally {
    await c.close();
  }
}
