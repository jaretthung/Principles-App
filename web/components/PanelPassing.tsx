"use client";
import { useLayoutEffect } from "react";
import { panelHistory } from "@/lib/panel-history";
import { cameBack } from "@/lib/panel-place";

/**
 * Hears each Back and Forward before the router does. One kind it holds back: the step that Close itself takes over the
 * first card's entry (panelHistory.closeBack). Every other one is the reader's: it goes on to the router untouched, and
 * lib/panel-history.ts and lib/panel-place.ts are told of it first. The router can draw the card it leads to at once, and a
 * card drawn before that was known was counted as one deeper: Close then went back past the day. Browsers call
 * the window's popstate listeners in the order they were added, some of them whatever phase was asked for (Chromium
 * does), so this has to be added first: it stands in the root layout, and a layout effect runs before every ordinary
 * effect of the same render, which is where the router adds its own.
 */
export function PanelPassing() {
  useLayoutEffect(() => {
    const onPop = (e: PopStateEvent) => {
      if (panelHistory.passing()) { e.stopImmediatePropagation(); return; }
      panelHistory.traversed();
      cameBack();
    };
    window.addEventListener("popstate", onPop, true);
    return () => window.removeEventListener("popstate", onPop, true);
  }, []);
  return null;
}
