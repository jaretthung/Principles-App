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

const REVEALED_KEY = "mca.revealed";
const KEEP_DAYS = 60;

/**
 * The day's own story (its headline, summary, cause, what to watch and sources, and each event's "why it mattered"),
 * held back while practice mode is on until the reader shows it, or until every card of the day is open.
 */
export const DAY_KEY = "day";

/**
 * Runs inline in <head>, before first paint, and does not need the page's code (the JavaScript bundle). It:
 *  - marks data-js, and data-hide-why unless the reader turned practice mode off;
 *  - once the page is parsed, opens the gates, tiles and card lines this browser already revealed (data-shown on a
 *    gate, data-revealed on a card's tile or panel, or on a card's lines elsewhere, [data-why-card]); the day's own
 *    story (DAY_KEY) opens on its own Show or once every card of the day ([data-day-cards]) is open, which also marks
 *    the day data-day-open, and each "N of M cards still to …" count ([data-why-left]) says how many are not;
 *  - until the page's code takes over (html[data-live], set by WhyGate and PracticeSwitch on mount), answers primary
 *    clicks (and the click a key press on a button makes) on "Show the explanation" (data-why-show), "Name the
 *    cause first" and "Record your call to see why" (data-why-call: the part of the card to go to) and the practice
 *    switch (data-practice-switch) itself. All are buttons, and React answers a button with a modifier key held the
 *    same as without, so this does too. So a bundle that never loads (network, a blocker) never leaves a cause out of
 *    reach behind a dead button. The same goes for a card's link down to its "Why it moved" (data-why-jump), except
 *    with a modifier key: that is a new tab.
 *  - a part that is asked again each time ([data-why-once], a principle's answers) opens for this page only: nothing is
 *    written to storage.
 * It writes the same storage as reveal() and setHideWhy(), so the page's code reads the same state when it arrives.
 * Plain ES5, self-contained: it is sent as its own source text (bootPractice.toString()).
 */
