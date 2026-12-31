"use client";
import { useEffect, useRef, useSyncExternalStore } from "react";
import { remembered } from "@/lib/page-memory";
import { REASON_LIMIT } from "@/lib/step-picks";

/**
 * "Why do you think it moved?": asked on a card before its cause is shown (practice mode), and the reader's own words set
 * beside the cause once it is. Never judged, and never sent or saved: the words live in this page's memory by day and
 * card, so they outlast closing the card and stepping to the next, and go with a reload or a sign-out
 * (lib/page-memory.ts). The box has no name and stands outside the call's form, so no request can carry them.
 */
const kept = new Map<string, string>();
const readers = new Set<() => void>();
const keyOf = (date: string, cardId: string) => `${date} ${cardId}`;
function keep(key: string, words: string) {
  kept.set(key, words);
  for (const tell of readers) tell();
}
/** The card is to be practised again: its box comes back empty. */
export function forget(date: string, cardId: string) {
  kept.delete(keyOf(date, cardId));
  for (const tell of readers) tell();
}
remembered(() => {
  kept.clear();
  for (const tell of readers) tell();
});
const subscribe = (tell: () => void) => {
  readers.add(tell);
  return () => { readers.delete(tell); };
};

/** The box. It shows only while the card's answer is hidden (globals.css); the pinned bar's "Name the cause first" goes to it. */
export function NameCause({ id, date, cardId }: { id: string; date: string; cardId: string }) {
  const box = useRef<HTMLTextAreaElement>(null);
  const key = keyOf(date, cardId);
  useEffect(() => {
    const at = box.current;
    if (!at) return;
    // The page never sets the box while the reader has words in it: what was typed before this code ran wins.
    if (at.value) keep(key, at.value);
    else at.value = kept.get(key) ?? "";
    return subscribe(() => { if (!kept.has(key)) at.value = ""; });
  }, [key]);
  return (
    <div id={id} className="field why-ask" data-testid="why-ask">
      <label htmlFor={`${id}-words`}>Why do you think it moved?</label>
      <p className="quiet-line" id={`${id}-hint`}>Optional. Not sent or saved.</p>
      {/* autocomplete off: a browser puts typed words back after a reload, and they are said not to be saved. */}
      <textarea ref={box} id={`${id}-words`} rows={1} maxLength={REASON_LIMIT} autoComplete="off" aria-describedby={`${id}-hint`}
        onChange={(e) => keep(key, e.target.value)} />
    </div>
  );
}

/**
 * Whether a cause stands below, reported or inferred. False where the basis is "No cause found", though a reading may
 * stand there too; "none given" where code wrote the brief, which says so itself: nothing there was looked for and missed.
 */
type Found = boolean | "none given";

/** How to use the reader's words: beside the cause below, or where none was found beside what else is listed. */
export const compareLine = (found: Found, besides: boolean) =>
  `${found === true ? "Compare it with the cause below."
    : `${found ? "There is no cause here to compare it with." : "No cause was found to compare it with."}${besides ? " Set it beside what else happened that day." : ""}`} The page does not judge it.`;

/** What the reader typed for this card, on this page; nothing where they typed only spaces. */
export const useWords = (date: string, cardId: string) =>
  useSyncExternalStore(subscribe, () => kept.get(keyOf(date, cardId)) ?? "", () => "").trim();

/** Under "Why it moved": the reader's words as typed, then how to use them. Nothing where nothing was typed. */
export function WhatYouWrote({ date, cardId, found, besides }: {
  date: string; cardId: string;
  found: Found;
  /** Below, the card lists what else happened that day. */
  besides: boolean;
}) {
  const words = useWords(date, cardId);
  if (!words) return null;
  return (
    <div className="why-wrote" data-testid="what-you-wrote">
      <h4>What you wrote</h4>
      <p className="why-wrote__words">{words}</p>
      <p className="quiet-line">{compareLine(found, besides)}</p>
    </div>
  );
}
