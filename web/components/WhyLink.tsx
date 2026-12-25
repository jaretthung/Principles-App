"use client";

/**
 * From the top of a card to its "Why it moved", in place: the heading takes the focus, so a keyboard or screen-reader
 * user carries on from there. It never becomes an entry in the browser's history, which Close counts back over to find
 * the page behind the panel. Until the page's code runs the head script answers it the same way (lib/hide-why.ts);
 * without JavaScript it is an ordinary #fragment link.
 */
export function WhyLink({ to }: { to: string }) {
  return (
    <a
      href={`#${to}`} data-why-jump={to} data-testid="why-jump"
      onClick={(e) => {
        // A new tab or window: the browser's own.
        if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
        const h = document.getElementById(to);
        if (!h) return;
        e.preventDefault();
        h.focus({ preventScroll: true });
        h.scrollIntoView({ block: "start" });
      }}
    >
      Read why it moved
    </a>
  );
}
