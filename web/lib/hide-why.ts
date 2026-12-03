/**
 * Practice mode: each card's cause stays hidden until the reader makes a call
 * or chooses to show it. It is on unless the reader turned it off: the choice
 * lives in localStorage ("0" off, "1" on, unset on) and shows as
 * data-hide-why on <html>, set before first paint by HIDE_WHY_SCRIPT (in the
 * layout), so nothing flashes either way. The same script marks data-js, so a
 * page without JavaScript, which cannot reveal anything, hides nothing and
 * shows no switch.
 */
export const HIDE_WHY_KEY = "mca.hideWhy";
const OFF = "0";
const ON = "1";

export const HIDE_WHY_SCRIPT =
  `(function(){var d=document.documentElement,v=null;d.setAttribute("data-js","");` +
  `try{v=localStorage.getItem(${JSON.stringify(HIDE_WHY_KEY)})}catch(e){}` +
  `if(v!==${JSON.stringify(OFF)})d.setAttribute("data-hide-why","")})()`;

/** Fired when practice mode is switched, so every switch on the page follows. */
export const PRACTICE_CHANGED = "mca:practice-changed";

/** Whether practice mode is on in this page: the attribute the head script set, then each switch keeps it. */
export function practiceOn(): boolean {
  return typeof document !== "undefined" && document.documentElement.hasAttribute("data-hide-why");
}

export function setHideWhy(on: boolean): void {
  try {
    localStorage.setItem(HIDE_WHY_KEY, on ? ON : OFF);
  } catch {
    // Storage off: the choice lasts for this page only.
  }
  document.documentElement.toggleAttribute("data-hide-why", on);
  window.dispatchEvent(new CustomEvent(PRACTICE_CHANGED, { detail: { on } }));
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
