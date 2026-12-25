/**
 * How deep in panels the history entry on screen is: 0 for the page without a panel (or a panel reached from
 * outside: a shared link, a fresh load), 1 for a panel opened from the page, 2 for one opened from that panel (a card's
 * Next), and so on. Closing goes back that many entries, so Back after closing never reopens a panel.
 *
 * The depth is kept on the history entry itself (history.state), so it is right after the browser's Back and Forward
 * too: open a card, Next, Back, Close lands on the day, not before it. Next.js keeps other keys on the entries it
 * pushes for us only when told to, so each new entry is stamped once its URL is on screen (settle).
 *
 * The entry at depth 0 is not always the day without a panel: a card's own address loaded fresh is depth 0 with its
 * panel open. Going back n from there would land on that card, so each entry also keeps whether its chain began on a
 * panel (ROOT), and Close then goes back n and replaces that first entry with the day (closeRoot, closeOver).
 *
 * The count belongs to the page that keeps it (PanelLinks): when that page goes (a link out of a panel to a page
 * without panels), the count goes with it, and the next page that keeps one starts afresh from its entry's own stamp.
 */
const KEY = "panelDepth";
const ROOT = "panelRootOpen";
const entry = () => history.state as Record<string, unknown> | null;
const stored = (): number | null => {
  const d = entry()?.[KEY];
  return typeof d === "number" && d >= 0 ? d : null;
};

let started = false;
let current = 0;
let rootOpen = false;
let pending: number | null = null;
let traversed = false;
/** Close's step over the first card's entry, from the moment it is asked for: what to do once there. */
let over: (() => void) | null = null;
let overEnds: ReturnType<typeof setTimeout> | undefined;
/** The browser takes the step within milliseconds. Should it ever not, the next Back has to be the reader's again. */
export const OVER_LIMIT_MS = 2000;
const endOver = () => { over = null; clearTimeout(overEnds); };

export const panelHistory = {
  /** A panel link was followed from here: the entry it pushes is one deeper. */
  opened() { pending = current + 1; },
  /**
   * The browser moved through its history (Back, Forward): the entry it lands on says its own depth, once its URL is on
   * screen (settle). Forward from the entry Close has just stepped onto brings back the URL that never left the screen,
   * so there is nothing to settle: that depth is taken here.
   */
  traversed() { traversed = true; if (current === 0) current = stored() ?? 0; },
  /** The URL on screen changed (or the page loaded): learn or stamp this entry's depth. */
  settle(panelOpen: boolean) {
    const s = stored();
    if (!started || traversed) {
      started = true;
      traversed = false;
      pending = null;
      current = panelOpen ? s ?? 0 : 0;
      // A stamped entry says how its chain began; an unstamped one with a panel open is that first entry itself.
      rootOpen = panelOpen && (current === 0 || entry()?.[ROOT] === true);
      return;
    }
    if (!panelOpen) { current = 0; rootOpen = false; pending = null; return; }
    current = pending ?? current;
    pending = null;
    if (current > 0 && (s !== current || entry()?.[ROOT] !== rootOpen)) {
      history.replaceState({ ...(entry() ?? {}), [KEY]: current, [ROOT]: rootOpen }, "");
    }
  },
  /** How many entries Close goes back: 0 means close by replacing the URL instead. */
  depth(): number { return current; },
  /** Whether the entry Close goes back to has a panel of its own, so Close must also replace it with the day. */
  closeRoot(): boolean { return current > 0 && rootOpen; },
  /**
   * Go back to that first entry and put the day in its place, as one step: the router is not told of the entry between
   * (components/PanelPassing.tsx). Told of it, it drew that first card again now and then, just before the day, and the
   * focus went to that card's tile instead of the one the reader closed.
   */
  closeOver(showDay: () => void) {
    if (over) return; // asked for already, and on its way
    over = showDay;
    overEnds = setTimeout(endOver, OVER_LIMIT_MS);
    history.go(-current);
  },
  /**
   * The browser moved: whether that was closeOver's step, which is finished here and is nobody else's to hear. Only a
   * move Close has just asked for, and only onto the entry it goes to (the first one, which has no depth): every other
   * Back and Forward is the reader's, and everyone's to hear.
   */
  passing(): boolean {
    if (!over || (stored() ?? 0) !== 0) return false;
    const showDay = over;
    endOver();
    // On that entry now, though the panel stays on screen until the day's data has come: a Close from here has no step
    // to take, only the day to ask for again. Counting the old depth, it went back past the day (a second tap did).
    current = 0;
    showDay();
    return true;
  },
  /** The page that keeps the count is gone: the next one starts afresh (its first settle reads its entry's stamp). */
  reset() { started = false; current = 0; rootOpen = false; pending = null; traversed = false; endOver(); },
};
