/**
 * The day's written brief and its events as the pages read them, worked out in one place: the day page's event panel
 * and an event's practice page (app/days/[date]/practice/[event]) must never read the same event two ways.
 */
import { cardId } from "./describe";
import { explainersOf, readEvent, type EventReading, type HeldToday } from "./events";
import type { Brief, EventExplainers } from "./types";
import { checkWritten, noCause } from "./written";

type Written = ReturnType<typeof checkWritten>;

/** The written brief, joined to the pack's cards and to the events code built (status pass). Fails closed: lib/written.ts. */
export function writtenOf(brief: Brief, explainers: EventExplainers | null = explainersOf(brief.data_pack)): Written {
  const eventIds = (explainers?.items ?? []).filter((e) => e.status === "pass").map((e) => e.id);
  return checkWritten(brief.written, brief.date, brief.data_pack.cards.map(cardId), brief.pack_hash, eventIds);
}

/** Each event, by id: with the writer's words and what code accepted when the brief passed, and held prices masked. */
export function readingsOf(explainers: EventExplainers | null, written: Written, held: HeldToday): Map<string, EventReading> {
  return new Map((explainers?.items ?? []).map((e) => [e.id, readEvent(e, explainers!, written.state === "shown" ? {
    explainer: written.byEvent.get(e.id), refused: written.refused.get(e.id),
  } : undefined, held)]));
}

/** The head of the closed line that names the day's releases (components/ReleasesLine.tsx). */
export const RELEASES_LEAD = "This day’s releases";

/**
 * Where the day goes on once its cards are open: its cause, as the brief heads it; its releases where code wrote the day
 * or no brief is shown; nowhere where it has none. `id` is that part's place on the day's page.
 */
export function afterCards(written: Written, explainers: EventExplainers | null): { id: string; text: string } | null {
  if (written.state === "shown" && noCause(written.brief) === null) return { id: "day-cause-title", text: written.brief.day_cause.label };
  return explainers?.items.length ? { id: "events", text: RELEASES_LEAD } : null;
}
