"use client";
import { useLayoutEffect, useRef, type ReactNode } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { panelHistory } from "@/lib/panel-history";
import { placeHere, putBack } from "@/lib/panel-place";
import { LinkPending } from "./LinkPending";

/**
 * A card's or a reference section's detail, over the day page: a side
 * panel on wide screens, a full-screen sheet on phones. Its URL is real
 * (?card= or ?ref=), so Back, refresh and sharing work, and without
 * JavaScript the server renders it open with a plain "Close" link.
 *
 * With JavaScript it becomes a modal <dialog>: focus moves to its heading
 * (or stays on a control in it the reader is already using), Escape or the
 * backdrop closes it, and focus returns to what opened it.
 */
/**
 * How long after the panel is put on screen a press on the page's dark cover does nothing, in ms. What opened the panel
 * can lie right under that cover (a tile on a wide screen), and so does the second press of a double click on it, which
 * would close what the first had just opened. Only the cover waits: Close, Escape and Back act at once.
 */
const COVER_WAITS = 500;

/** A neighbour the panel's bar links to (Previous card and Next card, or an event's): where it goes and what it is called. */
export interface PanelStep { href: string; name: string }

export function DetailPanel({
  closeHref, returnTo, label, day, prev, next, of = "card", children,
}: { closeHref: string; returnTo?: string; label: string;
  /** The day it belongs to, in words: on a phone the sheet covers the page's own heading. */
  day?: string; prev?: PanelStep | null; next?: PanelStep | null;
  /** What the neighbours are, in the links' own words. */
  of?: "card" | "event"; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  const router = useRouter();
  /** A part of the page behind that a link in the panel leads to (data-close-to), in place of what opened the panel. */
  const leadsTo = useRef<string | null>(null);
  /** When this panel was put over the page, by the clock a press is stamped with. Once: an effect run again keeps it. */
  const shown = useRef<number | null>(null);

  // Before the panel is painted, not after: a dialog on screen that is not modal yet doesn't hear Escape, and one pressed
  // in that moment was lost, with the panel left open. A loading page or a Suspense boundary put above the panel would
  // change when this runs: whoever adds one looks at this again.
  useLayoutEffect(() => {
    const d = ref.current;
    if (!d) return;
    // This runs once the page's code has loaded, which on a slow phone is after the reader has started: what they
    // did meanwhile stays done. The control they are in keeps the focus (typing goes on into it), and nothing scrolls,
    // so the sheet stays where they scrolled it and a tap already under way lands where it began.
    const a = document.activeElement;
    const theirs = a instanceof HTMLElement && a !== d && d.contains(a) ? a : null;
    const address = location.href;
    // Nor does the sheet arrive twice: closing and reopening it restarts its slide-in, so the new one goes on from
    // where the first had got to, and a sheet already in place stays in place. getAnimations() without subtree lists
    // the sheet's own only (its slide-in): not its contents' (a link's pending mark) and not its ::backdrop's.
    // With reduced motion it has none, so nothing is read or set.
    const slide = d.getAnimations()[0]?.currentTime;
    // Where the sheet is scrolled to now. Closing and reopening it keeps that (sheet-hydration.spec.ts checks it).
    const at = d.scrollTop;
    // A term's explanation the reader has open in the sheet (components/Term.tsx): the next two lines close it. One open
    // on the page behind stays closed: over a modal sheet it could be seen but not used.
    const reading = d.querySelector<HTMLElement>(".gloss-pop:popover-open");
    if (d.open) d.close();
    d.showModal();
    shown.current ??= performance.now();
    for (const s of d.getAnimations()) if (slide === undefined) s.finish(); else if (slide !== null) s.currentTime = slide;
    // An address with a place in it opens there. A sheet already scrolled is left as it is: on a full load the browser
    // has scrolled it to the place itself before this runs, and the reader may have scrolled on from there. Only a
    // sheet still at its top (opened here, or before the browser got to the place) is taken to it. If the page's code
    // changes the sheet's height above the place, a scrolled sheet is not re-anchored either: what is on screen stays.
    // Known limit: a reader who scrolled back to the very top before the code ran is taken to the place.
    const hash = location.hash.slice(1);
    if (hash && at === 0) document.getElementById(decodeURIComponent(hash))?.scrollIntoView();
    // Come back to by Back or Forward, it stands where the reader left it by a link in it (lib/panel-place.ts), unless
    // they have already begun on it.
    const place = at === 0 && !theirs && !reading ? placeHere() : null;
    const heading = () => document.getElementById("panel-title");
    let stop = place ? putBack(d, place, heading) : undefined;
    // A page the browser kept whole and brings back draws no panel anew. WebKit puts the panel to its top just after it
    // has said so, so the place waits a frame.
    const kept = (e: PageTransitionEvent) => {
      if (!e.persisted) return;
      stop?.();
      const frame = requestAnimationFrame(() => {
        const p = placeHere(true);
        stop = p ? putBack(d, p, heading) : undefined;
      });
      stop = () => cancelAnimationFrame(frame);
    };
    window.addEventListener("pageshow", kept);
    // Otherwise the heading takes the focus, not the first link: a reader starts at the top.
    const focus = () => (theirs ?? heading())?.focus({ preventScroll: true });
    // showModal gave the first link the focus, and WebKit (Safari) then queues a scroll to whatever holds the focus when
    // that runs, preventScroll or not. If that were the heading, a scrolled sheet would go back to its top. So there the
    // heading waits for the queue: the scroll finds the first link, which is always in view, and moves nothing.
    // Putting the scroll back in the next animation frame is not enough: that frame can come after the sheet has been
    // painted at its top (it sat there for about 160 ms in local WebKit runs).
    // In development only, where React can run this twice, a scrolled sheet's heading never gets the focus: the second
    // run finds the first link holding it and takes that for the reader's own.
    let later: ReturnType<typeof setTimeout> | undefined;
    // A panel put back to its place already gives the focus itself, in the same way.
    if (theirs || d.scrollTop === 0) focus();
    else if (!place) {
      const given = document.activeElement;
      later = setTimeout(() => { if (document.activeElement === given) focus(); }, 0);
    }
    // Open again, by the word it belongs to: that is what it stands beside, and what a second press on the word closes.
    if (reading) reading.showPopover({ source: d.querySelector<HTMLElement>(`.term-pop[popovertarget="${reading.id}"]`) ?? undefined });
    return () => {
      clearTimeout(later);
      stop?.();
      window.removeEventListener("pageshow", kept);
      // Back to the tile that opened it, or on to where a link led, once the page shows without the panel.
      const on = leadsTo.current;
      if (!on && !returnTo) return;
      requestAnimationFrame(() => {
        // Another panel took this one's place (Next card, or a link between a card and an event): the page behind it
        // stays as it is, its closed line closed.
        if (document.querySelector("dialog.detail[open]")) return;
        // The link that opened it, which can be screens away from the panel's own row or tile (the pinned menu's
        // "Market"). Without one, that row or tile: after Next, of what was read last.
        const t = (on ? null : panelHistory.openedBy(address)) ?? document.getElementById(on ?? returnTo!);
        // A link inside a closed line (the day's releases) opens it first: focus can't go to what isn't shown.
        const d = t?.closest("details");
        if (d && !d.open) d.open = true;
        if (on) {
          const at = t === d ? d?.querySelector("summary") : t;
          if (at && at.tabIndex < 0) at.tabIndex = -1; // a heading takes the focus only when told that it can
          at?.focus({ preventScroll: true });
          return t?.scrollIntoView({ block: "start" });
        }
        (t?.querySelector<HTMLElement>("a[data-panel-link]") ?? t)?.focus();
      });
    };
  }, [returnTo]);

  const close = (to: string | null = null) => {
    leadsTo.current = to;
    if (panelHistory.depth() === 0) return router.replace(closeHref, { scroll: false });
    // The first entry of this walk is a card's own address (a shared link, a fresh load): back to it, then the day in
    // its place, so the day shows once and Back after it leaves the cards behind.
    if (panelHistory.closeRoot()) return panelHistory.closeBack(() => router.replace(closeHref, { scroll: false }));
    panelHistory.closeBack();
  };

  return (
    <dialog
      ref={ref}
      open
      className="detail"
      aria-labelledby="panel-title"
      data-testid="detail-panel"
      onCancel={(e) => { e.preventDefault(); close(); }}
      onClick={(e) => {
        // The cover: the dialog's own box is all bar and body. When the press was made counts, not when it is heard.
        if (e.target === e.currentTarget) return e.timeStamp - (shown.current ?? 0) < COVER_WAITS ? undefined : close();
        const on = (e.target as Element).closest<HTMLElement>("a[data-close-to]");
        if (!on || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
        e.preventDefault();
        close(on.dataset.closeTo);
      }}
    >
      <div className="detail__bar">
        <span className="detail__place">
          <span className="detail__label">{label}</span>
          {day && <span className="detail__day" data-testid="panel-day">{day}</span>}
        </span>
        {(prev || next) && (
          // Each is a panel link of its own (a new entry, so Back steps through them), and opens at its top.
          <nav className="detail__steps" data-of={of === "event" ? of : undefined} aria-label={of === "event" ? "Events" : "Cards"}>
            {prev && (
              <Link className="detail__step" href={prev.href} scroll={false} prefetch={false} rel="prev" data-panel-link="" data-testid="panel-prev" aria-label={`Previous ${of}: ${prev.name}`}>
                {`Previous ${of}`}<LinkPending />
              </Link>
            )}
            {next && (
              <Link className="detail__step" href={next.href} scroll={false} prefetch={false} rel="next" data-panel-link="" data-testid="panel-next" aria-label={`Next ${of}: ${next.name}`}>
                {`Next ${of}`}<LinkPending />
              </Link>
            )}
          </nav>
        )}
        <a
          className="detail__close"
          href={closeHref}
          onClick={(e) => { e.preventDefault(); close(); }}
          data-testid="detail-close"
        >
          Close<span className="visually-hidden"> and return to the day</span>
        </a>
      </div>
      <div className="detail__body">{children}</div>
    </dialog>
  );
}
