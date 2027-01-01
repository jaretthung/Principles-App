"use client";
import { useId, useSyncExternalStore } from "react";
import { DAY_KEY, REVEALED, hideAgain, revealedOn } from "@/lib/hide-why";
import { forget, useWords } from "@/components/NameCause";

const subscribe = (tell: () => void) => {
  window.addEventListener(REVEALED, tell);
  return () => window.removeEventListener(REVEALED, tell);
};

/** What a press does, said before it. */
export const againLine = ({ noCause, words, records, story }: { noCause: boolean; words: boolean; records: boolean; story: boolean }) => [
  `Hides ${noCause ? "the rest of this card" : "this explanation"} again${words ? " and clears what you wrote" : ""}.`,
  records && "Calls you recorded stay.",
  story && "The day’s story stays open, and it may name the cause.",
].filter(Boolean).join(" ");

/**
 * The end of a card, in practice mode: puts the card back to before it was opened, and the reader at its top.
 * Nothing recorded is touched. The day's story stays only where the reader showed it by its own button.
 */
export function PractiseAgain({ date, cardId, noCause, records }: {
  date: string; cardId: string;
  /** Nothing written, held back, or written by code: the card holds back no cause. */
  noCause: boolean;
  /** This reader can record calls. */
  records: boolean;
}) {
  const id = useId();
  const words = useWords(date, cardId) !== "";
  const story = useSyncExternalStore(subscribe, () => revealedOn(date).has(DAY_KEY), () => false) && !noCause;
  const again = () => {
    forget(date, cardId);
    hideAgain(date, cardId);
    const top = document.getElementById("panel-title");
    top?.focus({ preventScroll: true });
    top?.closest("dialog")?.scrollTo(0, 0);
  };
  return (
    <div className="why-again" data-testid="why-again">
      <button type="button" className="link-button" aria-describedby={id} onClick={again}>Practise this card again</button>
      <p className="quiet-line" id={id}>{againLine({ noCause, words, records, story })}</p>
    </div>
  );
}
