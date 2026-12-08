"use client";
import { useLayoutEffect, useRef, useSyncExternalStore, type ReactNode } from "react";

/** The width at and above which the fold starts open. Kept in step with the CSS rule that hides its summary. */
export const WIDE_FOLD_QUERY = "(min-width: 48rem)";

const noSubscribe = () => () => {};

/** Opens the fold when the screen is wide or the address lands on its section, and marks it decided. */
function decideScript(id: string, anchor: string): string {
  const s = JSON.stringify;
  return `(function(){var d=document.getElementById(${s(id)});if(!d||d.hasAttribute("data-decided"))return;` +
    `if(matchMedia(${s(WIDE_FOLD_QUERY)}).matches||location.hash===${s(`#${anchor}`)})d.open=true;d.setAttribute("data-decided","")})()`;
}

/**
 * A fold that starts closed on a phone and open on a wider screen, decided before the first paint either way.
 *
 * On a full load, a script right after the summary opens it while the page is still being parsed, so it is never
 * painted closed and then opened. That script is in the server's HTML only: React never runs a script it renders on
 * the client, so on a client navigation from another page the layout effect decides instead, before that paint.
 * After that the reader's own toggle wins: a resize does not change it, and re-renders (another window, driver or
 * view) keep it, because nothing here sets `open` as a prop. A same-page link to the section opens it. Without
 * script it stays closed and its summary opens it.
 */
export function WideFold({
  id, anchor, summary, testId, children,
}: { id: string; anchor: string; summary: string; testId?: string; children: ReactNode }) {
  const ref = useRef<HTMLDetailsElement>(null);
  // True while rendered on the server and while hydrating, false on a client render.
  const fromServer = useSyncExternalStore(noSubscribe, () => false, () => true);

  useLayoutEffect(() => {
    const fold = ref.current;
    if (!fold) return;
    if (!fold.hasAttribute("data-decided")) {
      if (window.matchMedia(WIDE_FOLD_QUERY).matches || window.location.hash === `#${anchor}`) fold.open = true;
      fold.setAttribute("data-decided", "");
    }
    const onHash = () => { if (window.location.hash === `#${anchor}`) fold.open = true; };
    // Before the browser follows the link, so it scrolls to the section with the fold already open.
    const onClick = (e: MouseEvent) => {
      const a = e.target instanceof Element ? e.target.closest("a[href]") : null;
      if (a?.getAttribute("href") === `#${anchor}`) fold.open = true;
    };
    window.addEventListener("hashchange", onHash);
    document.addEventListener("click", onClick, true);
    return () => {
      window.removeEventListener("hashchange", onHash);
      document.removeEventListener("click", onClick, true);
    };
  }, [anchor]);

  return (
    // `open` and data-decided are set outside React, before it hydrates.
    <details ref={ref} id={id} className="wide-fold" data-testid={testId} suppressHydrationWarning>
      <summary className="wide-fold__summary">{summary}</summary>
      {fromServer && <script dangerouslySetInnerHTML={{ __html: decideScript(id, anchor) }} />}
      {children}
    </details>
  );
}
