"use client";
import { useEffect, useState } from "react";
import { CALL_RECORDED, REVEALED, revealedOn, reveal } from "@/lib/hide-why";

/**
 * Holds an explanation back while the reader has asked to write their call
 * first (html[data-hide-why]; see lib/hide-why.ts). It opens, and stays open
 * in this browser, once a call is recorded on that card (which also opens the
 * day's own cause), or on request. CSS does the hiding, so a server render and
 * a page without JavaScript show everything.
 */
export function WhyGate({ date, revealKey, bar = true, testId, children }: {
  date: string;
  revealKey: string;
  /** false: a later part of the same explanation, hidden quietly; the first gate carries the bar. */
  bar?: boolean;
  testId?: string;
  children: React.ReactNode;
}) {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    const check = () => setOpen(revealedOn(date).has(revealKey));
    check();
    window.addEventListener(CALL_RECORDED, check);
    window.addEventListener(REVEALED, check);
    return () => { window.removeEventListener(CALL_RECORDED, check); window.removeEventListener(REVEALED, check); };
  }, [date, revealKey]);
  return (
    <div className="why-gate" data-open={open ? "" : undefined} data-testid={testId ?? (bar ? "why-gate" : "why-gate-more")}>
      {bar && (
        <p className="why-gate__bar">
          Explanation hidden until you record a call.{" "}
          <button type="button" className="button button--quiet" onClick={() => { reveal(date, [revealKey]); setOpen(true); }}>
            Show it
          </button>
        </p>
      )}
      <div className="why-gate__body">{children}</div>
    </div>
  );
}

/** Marks the day's tiles whose explanation is open, so their one-line cause shows again. */
export function RevealedTiles({ date }: { date: string }) {
  useEffect(() => {
    const mark = () => {
      const open = revealedOn(date);
      for (const t of document.querySelectorAll<HTMLElement>("article.tile[data-card-id]")) {
        t.toggleAttribute("data-revealed", open.has(t.dataset.cardId ?? ""));
      }
    };
    mark();
    window.addEventListener(CALL_RECORDED, mark);
    window.addEventListener(REVEALED, mark);
    return () => { window.removeEventListener(CALL_RECORDED, mark); window.removeEventListener(REVEALED, mark); };
  }, [date]);
  return null;
}
