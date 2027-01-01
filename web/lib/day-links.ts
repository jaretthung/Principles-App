/**
 * The links between a day's moves and its events: from an event listed on a card ("Also on this day", the releases
 * beside its move) or in "Events and reactions" to that event's panel, and from an instrument in an event's chain to
 * that instrument's own card. Both ends are in the same stored pack, so nothing is read for them.
 *
 * Exact matches only, and only one: no match, or two, gives no link. A link says where to read more, never that one
 * thing moved the other.
 */
import type { CalendarEvent, Card, CandidateItem, EventExplainer } from "./types";
import { cardId } from "./describe";
import { isEventId } from "./events";

const only = <T,>(found: T[]): T | null => (found.length === 1 ? found[0]! : null);

/** The event a candidate names, when it has a panel with something in it: the same event_key and the same date. */
export function eventOfCandidate(i: CandidateItem, events: readonly EventExplainer[]): EventExplainer | null {
  if (typeof i.event_key !== "string" || !i.event_key || !i.date) return null;
  return only(events.filter((e) => e.event_key === i.event_key && e.date === i.date && e.status === "pass" && isEventId(e.id)));
}

/** The panel of an event in the pack's calendar, by its key and its day. One that is withheld has a panel too: it says why. */
export function eventOfCalendar(e: CalendarEvent, events: readonly EventExplainer[]): EventExplainer | null {
  const day = e.date?.slice(0, 10);
  if (!e.event_key || !day) return null;
  return only(events.filter((x) => x.event_key === e.event_key && x.date?.slice(0, 10) === day && isEventId(x.id)));
}

/** The day's card whose own ticker this is. A pair or the whole market has none, and a card it is only grouped into is not its own. */
export function cardOfInstrument(instrument: string | null | undefined, cards: readonly Card[]): Card | null {
  if (!instrument) return null;
  return only(cards.filter((c) => c.ticker === instrument && !!cardId(c)));
}
