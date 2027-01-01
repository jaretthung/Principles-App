import "server-only";
import { briefCardsOf, briefPairsOf } from "./briefs";
import type { PairCard, StockCard } from "./card-refs";
import { CHECK_LABELS } from "./describe";
import { hrefFor } from "./entities";
import { mediumDate } from "./format";
import { isListed, listedWords, namedOn } from "./names";
import { inWatchedPair } from "./pairs";
import { MAX_NAMES, MORE_NAMES, PAIRS_UNREAD, PER_KIND, matches, noCardText, type Found, type Item } from "./search";
import { within } from "./within";

/*
 * The days one stock or fund had a card. Only the date and what flagged it are read and shown: a title, a cause, a size
 * or a direction would answer the card before its reader has.
 */

/** How long the open card waits for its other days: past it, the card is drawn and says they are not available. */
export const OTHER_DAYS_MS = 1000;
/** How long the search page waits for cards: past it, the other kinds are shown and cards are said to be unread. */
export const SEARCH_CARDS_MS = 3000;
/** Within that, how long it waits for cards about pairs: past it, the names' own cards stand and the pairs are said to be unread. */
export const SEARCH_PAIRS_MS = 2000;
/** The other days listed on a card; the rest are a search away. */
export const OTHER_DAYS_SHOWN = 5;

/** What flagged the card, in the words the day page uses. */
export const flaggedAs = (c: StockCard) => CHECK_LABELS[c.check] ?? c.check;

export type OtherDays = { state: "ok"; cards: StockCard[]; more: boolean } | { state: "unread" };

/**
 * The other days this ticker had a card, newest first; null where there is nothing to ask: a card about a pair or the
 * whole market, or a ticker the names file does not hold. Never rejects, and never takes longer than OTHER_DAYS_MS.
 */
export async function otherDays(ticker: string | null | undefined, date: string): Promise<OtherDays | null> {
  if (!ticker || !isListed(ticker)) return null;
  try {
    const cards = await within(OTHER_DAYS_MS, briefCardsOf(ticker, OTHER_DAYS_SHOWN + 1, date));
    return { state: "ok", cards: cards.slice(0, OTHER_DAYS_SHOWN), more: cards.length > OTHER_DAYS_SHOWN };
  } catch (e) {
    console.warn(`[day] ${date}: ${ticker}'s other days were not read: ${(e as Error).message}`);
    return { state: "unread" };
  }
}

/** The ticker a query spells exactly, in any case. */
const typedTicker = (query: string) => query.trim().toUpperCase().replace(/\./g, "-");

/**
 * The tickers a query names: the one it spells exactly, then those whose name matches, at most MAX_NAMES. Where more
 * match, only the exact one is taken: a guess at which of them was meant would hide the others.
 */
export function tickersFor(query: string): { tickers: string[]; more: boolean } {
  const typed = typedTicker(query);
  const exact = isListed(typed) ? [typed] : [];
  const named = listedWords().filter((r) => r.ticker !== typed && matches(r, query)).map((r) => r.ticker);
  return exact.length + named.length > MAX_NAMES ? { tickers: exact, more: true } : { tickers: [...exact, ...named], more: false };
}

/** One name's cards about pairs, or null where they were not read in time. Never rejects. */
async function pairsOf(ticker: string): Promise<PairCard[] | null> {
  try {
    return await within(SEARCH_PAIRS_MS, briefPairsOf(ticker, PER_KIND + 1));
  } catch (e) {
    console.warn(`[search] ${ticker}'s cards about pairs were not read: ${(e as Error).message}`);
    return null;
  }
}

/** Every day one stock or fund had a card: the search for its ticker, and the ticker again so that no other name's cards join them. */
export const everyDayHref = (ticker: string) => `/search?q=${encodeURIComponent(ticker)}&stock=${encodeURIComponent(ticker)}`;

/**
 * The cards a query finds, by the stock or fund they are about, alone or in a pair: newest first, but those of a ticker typed exactly before
 * any other name's, so that a cut never takes them for a name that only shares its letters. With `stock`, a ticker of
 * the names file (everyDayHref), that one's cards alone; any other value is ignored. Never rejects; "no card" is said
 * only where every read for the name answered.
 */
export async function findCards(query: string, stock?: unknown): Promise<Found> {
  const { tickers, more } = typeof stock === "string" && isListed(stock) ? { tickers: [stock], more: false } : tickersFor(query);
  const typed = typedTicker(query);
  const called = namedOn(null);
  try {
    const [own, pairs] = await within(SEARCH_CARDS_MS, Promise.all([
      Promise.all(tickers.map((t) => briefCardsOf(t, PER_KIND + 1))),
      Promise.all(tickers.map((t) => (inWatchedPair(t) ? pairsOf(t) : []))),
    ]));
    const cards = tickers.flatMap((t, i) => [
      ...own[i]!.map((c) => ({ of: t, date: c.date, id: c.id, title: called(t), context: flaggedAs(c) })),
      ...(pairs[i] ?? []).map((c) => ({ of: t, date: c.date, id: c.id, title: c.pair.map(called).join(" and "), context: CHECK_LABELS.broken_pair! })),
    ]).sort((a, b) => Number(b.of === typed) - Number(a.of === typed) || b.date.localeCompare(a.date));
    // A pair both of whose names match the query is read for each, and listed once.
    const items = [...new Map(cards.map((c) => [`${c.date} ${c.id}`, c])).entries()].map(([key, c]): Item => ({
      kind: "card", key, title: `${c.title}, ${mediumDate(c.date)}`, context: c.context, href: hrefFor({ kind: "card", date: c.date, id: c.id }), text: "",
    }));
    const unread = pairs.includes(null);
    const none = tickers.filter((_, i) => own[i]!.length === 0 && pairs[i]?.length === 0).map(called);
    const notes = [none.length ? noCardText(none) : null, unread ? PAIRS_UNREAD : null, more ? MORE_NAMES : null].filter((n) => n !== null);
    return { state: "ok", shown: items.slice(0, PER_KIND), more: items.length > PER_KIND, notes, ...(unread ? { partly: true as const } : {}) };
  } catch (e) {
    console.error(`[search] cards read failed, shown as unread: ${(e as Error).message}`);
    return { state: "unread" };
  }
}
