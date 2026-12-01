/**
 * "Hide the explanation until I've written my call", remembered per browser.
 * The choice lives in localStorage and shows as data-hide-why on <html>,
 * set before first paint by HIDE_WHY_SCRIPT (in the layout), so the
 * explanation never flashes. Without JavaScript nothing is hidden.
 */
export const HIDE_WHY_KEY = "mca.hideWhy";

export const HIDE_WHY_SCRIPT =
  `try{if(localStorage.getItem(${JSON.stringify(HIDE_WHY_KEY)})==="1")document.documentElement.setAttribute("data-hide-why","")}catch(e){}`;

export function setHideWhy(on: boolean): void {
  try {
    if (on) localStorage.setItem(HIDE_WHY_KEY, "1");
    else localStorage.removeItem(HIDE_WHY_KEY);
  } catch {
    // Storage off: the choice lasts for this page only.
  }
  document.documentElement.toggleAttribute("data-hide-why", on);
}

/** Fired when a call is recorded; detail says which day and card. */
export const CALL_RECORDED = "mca:call-recorded";
export interface CallRecordedDetail { date: string; cardId: string }

/** The day's own cause, held back with the cards' while the choice is on. */
export const DAY_KEY = "day";
const REVEALED_KEY = "mca.revealed";
const KEEP_DAYS = 60;

type Revealed = Record<string, string[]>;

function readRevealed(): Revealed {
  try {
    const v = JSON.parse(localStorage.getItem(REVEALED_KEY) ?? "{}") as unknown;
    return v && typeof v === "object" && !Array.isArray(v) ? (v as Revealed) : {};
  } catch {
    return {};
  }
}

/** Which explanations of a day have been opened: card ids, and DAY_KEY for the day's own. */
export function revealedOn(date: string): Set<string> {
  const ids = readRevealed()[date];
  return new Set(Array.isArray(ids) ? ids.filter((x) => typeof x === "string") : []);
}

/** Fired when explanations are opened (a recorded call or "Show it"), so every gate and tile of the day follows. */
export const REVEALED = "mca:revealed";

/** Remembers that these explanations were opened, for this browser; the newest days are kept. */
export function reveal(date: string, keys: string[]): void {
  const all = readRevealed();
  all[date] = [...new Set([...(all[date] ?? []), ...keys])];
  const kept = Object.keys(all).sort().slice(-KEEP_DAYS);
  try {
    localStorage.setItem(REVEALED_KEY, JSON.stringify(Object.fromEntries(kept.map((d) => [d, all[d]]))));
  } catch {
    // Storage off: the gate still opens for this page.
  }
  if (typeof window !== "undefined") window.dispatchEvent(new CustomEvent(REVEALED, { detail: { date, keys } }));
}
