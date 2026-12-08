import "server-only";
import { briefEventIds } from "./briefs";
import { eventDayOf, type EventDay } from "./morning";

/**
 * Which of the agenda's events link to their view on that day's page: only a key that day's brief has an event
 * explainer for (the key is its id there), so a link always opens its panel. None before that day's brief exists (the
 * morning of a trading day), and a key with no explainer stays plain text. One read of one row: the date and the ids.
 * A failed read links none: the briefing never fails for it.
 */
export async function eventDay(day: string): Promise<EventDay> {
  try {
    const { ids } = await briefEventIds(day);
    return eventDayOf(day, ids);
  } catch (e) {
    console.warn(`morning: ${day}'s event ids were not read: ${(e as Error).message}`);
    return eventDayOf(day, []);
  }
}
