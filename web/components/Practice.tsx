"use client";
import { useEffect, useState } from "react";
import { PRACTICE_CHANGED, markLive, practiceOn, setHideWhy } from "@/lib/hide-why";
import { Term } from "@/components/Term";

/**
 * The practice-mode switch. Its look follows html[data-hide-why], which the
 * head script sets before first paint, so it is right from the first frame;
 * its state for assistive tech follows once the page's code runs. Every
 * switch on the page moves together. Without JavaScript it is not shown
 * (CSS: html:not([data-js])), since nothing is hidden then.
 */
export function PracticeSwitch() {
  // Practice mode is on unless turned off, so "on" is the right first answer for nearly every reader.
  const [on, setOn] = useState(true);
  useEffect(() => {
    markLive();
    const sync = () => setOn(practiceOn());
    sync();
    window.addEventListener(PRACTICE_CHANGED, sync);
    return () => window.removeEventListener(PRACTICE_CHANGED, sync);
  }, []);
  return (
    <button
      type="button" role="switch" aria-checked={on} className="practice-switch" data-testid="practice-switch" data-practice-switch=""
      onClick={() => setHideWhy(!practiceOn())}
    >
      <span className="practice-switch__track" aria-hidden="true"><span className="practice-switch__knob" /></span>
      Practice mode
    </button>
  );
}

/**
 * At the top of the day's cards: the switch, and while practice mode is on one
 * line saying what it does. It mentions a call only to a reader who can record one. The tiles then simply leave their cause line out.
 */
export function PracticeLine({ canCall, noCause = false }: {
  canCall: boolean;
  /** The day has no cause to hold back (nothing written, held back, or written by code), so the line promises none. */
  noCause?: boolean;
}) {
  return (
    <div className="practice" data-testid="practice">
      <p className="practice__on" data-testid="practice-on">
        <Term id="practice-mode">Practice mode</Term> is on: {noCause ? "what else happened that day stays" : "causes stay"} hidden until you
        {canCall ? " make a call or" : ""} choose to show {noCause ? "it" : "them"}.
      </p>
      <PracticeSwitch />
    </div>
  );
}

/**
 * The same line and switch for the principles: on the list, where the records wait, and in an opened principle, whose
 * answers each wait behind their own Show (components/WhyGate.tsx, OnceGate).
 */
export function PrinciplesPractice({ at }: { at: "list" | "principle" }) {
  return (
    <div className="practice practice--principles" data-testid={`practice-${at}`}>
      <p className="practice__on" data-testid="practice-on">
        <Term id="practice-mode">Practice mode</Term> is on:{" "}
        {at === "list"
          ? "how often each principle held stays hidden until you open it and choose to show it."
          : "think each part through, then show it."}
      </p>
      <PracticeSwitch />
    </div>
  );
}
