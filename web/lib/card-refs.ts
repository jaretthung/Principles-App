/**
 * Which funds lead a card on a day, read light. PostgREST can't map over a JSON array, but it can take an element by
 * its index, so one row read selects each card's id and ticker and nothing else of the pack (as EVENT_IDS_SELECT does
 * for events, lib/events.ts).
 *
 * It fails closed: a card with no ticker (a pair, the whole market), with no stored id (a pack from before ids) or
 * past the limit gives no link, never a link to a card that won't open and never an error.
 */
import type { DataPack } from "./types";

export interface CardRef { id: string; ticker: string }

/** The pipeline shows at most this many cards a day (analyst config max_cards). */
export const CARD_REF_SLOTS = 8;
export const CARD_REFS_SELECT = ["date", ...Array.from({ length: CARD_REF_SLOTS }, (_, i) =>
  `c${i}:data_pack->cards->${i}->>id,t${i}:data_pack->cards->${i}->>ticker`)].join(",");

const ref = (id: unknown, ticker: unknown): CardRef[] =>
  typeof id === "string" && id !== "" && typeof ticker === "string" ? [{ id, ticker }] : [];

/** The cards a row of CARD_REFS_SELECT holds, in the day's own order (rarest first). */
export const cardRefsFromRow = (row: Record<string, unknown>): CardRef[] =>
  Array.from({ length: CARD_REF_SLOTS }, (_, i) => ref(row[`c${i}`], row[`t${i}`])).flat();

/** A card a stock or fund had on a day, and the check that flagged it. */
export interface StockCard extends CardRef { date: string; check: string }

const SUBJECTS = Array.from({ length: CARD_REF_SLOTS }, (_, i) => `s${i}:data_pack->cards->${i}->>subject`);

/** The same light read with each card's check, for the days one stock or fund had a card (lib/stock-cards.ts). */
export const STOCK_CARDS_SELECT = [CARD_REFS_SELECT, ...Array.from({ length: CARD_REF_SLOTS }, (_, i) => `k${i}:data_pack->cards->${i}->>check`)].join(",");
/**
 * The fear gauge's own cards are of two kinds: one about its size stores the ticker and the subject, one about a
 * mismatch with the S&P 500 stores the subject alone. So that name is looked for by subject, and only its read asks for it.
 */
export const FEAR_GAUGE = "VIX";
export const FEAR_GAUGE_CARDS_SELECT = [STOCK_CARDS_SELECT, ...SUBJECTS].join(",");

/** The cards of one ticker among the rows, a day's own in its order. A row without a date gives none. */
export const stockCardsFromRows = (rows: readonly Record<string, unknown>[], ticker: string): StockCard[] =>
  rows.flatMap((row) => (typeof row.date !== "string" ? [] : Array.from({ length: CARD_REF_SLOTS }, (_, i) =>
    ref(row[`c${i}`], ticker === FEAR_GAUGE ? row[`s${i}`] : row[`t${i}`]).filter((c) => c.ticker === ticker)
      .map((c) => ({ ...c, date: row.date as string, check: typeof row[`k${i}`] === "string" ? (row[`k${i}`] as string) : "" }))).flat()));

/** A card about two names whose usual relationship broke on a day, in the order the card names them. */
export interface PairCard { date: string; id: string; pair: [string, string] }

/** The light read of a name's cards about pairs: each card's id and subject ("SPY|TLT"), and nothing else of the pack. */
export const PAIR_CARDS_SELECT = ["date", ...Array.from({ length: CARD_REF_SLOTS }, (_, i) => `c${i}:data_pack->cards->${i}->>id`), ...SUBJECTS].join(",");

/** The cards about pairs with this name on either side, among the rows. Any other card of the day gives none. */
export const pairCardsFromRows = (rows: readonly Record<string, unknown>[], ticker: string): PairCard[] =>
  rows.flatMap((row) => (typeof row.date !== "string" ? [] : Array.from({ length: CARD_REF_SLOTS }, (_, i): PairCard[] => {
    const id = row[`c${i}`], subject = row[`s${i}`];
    if (typeof id !== "string" || !id.startsWith("broken-pair-") || typeof subject !== "string") return [];
    const [a, b, ...rest] = subject.split("|");
    return a && b && rest.length === 0 && (a === ticker || b === ticker) ? [{ date: row.date as string, id, pair: [a, b] }] : [];
  }).flat()));

/** The same from a whole pack (fixtures mode), with the same limit. */
export const cardRefsOfPack = (pack: Pick<DataPack, "cards"> | null | undefined): CardRef[] =>
  (Array.isArray(pack?.cards) ? pack.cards : []).slice(0, CARD_REF_SLOTS).flatMap((c) => ref(c?.id, c?.ticker));
