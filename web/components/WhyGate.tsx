"use client";
import { useEffect, useRef, useState } from "react";
import { CALL_RECORDED, REVEALED, markLive, revealedOn, reveal } from "@/lib/hide-why";

/**
 * What the bar offers while the explanation is hidden:
 *  - "record": a call can be saved here, so both ways forward are equal buttons;
 *  - "decide": it can't (synthetic copy, an invited reader, a card with no single fund or stock),
 *    so the reader decides in their head, then shows it;
 *  - "day": the day's own cause, at the top of the day, where there is no call to make.
 */
export type GateBar = "record" | "decide" | "day";

const SHOW = "Show the explanation";

/**
 * Holds an explanation back while practice mode is on (html[data-hide-why];
 * see lib/hide-why.ts). It opens, and stays open in this browser, once a call
 * is recorded on that card (which also opens the day's own cause), or on
 * request. CSS does the hiding with display:none, so hidden text is out of the
 * accessibility tree too, and a page without JavaScript shows everything.
 *
 * When the reader opens it, focus moves to `focusId` (the "Why it moved"
 * heading), so they land on the answer they asked for.
 */
export function WhyGate({ date, revealKey, bar, focusId, callId, canCall = true, children }: {
  date: string;
  revealKey: string;
  /** Which bar to show; none for a later part of the same explanation, hidden quietly with the first. */
  bar?: GateBar;
  /** The heading to move focus to when the reader opens it. */
  focusId?: string;
  /** The call form's section, for "Record your call to see why". */
  callId?: string;
  /** The day bar: whether this reader can record a call at all, so it only promises what is true. */
  canCall?: boolean;
  children: React.ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const wasOpen = useRef<boolean | null>(null);
  // Set when the reader opens it here; the move happens once the open state is on screen (the effect below).
  const goThere = useRef(false);
  useEffect(() => {
    // From here on the page's code answers the buttons; the head script stands down (lib/hide-why.ts).
    markLive();
    const check = () => {
      const now = revealedOn(date).has(revealKey);
      // Opened by the reader on this page (not already open when it loaded), while it was hidden: go to it.
      if (now && wasOpen.current === false && focusId && document.documentElement.hasAttribute("data-hide-why")) goThere.current = true;
      wasOpen.current = now;
      setOpen(now);
    };
    check();
    window.addEventListener(CALL_RECORDED, check);
    window.addEventListener(REVEALED, check);
    return () => { window.removeEventListener(CALL_RECORDED, check); window.removeEventListener(REVEALED, check); };
  }, [date, revealKey, focusId]);
  // After the commit that shows it: a hidden heading can't take focus, and an update made from another effect (a
  // saved call) can commit after the next frame, so this waits for the render rather than for a frame.
  useEffect(() => {
    if (!open || !goThere.current || !focusId) return;
    goThere.current = false;
    const h = document.getElementById(focusId);
    h?.focus({ preventScroll: true });
    h?.scrollIntoView({ block: "start" });
  }, [open, focusId]);

  // data-why-*: the head script answers these before (or without) the page's code.
  const show = (
    <button type="button" className="button button--outline" data-testid="why-show" data-why-show="" data-why-focus={focusId}
      onClick={() => reveal(date, [revealKey])}>{SHOW}</button>
  );
  const toCall = () => {
    const call = callId ? document.getElementById(callId) : null;
    call?.scrollIntoView({ block: "start" });
    call?.querySelector<HTMLElement>("input:not([type=hidden]):not(:disabled), select:not(:disabled)")?.focus({ preventScroll: true });
  };

  return (
    <div className="why-gate" data-open={open ? "" : undefined} data-why-date={date} data-why-key={revealKey} data-testid={bar ? "why-gate" : "why-gate-more"}>
      {bar && (
        <div className="why-gate__bar" data-bar={bar} data-testid="why-bar">
          {bar === "record" && (
            <>
              <button type="button" className="button button--outline" data-testid="why-record" data-why-call={callId} onClick={toCall}>Record your call to see why</button>
              {show}
            </>
          )}
          {bar === "decide" && (
            <>
              <p>Decide what you think happens next, then show the explanation.</p>
              {show}
            </>
          )}
          {bar === "day" && (
            <>
              <p>{canCall
                ? "Practice mode: the day’s cause stays hidden until you make a call on a card, or choose to show it."
                : "Practice mode: the day’s cause stays hidden until you choose to show it."}</p>
              {show}
            </>
          )}
        </div>
      )}
      <div className="why-gate__body">{children}</div>
    </div>
  );
}

/**
 * The principles a release tested, held back in practice mode behind their count (a fact) and a Show. The same
 * reveal and storage as the cards' gates ("release:<event_key>" among the day's opened keys), and the same head-script
 * answer to Show, so it opens without the page's code too. With practice mode off, or without JavaScript, the lines
 * show outright and there is no bar.
 */
export function PrinciplesGate({ date, revealKey, count, focusId, children }: {
  date: string; revealKey: string; count: string; focusId: string; children: React.ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const wasOpen = useRef<boolean | null>(null);
  const goThere = useRef(false);
  useEffect(() => {
    markLive();
    const check = () => {
      const now = revealedOn(date).has(revealKey);
      if (now && wasOpen.current === false && document.documentElement.hasAttribute("data-hide-why")) goThere.current = true;
      wasOpen.current = now;
      setOpen(now);
    };
    check();
    window.addEventListener(REVEALED, check);
    return () => window.removeEventListener(REVEALED, check);
  }, [date, revealKey]);
  useEffect(() => {
    if (!open || !goThere.current) return;
    goThere.current = false;
    document.getElementById(focusId)?.focus({ preventScroll: true });
  }, [open, focusId]);
  return (
    <div className="why-gate why-gate--inline" data-open={open ? "" : undefined} data-why-date={date} data-why-key={revealKey} data-testid="tested-gate">
      <p className="why-gate__bar" data-bar="tested" data-testid="tested-bar">
        <span data-testid="tested-count">{count}</span>{" "}
        <button type="button" className="link-button" data-testid="tested-show" data-why-show="" data-why-focus={focusId}
          onClick={() => reveal(date, [revealKey])}>
          Show<span className="visually-hidden"> the principles this release tested</span>
        </button>
      </p>
      <div className="why-gate__body">{children}</div>
    </div>
  );
}

/** Marks the day's tiles whose explanation is open, so their written title and one-line cause show again. */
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

/**
 * Marks a card's lines away from the day page ([data-why-card], on /principles) whose card this browser has revealed
 * on that day, as the head script does on load; this also covers arriving by a client-side link, where it doesn't run.
 */
export function RevealedLinks({ date }: { date: string }) {
  useEffect(() => {
    const mark = () => {
      const open = revealedOn(date);
      for (const c of document.querySelectorAll<HTMLElement>("[data-why-card][data-why-date]")) {
        if (c.dataset.whyDate === date) c.toggleAttribute("data-revealed", open.has(c.dataset.whyKey ?? ""));
      }
    };
    mark();
    window.addEventListener(REVEALED, mark);
    return () => window.removeEventListener(REVEALED, mark);
  }, [date]);
  return null;
}
