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
 * panel (ROOT), and Close then goes back n and replaces that first entry with the day (closeRoot, closeBack).
 *
 * One fresh load is not the start of its chain: a panel link tapped before the page's code runs is a plain link, so the
 * card is a page load of its own, over the entry of the page it was tapped on. That is one deep, as if opened in place
 * (openedByPlainLink), or Close would put the day in the card's place and leave it in the history twice. A Next card
 * tapped that early is one deeper than the card it was in, which the browser's own list of entries says (cardsBehind).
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

/** The parameters that open a panel over a page (?case= only ever rides with ?card=). */
export const PANEL_PARAMS = ["card", "ref", "claim", "event"] as const;
export const opensPanel = (p: { has(name: string): boolean }): boolean => PANEL_PARAMS.some((k) => p.has(k));

/**
 * Whether this page load is a panel's address reached by a plain link from the same page without a panel, with that
 * page's entry right behind it. Every sign must be there; without one, the load is the start of its chain, as before:
 *   - the document was loaded at this panel's address by following a link: not a reload, not Back or Forward (the rest
 *     of the address may have changed since: a past case chosen early is written into it before this is asked);
 *   - the browser names the page it came from (a referrer policy can withhold it), and it is this one, no panel open;
 *   - there is an entry to go back to: a link opened in a new tab has the same referrer and nothing behind it.
 */
export function openedByPlainLink(load: Load): boolean {
  const from = linkedFrom(load);
  return from !== null && !opensPanel(from.searchParams);
}
interface Load { type: string; loadedAt: string; url: string; referrer: string; entries: number }
const samePage = (a: URL, b: URL) => a.origin === b.origin && a.pathname === b.pathname;
/** The same page's address this one was loaded from by a plain link, or null without every sign of one. */
function linkedFrom(load: Load): URL | null {
  if (load.type !== "navigate" || load.entries < 2 || !load.referrer) return null;
  const [at, now, from] = [new URL(load.loadedAt), new URL(load.url), new URL(load.referrer)];
  if (!samePage(at, now) || PANEL_PARAMS.some((k) => at.searchParams.get(k) !== now.searchParams.get(k))) return null;
  return samePage(from, now) ? from : null;
}
/**
 * How deep a panel loaded by a plain link in another panel is (Next card, tapped before the page's code ran): that card
 * may be one deep, or more, or the start of its own chain, and says nothing of it here. The entries behind this one do,
 * oldest first: back over the same page's panels to that page without one. 0, the start of a chain, where the browser
 * doesn't list them (an older Safari or Firefox) or they lead anywhere else.
 * Known gap, a shared card's link and then an early Next: the day takes that card's place, with the shared one behind.
 */
export function cardsBehind(load: Load, behind: (string | null)[]): number {
  if (!linkedFrom(load)) return 0;
  for (let n = 1; n <= behind.length; n++) {
    const url = behind[behind.length - n];
    if (!url || !samePage(new URL(url), new URL(load.url))) return 0;
    if (!opensPanel(new URL(url).searchParams)) return n;
  }
  return 0;
}
function thisLoad() {
  const nav = performance.getEntriesByType("navigation")[0] as PerformanceNavigationTiming | undefined;
  return { type: nav?.type ?? "", loadedAt: nav?.name ?? location.href, url: location.href, referrer: document.referrer, entries: history.length };
}

function entriesBehind(): (string | null)[] {
  const nav = (globalThis as { navigation?: { entries(): { url: string | null }[]; currentEntry: { index: number } | null } }).navigation;
  return nav?.entries().slice(0, nav.currentEntry?.index ?? 0).map((e) => e.url) ?? [];
}

/** The document's own load is looked at once: a page reached later without a load says nothing about how it began. */
let loadSeen = false;
let started = false;
let current = 0;
let rootOpen = false;
/** A panel link was followed, and the entry it pushes is not on screen yet. */
let pending = false;
/** Which panel the address on screen names. A link to a panel changes it; a past case chosen in one does not. */
let shown = "";
const panelOf = (address: string) => { const q = new URL(address).searchParams; return PANEL_PARAMS.map((k) => q.get(k) ?? "").join("\n"); };
const named = () => panelOf(location.href);
let traversed = false;
/** The link on the page, not in a panel over it, that the reader pressed last to open one. In memory only. */
let pressed: HTMLAnchorElement | null = null;
/** Close's step back, from the moment it is asked for until it is taken: what to do once there, if anything. */
let step: { showDay?: () => void } | null = null;
let stepEnds: ReturnType<typeof setTimeout> | undefined;
/** The browser takes the step within milliseconds. Should it ever not, the next Back has to be the reader's again. */
export const STEP_LIMIT_MS = 2000;
const endStep = () => { step = null; clearTimeout(stepEnds); };

