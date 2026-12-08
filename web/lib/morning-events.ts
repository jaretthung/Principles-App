import "server-only";
import { briefExists } from "./briefs";
import { eventHref } from "./events";
import type { EventDay } from "./morning";

/**
 * Whether the agenda's events link to their view on that day's page: once that day's brief exists (not yet on the
 * morning of a trading day), each event's key, which is its id there, opens it. One read of one date. A failed read
 * links none: the briefing never fails for it.
 */
export async function eventDay(day: string): Promise<EventDay> {
  try {
    const exists = await briefExists(day);
    return { has: () => exists, href: (k) => eventHref(day, { id: k }) };
  } catch (e) {
    console.warn(`morning: whether ${day} has a brief was not read: ${(e as Error).message}`);
    return { has: () => false, href: () => "" };
  }
}
