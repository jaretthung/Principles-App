/**
 * Where a panel was scrolled to when the reader left it by a link in it, for the browser's Back and Forward. The browser
 * puts a page's own scroll back, but a panel scrolls by itself (components/DetailPanel.tsx), and no engine puts that back:
 * whoever followed a source from the foot of a card came back to its top.
 *
 * Four numbers, on the history entry itself (history.state, beside the panel's depth): so they last over a page load, are
 * that one entry's, and go with the tab. Nothing is sent, and nothing says what was read.
 *
 * Limits. With a fold the reader had left open, another text size or a turned phone the panel has another length or width,
 * and the number would be some other place: it opens at its top, as an address always does. Leaving by the browser's own
 * Back or Forward writes nothing: the panel is found where it was last left by a link, or at its top.
 */
const KEY = "panelPlace";
export interface Place {
  top: number;
  /** The panel's whole length and the window's width then: at any other the same number is another place. */
  length: number;
  width: number;
  /** The link the reader left by, counted among the panel's links. */
  link: number;
}

/** How long a panel may take to reach its length: an explanation is opened again only once the page's code has run. */
export const PLACE_LIMIT_MS = 1000;

export function placeIn(state: unknown): Place | null {
  const p = (state as Record<string, unknown> | null | undefined)?.[KEY] as Partial<Place> | undefined;
  const whole = p && [p.top, p.length, p.width, p.link].every((n) => typeof n === "number" && Number.isFinite(n));
  return whole && p.top! > 0 ? (p as Place) : null;
}

export const fits = (p: Place, now: { length: number; width: number }): boolean =>
  now.width === p.width && Math.abs(now.length - p.length) <= 1;

const linksOf = (sheet: Element) => [...sheet.querySelectorAll<HTMLAnchorElement>("a[href]")];

/** The panel's link that a click leaves it by, in this tab; null for a click that does anything else. */
function leftBy(e: MouseEvent): HTMLAnchorElement | null {
  if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return null;
  const a = (e.target as Element | null)?.closest?.<HTMLAnchorElement>("dialog.detail a[href]");
  // Close, and a link to the page behind the panel, go back over this entry. A place in the panel is not a way out.
  if (!a || (a.target && a.target !== "_self") || a.closest("[data-close-to], .detail__close")) return null;
  return a.hash && a.href.split("#")[0] === location.href.split("#")[0] ? null : a;
}

/** Whether the entry on screen was come back to. A reload keeps an entry's state too, and starts at the top. */
let back = false;
/** The reader's Back or Forward within the page: told by the one listener that knows Close's own step from theirs (components/PanelPassing.tsx). */
export function cameBack() { back = true; }

/** Hears the clicks that leave a panel, from before React takes the page over (instrumentation-client.ts). */
export function hearPanelLeft() {
  back = (performance.getEntriesByType("navigation")[0] as PerformanceNavigationTiming | undefined)?.type === "back_forward";
  // Capture phase: the entry is written before the link pushes the next one.
  document.addEventListener("click", (e) => {
    const a = leftBy(e), sheet = a?.closest("dialog");
    if (!a || !sheet) return;
    const place: Place = { top: Math.round(sheet.scrollTop), length: sheet.scrollHeight, width: innerWidth, link: linksOf(sheet).indexOf(a) };
    // Next keeps its own page on the entry, and lib/panel-history.ts the panel's depth: both stay.
    history.replaceState({ ...(history.state as object | null ?? {}), [KEY]: place }, "");
  }, true);
}

/** The place to put the panel on screen back to: its entry's, come back to by Back or Forward. An address with a place in it keeps its own. */
export const placeHere = (returned = back): Place | null => (returned && !location.hash ? placeIn(history.state) : null);

/** What the reader does first ends the waiting for good: the panel never moves under a hand. */
const HANDS = ["wheel", "touchstart", "pointerdown", "keydown"] as const;

/**
 * Brings what the reader is to see into view: at once, and once more when the browser is through with the focus given just
 * before. WebKit has a scroll queued to whatever holds the focus then, preventScroll or not. Whoever has begun to scroll,
 * press or type is left alone. Returns what stops it.
 */
export function bringIntoView(show: () => void): () => void {
  const stop = () => {
    clearTimeout(later);
    for (const t of HANDS) window.removeEventListener(t, stop, true);
  };
  const later = setTimeout(() => { stop(); show(); }, 0);
  for (const t of HANDS) window.addEventListener(t, stop, { capture: true, passive: true });
  show();
  return stop;
}

/**
 * Puts a panel back to a place: at once when it has the length it had, else as soon as it does, within the limit; else
 * never. The link the reader left by takes the focus, so the keyboard goes on from what is on screen; the heading does
 * should that link be gone. Returns what stops it.
 */
export function putBack(sheet: HTMLElement, place: Place, heading: () => HTMLElement | null): () => void {
  const until = performance.now() + PLACE_LIMIT_MS;
  let frame = 0;
  let later: ReturnType<typeof setTimeout> | undefined;
  const stop = () => {
    cancelAnimationFrame(frame);
    clearTimeout(later);
    for (const t of HANDS) window.removeEventListener(t, stop, true);
  };
  const look = () => {
    if (!fits(place, { length: sheet.scrollHeight, width: innerWidth })) {
      if (performance.now() > until) stop();
      else frame = requestAnimationFrame(look);
      return;
    }
    sheet.scrollTo({ top: place.top, behavior: "instant" });
    // Not at once: WebKit has a scroll queued to whatever holds the focus when that runs (components/DetailPanel.tsx).
    const given = document.activeElement;
    later = setTimeout(() => {
      stop();
      const a = linksOf(sheet)[place.link];
      if (document.activeElement === given) (a?.checkVisibility() ? a : heading())?.focus({ preventScroll: true });
    }, 0);
  };
  for (const t of HANDS) window.addEventListener(t, stop, { capture: true, passive: true });
  look();
  return stop;
}