/* eslint-disable */
export function bootPractice(HIDE: string, OFF: string, ON: string, REV: string, KEEP: number, DAY: string): void {
  var d: any = document.documentElement, v: any = null;
  d.setAttribute("data-js", "");
  try { v = localStorage.getItem(HIDE); } catch (e) {}
  if (v !== OFF) d.setAttribute("data-hide-why", "");
  function each(list: any, f: any) { for (var i = 0; i < list.length; i++) f(list[i]); }
  function read(): any {
    try {
      var o = JSON.parse(localStorage.getItem(REV) || "{}");
      return o && typeof o === "object" && !Array.isArray(o) ? o : {};
    } catch (e) { return {}; }
  }
  var page: any = {};
  function opened(date: string): string[] {
    var ids = read()[date];
    return (Array.isArray(ids) ? ids : []).concat(page[date] || []);
  }
  function mark(date: string) {
    var open = opened(date);
    // The day's own story opens on its own Show, or once every card of the day is open (called or shown).
    var day: any = document.querySelector("[data-day]"), here = !!day && day.getAttribute("data-day") === date, cards: any = [];
    if (here) { try { cards = JSON.parse(day.getAttribute("data-day-cards") || "[]"); } catch (e) {} }
    if (!Array.isArray(cards)) cards = [];
    var left = 0;
    each(cards, function (c: string) { if (open.indexOf(c) < 0) left++; });
    var dayOpen = open.indexOf(DAY) >= 0 || (cards.length > 0 && left === 0);
    each(document.querySelectorAll(".why-gate[data-why-date]"), function (g: any) {
      var key = g.getAttribute("data-why-key");
      if (g.getAttribute("data-why-date") === date && (key === DAY ? dayOpen : open.indexOf(key) >= 0)) g.setAttribute("data-shown", "");
    });
    if (here) {
      if (dayOpen) day.setAttribute("data-day-open", "");
      each(document.querySelectorAll("[data-why-left]"), function (n: any) { n.textContent = String(left); });
    }
    // A card's lines elsewhere (the principles page), keyed by the same card id and day.
    each(document.querySelectorAll("[data-why-card][data-why-date]"), function (c: any) {
      if (c.getAttribute("data-why-date") === date && open.indexOf(c.getAttribute("data-why-key")) >= 0) c.setAttribute("data-revealed", "");
    });
    // A card's tile, and its panel when open (its "The move" shows the pack's sentence until then).
    if (here) {
      each(document.querySelectorAll("article[data-card-id]"), function (t: any) {
        if (open.indexOf(t.getAttribute("data-card-id")) >= 0) t.setAttribute("data-revealed", "");
      });
    }
  }
  function reveal(date: string, key: string) {
    // Kept for this page even with storage off.
    page[date] = (page[date] || []).concat([key]);
    var all = read(), ids = Array.isArray(all[date]) ? all[date] : [];
    if (ids.indexOf(key) < 0) ids.push(key);
    all[date] = ids;
    var kept: any = {}, days = Object.keys(all).sort().slice(-KEEP);
    each(days, function (k: string) { kept[k] = all[k]; });
    try { localStorage.setItem(REV, JSON.stringify(kept)); } catch (e) {}
    mark(date);
  }
  document.addEventListener("DOMContentLoaded", function () {
    var day = document.querySelector("[data-day]"), dates: any = {};
    if (day) dates[day.getAttribute("data-day") as string] = 1;
    each(document.querySelectorAll(".why-gate[data-why-date], [data-why-card][data-why-date]"), function (g: any) { dates[g.getAttribute("data-why-date")] = 1; });
    each(Object.keys(dates), mark);
    // The server renders the switch as on; say what it really is, for assistive tech, before the page's code does.
    var state = d.hasAttribute("data-hide-why") ? "true" : "false";
    each(document.querySelectorAll("[data-practice-switch]"), function (s: any) { s.setAttribute("aria-checked", state); });
  });
  document.addEventListener("click", function (e: any) {
    if (d.hasAttribute("data-live") || e.button !== 0) return;
    var t = e.target && e.target.closest ? e.target.closest("[data-why-show],[data-why-call],[data-practice-switch],[data-why-jump]") : null;
    if (!t) return;
    var jump = t.hasAttribute("data-why-jump");
    if (jump && (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey)) return;
    // Handled here, so nothing else answers this click. React listens on the document too (Next hydrates the whole
    // document), after this script; a click in the moment after hydration starts and before the first mount effect
    // marks data-live would otherwise be answered twice, and the switch would flip and flip back.
    e.stopImmediatePropagation();
    if (t.hasAttribute("data-practice-switch")) {
      var on = !d.hasAttribute("data-hide-why");
      try { localStorage.setItem(HIDE, on ? ON : OFF); } catch (e2) {}
      if (on) d.setAttribute("data-hide-why", ""); else d.removeAttribute("data-hide-why");
      each(document.querySelectorAll("[data-practice-switch]"), function (s: any) { s.setAttribute("aria-checked", on ? "true" : "false"); });
      return;
    }
    if (t.hasAttribute("data-why-call")) {
      var call = document.getElementById(t.getAttribute("data-why-call"));
      if (call) {
        call.scrollIntoView({ block: "start" });
        var input: any = call.querySelector("input:not([type=hidden]):not(:disabled), select:not(:disabled), textarea");
        if (input) input.focus({ preventScroll: true });
      }
      return;
    }
    if (jump) {
      var why = document.getElementById(t.getAttribute("data-why-jump"));
      if (why) { e.preventDefault(); why.focus({ preventScroll: true }); why.scrollIntoView({ block: "start" }); }
      return;
    }
    var gate = t.closest(".why-gate");
    if (!gate) return;
    var h = document.getElementById(t.getAttribute("data-why-focus") || "");
    if (gate.hasAttribute("data-why-once")) {
      gate.setAttribute("data-shown", "");
      if (h) h.focus({ preventScroll: true });
      return;
    }
    reveal(gate.getAttribute("data-why-date"), gate.getAttribute("data-why-key"));
    if (h) { h.focus({ preventScroll: true }); h.scrollIntoView({ block: "start" }); }
  });
}
/* eslint-enable */

export const HIDE_WHY_SCRIPT =
  `(${bootPractice.toString()})(${[HIDE_WHY_KEY, OFF, ON, REVEALED_KEY].map((x) => JSON.stringify(x)).join(",")},${KEEP_DAYS},${JSON.stringify(DAY_KEY)})`;

