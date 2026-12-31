"use client";
import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { CALL_RECORDED, DAY_KEY, MARKED, REVEALED, cardsLeft, dayOpenOn, markLive, markRevealed, revealedOn, reveal } from "@/lib/hide-why";
import { bringIntoView } from "@/lib/panel-place";

/**
 * What the bar offers while the explanation is hidden:
 *  - "ask": the card asks why it moved (components/NameCause.tsx): the way to that box, beside the explanation;
 *  - "record": a call can be saved here, so both ways forward are equal buttons;
 *  - "decide": it can't (synthetic copy, an invited reader, a card with no single fund or stock),
 *    or it would be about now and not about the card's day, which is over, so the reader decides in their head, then
 *    shows it;
 *  - "day": the day's own story, at the top of the day (none when code wrote it: it holds no cause);
 *  - "event": in an event's panel, why it mattered and how today's moves fit its chain, which wait with the day's story.
 */
export type GateBar = "ask" | "record" | "decide" | "day" | "event";

const SHOW = "Show the explanation";
const SHOW_REST = "Show the rest";

/**
 * Holds an explanation back while practice mode is on (html[data-hide-why];
 * see lib/hide-why.ts). A card's opens, and stays open in this browser, once a
 * call is recorded on that card, or on request. The day's own story (DAY_KEY)
 * opens on request, or once every card of the day (`dayCards`) is open; its bar
 * says how many are not. CSS does the hiding with display:none, so hidden text
 * is out of the accessibility tree too, and a page without JavaScript shows
 * everything.
 *
 * When the reader opens it, focus moves to `focusId` (the "Why it moved"
 * heading), so they land on the answer they asked for.
 */
