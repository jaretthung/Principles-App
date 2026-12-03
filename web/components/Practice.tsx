"use client";
import { useEffect, useState } from "react";
import { PRACTICE_CHANGED, markLive, practiceOn, setHideWhy } from "@/lib/hide-why";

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
export function PracticeLine({ canCall }: { canCall: boolean }) {
  return (
    <div className="practice" data-testid="practice">
      <p className="practice__on" data-testid="practice-on">
        {canCall
          ? "Practice mode is on: causes stay hidden until you make a call or choose to show them."
          : "Practice mode is on: causes stay hidden until you choose to show them."}
      </p>
      <PracticeSwitch />
    </div>
  );
}
