import type { Page } from "@playwright/test";

/**
 * Wait until nothing on the page is moving. An animation can be cancelled while it is waited for, and its `finished`
 * then rejects: a tile clicked while it still lifts under the pointer drops back once the panel covers it, or a sheet's
 * slide-in, when the page's code reopens it after a full load, gives way to one that goes on from the same place.
 * A cancelled one is over, and whatever took its place is waited for in turn.
 */
export const settled = (page: Page) => page.evaluate(async () => {
  const running = () => document.getAnimations().filter((a) => a.playState === "running");
  for (let now = running(); now.length > 0; now = running()) await Promise.allSettled(now.map((a) => a.finished));
});