export function WhyGate({ date, revealKey, bar, focusId, callId, canCall = true, over = false, askId, dayCards = [], holds = "why", practise, noCause = false, className, children }: {
  date: string;
  revealKey: string;
  /** The day's card ids, for the day's own story (DAY_KEY): it opens once all of them are open. */
  dayCards?: readonly string[];
  /** What the event bar says it holds back: why it mattered and the chain, or (no written words on it) only the chain. */
  holds?: "why" | "chain";
  /** The event bar: the page that asks the reader first (app/days/[date]/practice), beside Show. */
  practise?: string;
  /** Nothing written, held back, or written by code: a card's bar promises the rest of the card, not an explanation, and an event's names no story that waits with it. */
  noCause?: boolean;
  className?: string;
  /** A card's day is over: a call made now says nothing about that day, so the lead asks why it moved, not what comes next. */
  over?: boolean;
  /** Which bar to show; none for a later part of the same explanation, hidden quietly with the first. */
  bar?: GateBar;
  /** The heading to move focus to when the reader opens it. */
  focusId?: string;
  /** The box that asks why it moved, for "Name the cause first". */
  askId?: string;
  /** The call form's section, for "Record your call to see why". */
  callId?: string;
  /** The day bar: whether this reader can record a call at all, so it only promises what is true. */
  canCall?: boolean;
  children: React.ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const isDay = revealKey === DAY_KEY;
  // The server renders every card as still to open; the head script and this effect say how many really are.
  const [left, setLeft] = useState(dayCards.length);
  const wasOpen = useRef<boolean | null>(null);
  // Set when the reader opens it here; the move happens once the open state is on screen (the effect below).
  const goThere = useRef(false);
  // A call recorded just now opened it: what came of the sending stands right above, and is shown with it.
  const byCall = useRef(false);
  // A day gate opens for more than its own Show (the last card's, or another day gate's on the page): it moves focus
  // only when its own Show was clicked, so the reader is never pulled away from the card or panel they are in.
  const asked = useRef(false);
  const cardsKey = dayCards.join(" ");
  useEffect(() => {
    // From here on the page's code answers the buttons; the head script stands down (lib/hide-why.ts).
    markLive();
    const cards = cardsKey ? cardsKey.split(" ") : [];
    const check = (e?: Event) => {
      const now = isDay ? dayOpenOn(date, cards) : revealedOn(date).has(revealKey);
      if (isDay) setLeft(cardsLeft(date, cards));
      // Opened by the reader on this page (not already open when it loaded), while it was hidden: go to it.
      if (now && wasOpen.current === false && focusId && (!isDay || asked.current) && document.documentElement.hasAttribute("data-hide-why")) goThere.current = true;
      wasOpen.current = now;
      if (e?.type === CALL_RECORDED) byCall.current = goThere.current;
      setOpen(now);
    };
    check();
    window.addEventListener(CALL_RECORDED, check);
    window.addEventListener(REVEALED, check);
    return () => { window.removeEventListener(CALL_RECORDED, check); window.removeEventListener(REVEALED, check); };
  }, [date, revealKey, focusId, isDay, cardsKey]);
  // After the commit that shows it: a hidden heading can't take focus, and an update made from another effect (a
  // saved call) can commit after the next frame, so this waits for the render rather than for a frame.
  useEffect(() => {
    if (!open || !goThere.current || !focusId) return;
    goThere.current = false;
    const h = document.getElementById(focusId), sheet = h?.closest("dialog");
    const said = byCall.current ? [...(h?.closest(".detail-card")?.querySelectorAll(".call__saved") ?? [])].at(-1) : undefined;
    byCall.current = false;
    h?.focus({ preventScroll: true });
    if (!h || !said || !sheet) {
      // Not returned: newer browsers answer a scroll with a promise, and React would take that for this effect's clean-up.
      h?.scrollIntoView({ block: "start" });
      return;
    }
    return bringIntoView(() => {
      said.scrollIntoView({ block: "start" });
      // Only where both fit: what has the focus never stands off the screen.
      if (h.getBoundingClientRect().bottom > sheet.getBoundingClientRect().bottom) h.scrollIntoView({ block: "start" });
    });
  }, [open, focusId]);

  // data-why-*: the head script answers these before (or without) the page's code.
  const show = (
    <button type="button" className="button button--outline" data-testid="why-show" data-why-show="" data-why-focus={focusId}
      onClick={() => { asked.current = true; reveal(date, [revealKey]); }}>{noCause && bar !== "event" ? SHOW_REST : SHOW}</button>
  );
  /** Down to a part of the card that takes an answer, and into its first field. */
  const goTo = (partId?: string) => () => {
    const part = partId ? document.getElementById(partId) : null;
    part?.scrollIntoView({ block: "start" });
    part?.querySelector<HTMLElement>("input:not([type=hidden]):not(:disabled), select:not(:disabled), textarea")?.focus({ preventScroll: true });
  };

  // The derived rule, as a fact the reader can check: how many of the day's cards are still to open.
  const count = isDay && dayCards.length > 0 && (bar === "day" || bar === "event") ? (
    <p className="why-gate__left" data-testid="why-left">
      {/* Text the head script may set before the page's code runs (lib/hide-why.ts), so no hydration warning. */}
      <span data-why-left="" suppressHydrationWarning>{left}</span> of {dayCards.length} {dayCards.length === 1 ? "card" : "cards"} still
      to {canCall ? "call or show" : "show"}.
    </p>
  ) : null;
  const withStory = noCause ? "" : " with the day’s story";
  const until = canCall ? "until you have called or shown every card, or choose to show it" : "until you have shown every card, or choose to show it";

  return (
    <div className={className ? `why-gate ${className}` : "why-gate"} data-open={open ? "" : undefined} data-why-date={date} data-why-key={revealKey}
      data-testid={bar ? "why-gate" : "why-gate-more"}>
      {/* "decide" and "record" stand only where no explanation is written: a card that has one asks for a cause ("ask"). */}
      {/* In its own place in the card, not in the pinned bar: pinned, it would cover two more lines of the card's facts. */}
      {bar === "decide" && <p className="why-gate__lead" data-testid="why-lead">Decide {over ? "why you think it moved" : "what you think happens next"}, then show the rest.</p>}
      {bar && (
        <div className="why-gate__bar" data-bar={bar} data-testid="why-bar">
          {bar === "ask" && (
            <>
              <button type="button" className="button button--outline" data-testid="why-name" data-why-call={askId} onClick={goTo(askId)}>Name the cause first</button>
              {show}
            </>
          )}
          {bar === "record" && (
            <>
              <button type="button" className="button button--outline" data-testid="why-record" data-why-call={callId} onClick={goTo(callId)}>Record your call to see more</button>
              {show}
            </>
          )}
          {bar === "decide" && show}
          {bar === "day" && (
            <>
              <p>Practice mode: the day’s story stays hidden {until}.</p>
              {count}
              {show}
            </>
          )}
          {bar === "event" && (
            <>
              <p>
                {holds === "why"
                  ? <>Practice mode: why it mattered, and how this day’s moves fit its usual chain, stay hidden{withStory} {until}.</>
                  : <>Practice mode: how this day’s moves fit its usual chain stays hidden{withStory} {until}.</>}
              </p>
              {count}
              {practise && <Link className="button button--outline" href={practise} prefetch={false} data-testid="practise-link">Name the usual moves first</Link>}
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

/**
 * One answer about a principle (why it should work, how often it held, when it fails), under its own heading, held back
 * in practice mode behind a Show. It is asked again each time the principle is opened: nothing is stored, and the open
 * state goes when the panel does. The parts of the record that stand further down the panel carry data-why-with="record"
 * and follow this gate's state in CSS (globals.css), so one Show opens them all, before the page's code runs too.
 */
export function OnceGate({ part, what, focusId, children }: {
  part: "chain" | "record" | "fails";
  /** What Show shows, for its name: "Show when it fails". */
  what: string;
  /** The heading above, which stays in view: focus goes there when the button goes. */
  focusId: string;
  children: React.ReactNode;
}) {
  const [open, setOpen] = useState(false);
  useEffect(() => { markLive(); }, []);
  useEffect(() => {
    if (open) document.getElementById(focusId)?.focus({ preventScroll: true });
  }, [open, focusId]);
  return (
    <div className="why-gate why-gate--once" data-open={open ? "" : undefined} data-why-once={part} data-testid={`once-${part}`}>
      <div className="why-gate__bar" data-bar="once">
        <button type="button" className="button button--outline" data-testid={`show-${part}`} data-why-show="" data-why-focus={focusId}
          onClick={() => setOpen(true)}>
          Show<span className="visually-hidden"> {what}</span>
        </button>
      </div>
      <div className="why-gate__body">{children}</div>
    </div>
  );
}

/**
 * The one way the page's code marks what this browser has opened on the nodes that carry it as an attribute (a
 * card's tile and its panel, a card's lines on the principles page, the day itself; lib/hide-why.ts MARKED). It
 * marks them when one mounts, however it arrived: a page load, a tile or link clicked (a client-side navigation,
 * where the head script does not run again), a panel opened; and when an explanation is opened or a call recorded.
 * Mounted once, in the layout. A MutationObserver answers before the browser paints the new node, so a card the
 * reader already opened never shows the pack's sentence first.
 */
export function RevealMarks() {
  useEffect(() => {
    markRevealed();
    const holds = (n: Node) => n instanceof Element && (n.matches(MARKED) || n.querySelector(MARKED) !== null);
    const seen = new MutationObserver((records) => {
      // A new node to mark, or the day's own attributes changed (the same element reused for another day).
      if (records.some((r) => r.type === "attributes" || [...r.addedNodes].some(holds))) markRevealed();
    });
    // markRevealed sets data-revealed and data-day-open, which are not watched, so it never wakes itself.
    seen.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ["data-day", "data-day-cards", "data-card-id", "data-why-key", "data-why-date"] });
    window.addEventListener(CALL_RECORDED, markRevealed);
    window.addEventListener(REVEALED, markRevealed);
    return () => {
      seen.disconnect();
      window.removeEventListener(CALL_RECORDED, markRevealed);
      window.removeEventListener(REVEALED, markRevealed);
    };
  }, []);
  return null;
}
