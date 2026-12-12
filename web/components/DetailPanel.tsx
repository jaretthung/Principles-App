"use client";
import { useEffect, useRef, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { panelHistory } from "@/lib/panel-history";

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
export function DetailPanel({
  closeHref, returnTo, label, children,
}: { closeHref: string; returnTo?: string; label: string; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  const router = useRouter();

  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    // This runs once the page's code has loaded, which on a slow phone is after the reader has started: what they
    // did meanwhile stays done. The control they are in keeps the focus (typing goes on into it), and nothing scrolls,
    // so the sheet stays where they scrolled it and a tap already under way lands where it began.
    const a = document.activeElement;
    const theirs = a instanceof HTMLElement && a !== d && d.contains(a) ? a : null;
    // Nor does the sheet arrive twice: closing and reopening it restarts its slide-in, so the new one goes on from
    // where the first had got to, and a sheet already in place stays in place. getAnimations() without subtree lists
    // the sheet's own only (its slide-in): not its contents' (a link's pending mark) and not its ::backdrop's.
    // With reduced motion it has none, so nothing is read or set.
    const slide = d.getAnimations()[0]?.currentTime;
    // Where the sheet is scrolled to now. Closing and reopening it keeps that (sheet-hydration.spec.ts checks it).
    const at = d.scrollTop;
    if (d.open) d.close();
    d.showModal();
    for (const s of d.getAnimations()) if (slide === undefined) s.finish(); else if (slide !== null) s.currentTime = slide;
    // Otherwise the heading, not the first link: a reader starts at the top.
    (theirs ?? document.getElementById("panel-title"))?.focus({ preventScroll: true });
    // An address with a place in it opens there. A sheet already scrolled is left as it is: on a full load the browser
    // has scrolled it to the place itself before this runs, and the reader may have scrolled on from there. Only a
    // sheet still at its top (opened here, or before the browser got to the place) is taken to it. If the page's code
    // changes the sheet's height above the place, a scrolled sheet is not re-anchored either: what is on screen stays.
    // Known limit: a reader who scrolled back to the very top before the code ran is taken to the place.
    const hash = location.hash.slice(1);
    if (hash && at === 0) document.getElementById(decodeURIComponent(hash))?.scrollIntoView();
    return () => {
      // Back to the tile that opened it, once the page shows without the panel.
      if (!returnTo) return;
      requestAnimationFrame(() => {
        const t = document.getElementById(returnTo);
        (t?.querySelector<HTMLElement>("a[data-panel-link]") ?? t)?.focus();
      });
    };
  }, [returnTo]);

  const close = () => {
    const n = panelHistory.take();
    if (n > 0) history.go(-n);
    else router.replace(closeHref, { scroll: false });
  };

  return (
    <dialog
      ref={ref}
      open
      className="detail"
      aria-labelledby="panel-title"
      data-testid="detail-panel"
      onCancel={(e) => { e.preventDefault(); close(); }}
      onClick={(e) => { if (e.target === e.currentTarget) close(); }}
    >
      <div className="detail__bar">
        <span className="detail__label">{label}</span>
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
