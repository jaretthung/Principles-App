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
  const open = params.has("card") || params.has("ref") || params.has("claim");
  useEffect(() => { if (!open) panelHistory.reset(); }, [open]);
  useEffect(() => {
    const onClick = (e: MouseEvent) => {
      if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      if ((e.target as Element | null)?.closest?.("a[data-panel-link]")) panelHistory.opened();
    };
    document.addEventListener("click", onClick);
    return () => document.removeEventListener("click", onClick);
  }, []);
  return null;
}
