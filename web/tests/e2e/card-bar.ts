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

/** Larger text, as a reader's browser setting makes it: every rem grows. */
export const largeText = (page: Page, percent = 200) => page.addStyleTag({ content: `html { font-size: ${percent}%; }` });

/** Tab through the whole panel and back: whatever takes the focus is never under the bar. */
export async function focusClearOfBar(page: Page, label: string) {
  for (const key of ["Tab", "Shift+Tab"]) {
    const seen = new Set<number>();
    for (let i = 0; i < 200; i++) {
      await page.keyboard.press(key);
      const at = await page.evaluate((sel) => {
        const d = document.querySelector(sel)!, a = document.activeElement, bar = d.querySelector('[data-testid="why-bar"]')!;
        if (!a || !d.contains(a)) return null;
        const x = a.getBoundingClientRect(), b = bar.getBoundingClientRect();
        const covered = bar.contains(a) || a.contains(bar) || x.height === 0 ? 0 : Math.max(0, Math.min(x.bottom, b.bottom) - Math.max(x.top, b.top));
        return { i: [...d.querySelectorAll("*")].indexOf(a), what: a.outerHTML.slice(0, 120), covered };
      }, PANEL);
      if (!at || seen.has(at.i)) break;
      seen.add(at.i);
      expect(at.covered, `${label}, ${key}: ${at.what}`).toBe(0);
    }
    expect(seen.size, `${label}, ${key}`).toBeGreaterThan(3);
  }
}