/** Marks that the page's code is running, so the head script leaves clicks to it. */
export function markLive(): void {
  document.documentElement.setAttribute("data-live", "");
}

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

type Revealed = Record<string, string[]>;

/** What was opened, whole, while the browser would not keep it (storage blocked or full): it lasts as long as the page. */
let unkept: Revealed | null = null;

function readRevealed(): Revealed {
  if (unkept) return unkept;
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

/** How many of the day's cards are not open yet: neither called nor shown. */
export function cardsLeft(date: string, cards: readonly string[]): number {
  const open = revealedOn(date);
  return cards.filter((c) => !open.has(c)).length;
}

/**
 * Whether the day's own story is open: shown on its own, or every card of the day open. A day with no cards has
 * nothing to practise on, so the page holds nothing back there (it renders no gate) and this is never asked.
 */
export function dayOpenOn(date: string, cards: readonly string[]): boolean {
  return revealedOn(date).has(DAY_KEY) || (cards.length > 0 && cardsLeft(date, cards) === 0);
}

/**
 * The nodes the page's code marks rather than renders open (a gate renders its own state): a card's tile and panel
 * (data-revealed), a card's lines away from the day page ([data-why-card], data-revealed), and the day
 * (data-day-open), all as the head script marks them on load.
 */
export const MARKED = "article[data-card-id], [data-why-card][data-why-date], [data-day]";

/** Marks every such node on the page by what this browser has opened. RevealMarks runs it as each one mounts. */
export function markRevealed(): void {
  const day = document.querySelector<HTMLElement>("[data-day]");
  const date = day?.dataset.day;
  if (day && date) {
    let cards: unknown = [];
    try {
      cards = JSON.parse(day.dataset.dayCards ?? "[]");
    } catch {
      // A malformed list counts as no cards: the story then opens only on its own Show.
    }
    const ids = Array.isArray(cards) ? cards.filter((c): c is string => typeof c === "string") : [];
    day.toggleAttribute("data-day-open", dayOpenOn(date, ids));
    const open = revealedOn(date);
    for (const t of document.querySelectorAll<HTMLElement>("article[data-card-id]")) {
      t.toggleAttribute("data-revealed", open.has(t.dataset.cardId ?? ""));
    }
  }
  for (const c of document.querySelectorAll<HTMLElement>("[data-why-card][data-why-date]")) {
    c.toggleAttribute("data-revealed", revealedOn(c.dataset.whyDate ?? "").has(c.dataset.whyKey ?? ""));
  }
}

/** Fired when explanations are opened (a recorded call or "Show it") or a card is hidden again, so every gate and tile of the day follows. */
export const REVEALED = "mca:revealed";

function keepRevealed(all: Revealed): void {
  const kept: Revealed = Object.fromEntries(Object.keys(all).sort().slice(-KEEP_DAYS).map((d) => [d, all[d]!]));
  try {
    localStorage.setItem(REVEALED_KEY, JSON.stringify(kept));
    unkept = null;
  } catch {
    unkept = kept;
  }
}

/** Remembers that these explanations were opened, for this browser; the newest days are kept. */
export function reveal(date: string, keys: string[]): void {
  const all = readRevealed();
  keepRevealed({ ...all, [date]: [...new Set([...(all[date] ?? []), ...keys])] });
  if (typeof window !== "undefined") window.dispatchEvent(new CustomEvent(REVEALED, { detail: { date, keys } }));
}

/**
 * Takes a card off this browser's opened list, to be practised again: its explanation, tile and bar go back to hidden,
 * and so does a day's story that was open only because every card was. One the reader showed by its own button stays.
 */
export function hideAgain(date: string, cardId: string): void {
  const all = readRevealed();
  keepRevealed({ ...all, [date]: (all[date] ?? []).filter((k) => k !== cardId) });
  // The head script's own mark for "opened on an earlier visit": the gates' state in React knows nothing of it.
  const open = revealedOn(date);
  for (const g of document.querySelectorAll<HTMLElement>(".why-gate[data-shown][data-why-date]")) {
    if (g.dataset.whyDate === date && !open.has(g.dataset.whyKey ?? "")) g.removeAttribute("data-shown");
  }
  window.dispatchEvent(new CustomEvent(REVEALED, { detail: { date, keys: [] } }));
}
