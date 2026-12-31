import "server-only";
import { briefCardRefs } from "./briefs";
import type { CardRef } from "./card-refs";
import { within } from "./within";

/** How long the page waits for this read: past it, it is drawn without the links. */
export const CARDS_WAIT_MS = 1000;

/**
 * Each fund that leads a card on the board's own day, with that card's id: ticker -> card id, the day's first card
 * where a fund leads two. Only a card's own ticker counts, never a fund grouped under another's card. One read of one
 * row. A failed read links none, and a slow one is given up on (CARDS_WAIT_MS): the industries page never fails, waits
 * long, or says so, for a link it cannot draw.
 */
export async function boardCards(date: string): Promise<ReadonlyMap<string, string>> {
  const cards = new Map<string, string>();
  try {
    const refs: CardRef[] = await within(CARDS_WAIT_MS, briefCardRefs(date));
    for (const c of refs) if (!cards.has(c.ticker)) cards.set(c.ticker, c.id);
  } catch (e) {
    console.warn(`industries: ${date}'s cards were not read: ${(e as Error).message}`);
  }
  return cards;
}