export const panelHistory = {
  /**
   * A panel link was followed from here: the entry it pushes is one deeper. A Back or Forward still waiting to be
   * settled, onto an entry of the depth already counted, never will be: it brought back the URL on screen (traversed).
   * It ends here, or the new entry would be taken for the one it landed on.
   *
   * Only noted here, and counted once the new entry is on screen: a link tapped while the page's code is taking over is
   * heard before the page has learned its own depth (the first settle).
   */
  opened() {
    if (traversed && current === (stored() ?? 0)) traversed = false;
    pending = true;
  },
  /**
   * The browser moved through its history (Back, Forward): the entry it lands on says its own depth, once its URL is on
   * screen (settle). Forward from the entry Close has just stepped onto brings back the URL that never left the screen,
   * so there is nothing to settle: that depth is taken here.
   */
  traversed() { traversed = true; if (current === 0) current = stored() ?? 0; },
  /** The URL on screen changed (or the page loaded): learn or stamp this entry's depth. */
  settle(panelOpen: boolean) {
    const first = !loadSeen;
    loadSeen = true;
    if (first && panelOpen && stored() === null) {
      const load = thisLoad();
      const deep = openedByPlainLink(load) ? 1 : cardsBehind(load, entriesBehind());
      if (deep > 0) history.replaceState({ ...(entry() ?? {}), [KEY]: deep, [ROOT]: false }, "");
    }
    const s = stored();
    const was = shown;
    shown = named();
    if (!started || traversed) {
      // A Back or Forward leaves a link followed before it behind. The page's start doesn't: that is an early tap.
      if (traversed) pending = false;
      started = true;
      traversed = false;
      current = panelOpen ? s ?? 0 : 0;
      // A stamped entry says how its chain began; an unstamped one with a panel open is that first entry itself.
      rootOpen = panelOpen && (current === 0 || entry()?.[ROOT] === true);
      return;
    }
    if (!panelOpen) { current = 0; rootOpen = false; pending = false; return; }
    // The same panel still, its address only replaced: the link's own entry has not come, and may never.
    if (pending && shown !== was) { current += 1; pending = false; }
    if (current > 0 && (s !== current || entry()?.[ROOT] !== rootOpen)) {
      history.replaceState({ ...(entry() ?? {}), [KEY]: current, [ROOT]: rootOpen }, "");
    }
  },
  /**
   * The link on the page that opened the panel this address names, for Close to go back to: remembered at its press,
   * because Safari gives a tapped link no focus. Null where there is none to go to: another panel came after it (Next,
   * an event from a card), the page was loaded at the panel's own address, or the link is gone or hidden. One in a
   * closed fold counts: Close opens the fold.
   */
  openedBy(address: string): HTMLAnchorElement | null {
    if (!pressed?.isConnected || panelOf(pressed.href) !== panelOf(address)) return null;
    return pressed.getClientRects().length > 0 || pressed.closest("details:not([open])") ? pressed : null;
  },
  /** How many entries Close goes back: 0 means close by replacing the URL instead. */
  depth(): number { return current; },
  /** Whether the entry Close goes back to has a panel of its own, so Close must also replace it with the day. */
  closeRoot(): boolean { return current > 0 && rootOpen; },
  /**
   * Go back to the entry the walk began on, once however often it is asked: the panel stays on screen until the browser
   * has taken the step, and a second Close in that time went back twice as far, off the day. If that entry has a panel
   * of its own (closeRoot), showDay puts the day in its place, as one step: the router is not told of the entry between
   * (components/PanelPassing.tsx). Told of it, it drew that first card again now and then, just before the day, and the
   * focus went to that card's tile instead of the one the reader closed.
   */
  closeBack(showDay?: () => void) {
    if (step) return; // asked for already, and on its way
    step = { showDay };
    stepEnds = setTimeout(endStep, STEP_LIMIT_MS);
    history.go(-current);
  },
  /**
   * The browser moved: whether that was closeBack's step onto an entry the day is to replace, which is finished here and
   * is nobody else's to hear. Only a move Close has just asked for, and only onto the entry it goes to (the first one,
   * which has no depth): every other Back and Forward is everyone's to hear, Close's own onto the day among them.
   */
  passing(): boolean {
    if (!step || (stored() ?? 0) !== 0) return false;
    const { showDay } = step;
    endStep();
    // On that entry now, though the panel stays on screen until the day's data has come: a Close from here has no step
    // to take, only the day to ask for again. Counting the old depth, it went back past the day (a second tap did).
    current = 0;
    if (!showDay) return false;
    showDay();
    return true;
  },
  /**
   * The document itself is left, so Close's step is taken, though out of here: the card was a page load of its own. A
   * browser that keeps the page as it was (its back/forward cache) and brings it back would still be waiting for that
   * step, and Close would do nothing until the wait ran out. A link that led out of here opened nothing here either.
   */
  left() { pending = false; endStep(); },
  /** The page that keeps the count is gone: the next one starts afresh (its first settle reads its entry's stamp). */
  reset() { started = false; current = 0; rootOpen = false; pending = false; traversed = false; pressed = null; endStep(); },
};

/**
 * Hears every tap on a link that opens a panel, from before React takes the page over (instrumentation-client.ts). An
 * effect was too late: React answers a tap as soon as it has begun to take over, opening the card in place, and one that
 * came before the effect was not counted. Close then went back one entry too few, onto the card before.
 */
export function hearPanelLinks() {
  // Capture phase: next/link prevents the default in its own handler, so by the bubble phase every panel link looks
  // prevented. Here nothing has run yet, so there is nothing to check for.
  document.addEventListener("click", (e) => {
    if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    const at = e.target as Element | null, link = at?.closest?.<HTMLAnchorElement>("a[data-panel-link]");
    if (!link) return;
    if (!at!.closest("dialog.detail")) pressed = link;
    panelHistory.opened();
  }, true);
}
