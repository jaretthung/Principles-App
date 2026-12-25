"use client";
import { useLayoutEffect } from "react";
import { panelHistory } from "@/lib/panel-history";

/**
 * Hears each Back and Forward before the router does, and holds back one kind only: the step that Close itself takes
 * over the first card's entry (panelHistory.closeBack). Every other one goes on to the router untouched. Browsers call
 * the window's popstate listeners in the order they were added, some of them whatever phase was asked for (Chromium
 * does), so this has to be added first: it stands in the root layout, and a layout effect runs before every ordinary
 * effect of the same render, which is where the router adds its own.
 */
export function PanelPassing() {
  useLayoutEffect(() => {
    const onPop = (e: PopStateEvent) => { if (panelHistory.passing()) e.stopImmediatePropagation(); };
    window.addEventListener("popstate", onPop, true);
    return () => window.removeEventListener("popstate", onPop, true);
  }, []);
  return null;
}
