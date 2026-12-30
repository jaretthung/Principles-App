import { expect, type Page } from "@playwright/test";

// What a reader on a phone meets at the foot of an open card in practice mode: components/WhyGate.tsx's pinned bar.
// Read by card-bar.spec.ts (one button) and calls-live.spec.ts (a reader who can record a call: two).

const PANEL = '[data-testid="detail-panel"]';

/** The bar as drawn: how much it covers, and whether its buttons are whole. */
export const barOf = (page: Page) => page.locator(PANEL).evaluate((d) => {
  const bar = d.querySelector('[data-testid="why-bar"]')!, box = bar.getBoundingClientRect();
  const buttons = [...bar.querySelectorAll("button")].map((b) => {
    const r = b.getBoundingClientRect(), words = document.createRange();
    words.selectNodeContents(b);
    const w = words.getBoundingClientRect();
    return {
      name: b.textContent!.trim(),
      // Its words inside it, it inside the bar, the bar inside the screen; a thumb's target.
      whole: w.left >= r.left && w.right <= r.right && w.top >= r.top && w.bottom <= r.bottom
        && r.left >= box.left && r.right <= box.right && box.left >= 0 && box.right <= innerWidth && box.bottom <= innerHeight + 1,
      thumb: r.width >= 44 && r.height >= 44,
      px: parseFloat(getComputedStyle(b).fontSize),
    };
  });
  return { height: box.height, rows: new Set([...bar.querySelectorAll("button")].map((b) => Math.round(b.getBoundingClientRect().top))).size, buttons, sideways: d.scrollWidth - d.clientWidth };
});

/**
 * Larger text: every rem grows. On a phone that is what the browser's own text size setting does. On a wide window it is
 * not: the setting also moves the widths in our @media rules, which this leaves alone (large-text.spec.ts has a test
 * that uses the setting itself).
 */
export const largeText = (page: Page, percent = 200) => page.addStyleTag({ content: `html { font-size: ${percent}%; }` });

/** Close stays at the head of the sheet while the card scrolls. At the card's top, middle and foot: is its centre, and a point near each corner, free of the bar? */
export const closeFree = (page: Page) => page.locator(PANEL).evaluate((d) => [0, 0.5, 1].map((part) => {
  d.scrollTop = (d.scrollHeight - d.clientHeight) * part;
  const close = d.querySelector('[data-testid="detail-close"]')!, r = close.getBoundingClientRect();
  return [[0.5, 0.5], [0.1, 0.1], [0.9, 0.1], [0.1, 0.9], [0.9, 0.9]].every(([x, y]) => close.contains(document.elementFromPoint(r.left + r.width * x!, r.top + r.height * y!)));
}));

/**
 * Tab through the whole panel and back: whatever takes the focus is wholly in view, and never under the bar. Safari's engine
 * queues the scroll that follows a focus, so the place a control ends at is waited for; one that never comes clear fails.
 */
export async function focusClearOfBar(page: Page, label: string) {
  const read = () => page.evaluate((sel) => {
    const d = document.querySelector(sel)!, a = document.activeElement, bar = d.querySelector('[data-testid="why-bar"]')!;
    if (!a || !d.contains(a)) return null;
    const x = a.getBoundingClientRect(), b = bar.getBoundingClientRect(), s = d.getBoundingClientRect();
    const free = bar.contains(a) || a.contains(bar) || x.height === 0;
    return {
      i: [...d.querySelectorAll("*")].indexOf(a), what: a.outerHTML.slice(0, 120),
      covered: free ? 0 : Math.max(0, Math.min(x.bottom, b.bottom) - Math.max(x.top, b.top)),
      seen: free || (x.top >= s.top - 1 && x.bottom <= s.bottom + 1),
    };
  }, PANEL);
  for (const key of ["Tab", "Shift+Tab"]) {
    const seen = new Set<number>();
    for (let i = 0; i < 200; i++) {
      await page.keyboard.press(key);
      const at = await read();
      if (!at || seen.has(at.i)) break;
      seen.add(at.i);
      await expect.poll(async () => { const now = await read(); return { covered: now?.covered, seen: now?.seen }; }, { message: `${label}, ${key}: ${at.what}`, timeout: 2000 })
        .toEqual({ covered: 0, seen: true });
    }
    expect(seen.size, `${label}, ${key}`).toBeGreaterThan(3);
  }
}
