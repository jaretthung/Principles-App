"use client";
import { useEffect, useLayoutEffect } from "react";
import { useSearchParams } from "next/navigation";
import { opensPanel, panelHistory } from "@/lib/panel-history";

/**
 * Keeps lib/panel-history.ts told of the browser's own Back and Forward and of every URL the page shows, so Close knows
 * how far back the page without a panel is. Every page with links that open a panel (data-panel-link) holds one of
 * these; the taps on them are heard from earlier on (hearPanelLinks).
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
    const onPop = () => panelHistory.traversed();
    window.addEventListener("popstate", onPop);
    window.addEventListener("pagehide", panelHistory.left);
    return () => {
      window.removeEventListener("popstate", onPop);
      window.removeEventListener("pagehide", panelHistory.left);
    };
  }, []);
  return null;
}
