"use client";
import { useEffect } from "react";
import { useSearchParams } from "next/navigation";
import { panelHistory } from "@/lib/panel-history";

/**
 * Keeps lib/panel-history.ts told: in-page clicks on links that open a detail panel (data-panel-link), the browser's
 * own Back and Forward, and every URL the page shows, so Close knows how far back the page without a panel is.
 */
export function PanelLinks() {
  const params = useSearchParams();
  // Every panel the pages open: a card, a reference section, a claim, an event (?case= only ever rides with ?card=).
  const open = params.has("card") || params.has("ref") || params.has("claim") || params.has("event");
  const url = params.toString();
  useEffect(() => { panelHistory.settle(open); }, [open, url]);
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
    return () => {
      document.removeEventListener("click", onClick, true);
      window.removeEventListener("popstate", onPop);
      // Leaving for a page without panels: a depth counted here means nothing there, or on the next page with panels.
      panelHistory.reset();
    };
  }, []);
  return null;
}
