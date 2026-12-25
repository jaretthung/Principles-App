import "server-only";
import { briefCardRefs } from "./briefs";

/**
 * Each fund that leads a card on the board's own day, with that card's id: ticker -> card id, the day's first card
 * where a fund leads two. Only a card's own ticker counts, never a fund grouped under another's card. One read of one
 * row. A failed read links none: the industries page never fails, or says so, for a link it cannot draw.
 */
export async function boardCards(date: string): Promise<ReadonlyMap<string, string>> {
  const cards = new Map<string, string>();
  try {
    for (const c of await briefCardRefs(date)) if (!cards.has(c.ticker)) cards.set(c.ticker, c.id);
  } catch (e) {
    console.warn(`industries: ${date}'s cards were not read: ${(e as Error).message}`);
  }
  return cards;
}
