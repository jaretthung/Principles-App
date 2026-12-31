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

/** The same light read with each card's check, for the days one stock or fund had a card (lib/stock-cards.ts). */
export const STOCK_CARDS_SELECT = [CARD_REFS_SELECT, ...Array.from({ length: CARD_REF_SLOTS }, (_, i) => `k${i}:data_pack->cards->${i}->>check`)].join(",");

/** The cards of one ticker among the rows, a day's own in its order. A row without a date gives none. */
export const stockCardsFromRows = (rows: readonly Record<string, unknown>[], ticker: string): StockCard[] =>
  rows.flatMap((row) => (typeof row.date !== "string" ? [] : Array.from({ length: CARD_REF_SLOTS }, (_, i) =>
    ref(row[`c${i}`], row[`t${i}`]).filter((c) => c.ticker === ticker)
      .map((c) => ({ ...c, date: row.date as string, check: typeof row[`k${i}`] === "string" ? (row[`k${i}`] as string) : "" }))).flat()));

/** The same from a whole pack (fixtures mode), with the same limit. */
export const cardRefsOfPack = (pack: Pick<DataPack, "cards"> | null | undefined): CardRef[] =>
  (Array.isArray(pack?.cards) ? pack.cards : []).slice(0, CARD_REF_SLOTS).flatMap((c) => ref(c?.id, c?.ticker));
