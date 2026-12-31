"use client";
import { useSyncExternalStore } from "react";
import { PRACTICE_CHANGED, REVEALED, cardsLeft, practiceOn } from "@/lib/hide-why";

const subscribe = (tell: () => void) => {
  for (const e of [REVEALED, PRACTICE_CHANGED]) window.addEventListener(e, tell);
  return () => { for (const e of [REVEALED, PRACTICE_CHANGED]) window.removeEventListener(e, tell); };
};

/** Where the day goes on once its cards are open: a part of the page behind the card. */
export interface AfterCards { id: string; text: string }

/**
 * The foot of a card, in practice mode, once every card of the day is open: says so, and leads on. Never a count of
 * what was got right. The link closes the card and goes to that part of the day (data-close-to, DetailPanel), so Back
 * is as after Close; its address works in a tab of its own.
 */
export function LastCard({ date, cards, at, to }: { date: string; cards: readonly string[]; at: string; to: AfterCards }) {
  const done = useSyncExternalStore(subscribe, () => practiceOn() && cardsLeft(date, cards) === 0, () => false);
  if (!done) return null;
  return (
    <p className="card__last" data-testid="last-card">
      Every card of this day is open. Next: <a href={`${at}#${to.id}`} data-close-to={to.id}>{to.text}</a>
    </p>
  );
}
