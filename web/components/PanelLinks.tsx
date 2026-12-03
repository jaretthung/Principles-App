"use client";
import { useEffect } from "react";
import { useSearchParams } from "next/navigation";
import { panelHistory } from "@/lib/panel-history";

/**
 * Counts in-page clicks on links that open the detail panel (data-panel-link),
 * and starts the count again whenever the page shows without a panel (after
 * Close, or after the browser's own Back).
 */
export function PanelLinks() {
  const params = useSearchParams();
  // Every panel the pages open: a card, a reference section, a claim, an event (?case= only ever rides with ?card=).
  const open = params.has("card") || params.has("ref") || params.has("claim") || params.has("event");
  useEffect(() => { if (!open) panelHistory.reset(); }, [open]);
  useEffect(() => {
    const onClick = (e: MouseEvent) => {
      if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      if ((e.target as Element | null)?.closest?.("a[data-panel-link]")) panelHistory.opened();
    };
    // Capture phase: next/link prevents the default in its own handler, so by the bubble phase every
    // panel link looks prevented. Here nothing has run yet, so there is nothing to check for.
    document.addEventListener("click", onClick, true);
    return () => document.removeEventListener("click", onClick, true);
  }, []);
  return null;
}
