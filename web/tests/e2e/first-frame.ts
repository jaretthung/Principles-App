import type { Browser } from "@playwright/test";

/** Long enough to call a page blank: when WebKit drew one at all it was within 0.4 s (measured, 2026-12-25). */
const BLANK_AFTER_MS = 2000;

export type Look = { url: string; width: number; height: number; baseURL: string; userAgent?: string; css?: (sheet: string) => string;
  /** "never": the site's font is asked for and never answered. "asked for late": it comes at once, but only the
      stylesheet asks for it, as when a browser misses the preload in the page's Link header. */
  font?: "never" | "asked for late" };

/**
 * Whether a page draws anything while its code is still on the way: its scripts are held for good, and the page says
 * itself when its first frame comes. The test asks it nothing: a question can wake it.
 */
export async function firstFrame(browser: Browser, look: Look): Promise<"drawn" | "blank"> {
  const c = await browser.newContext({ baseURL: look.baseURL, userAgent: look.userAgent, viewport: { width: look.width, height: look.height } });
  try {
    const page = await c.newPage();
    let frame!: () => void, script!: () => void, font!: () => void;
    const drawn = new Promise<void>((r) => (frame = r));
    const held = new Promise<void>((r) => (script = r));
    const fontLate = new Promise<void>((r) => (font = r));
    const within = <T, U>(p: Promise<T>, late: U) => Promise.race([p, new Promise<U>((r) => setTimeout(() => r(late), BLANK_AFTER_MS))]);
    page.on("console", (m) => { if (m.text() === "first frame") frame(); });
    await page.addInitScript(() => requestAnimationFrame(() => console.log("first frame")));
    await page.route(/\/_next\/static\/chunks\/.+\.js(\?|$)/, () => script());
    const { css } = look;
    if (css) await page.route(/\/_next\/static\/.+\.css(\?|$)/, async (r) => {
      const response = await r.fetch();
      await r.fulfill({ response, body: css(await response.text()) });
    });
    if (look.font === "never") await page.route(/\.woff2(\?|$)/, () => font());
    if (look.font === "asked for late") await page.route((u) => u.pathname + u.search === look.url, async (r) => {
      const response = await r.fetch();
      const { link = "", ...headers } = response.headers();
      const kept = link.split(/,\s*(?=<)/).filter((l) => !/as="?font/.test(l));
      if (/as="?font/.test(link)) font();
      await r.fulfill({ response, headers: kept.length ? { ...headers, link: kept.join(", ") } : headers });
    });
    await page.goto(look.url, { waitUntil: "commit" });
    const seen = await within(drawn.then(() => "drawn" as const), "blank" as const);
    // The two reach the test on ways of their own: on a busy machine the frame was heard of up to 16 ms before the script.
    if (!(await within(held.then(() => true), false))) throw new Error("firstFrame: no script was held, so this says nothing about a page whose code is late");
    if (look.font && !(await within(fontLate.then(() => true), false))) throw new Error(`firstFrame: no font was "${look.font}", so this says nothing about a page whose font is late`);
    return seen;
  } finally {
    await c.close();
  }
}
