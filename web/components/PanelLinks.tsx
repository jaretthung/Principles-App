"use client";
import { useEffect, useLayoutEffect } from "react";
import { useSearchParams } from "next/navigation";
import { opensPanel, panelHistory } from "@/lib/panel-history";

/**
 * Keeps lib/panel-history.ts told: in-page clicks on links that open a detail panel (data-panel-link), the browser's
 * own Back and Forward, and every URL the page shows, so Close knows how far back the page without a panel is.
 */
export function PanelLinks() {
  const params = useSearchParams();
  const open = opensPanel(params);
  const url = params.toString();
  // In the render that puts the entry in the history, not after the next paint: a Back in between left an entry without
  // its depth, and Close, once Forward had come back to it, put the day in its place with the panels still behind.
  useLayoutEffect(() => { panelHistory.settle(open); }, [open, url]);
  // Leaving for a page without panels: a depth counted here means nothing there, or on the next page with panels. In
  // the same phase as settle, so the page left is done with before the next one settles.
  useLayoutEffect(() => () => panelHistory.reset(), []);
  useEffect(() => {
    const onClick = (e: MouseEvent) => {
      if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      if ((e.target as Element | null)?.closest?.("a[data-panel-link]")) panelHistory.opened();
    };
    const onPop = () => panelHistory.traversed();
    // Capture phase: next/link prevents the default in its own handler, so by the bubble phase every
    // panel link looks prevented. Here nothing has run yet, so there is nothing to check for.
    document.addEventListener("click", onClick, true);
    window.addEventListener("popstate", onPop);
    window.addEventListener("pagehide", panelHistory.left);
    return () => {
      document.removeEventListener("click", onClick, true);
      window.removeEventListener("popstate", onPop);
      window.removeEventListener("pagehide", panelHistory.left);
    };
  }, []);
  return null;
}
