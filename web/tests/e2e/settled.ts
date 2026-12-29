import type { Page } from "@playwright/test";

/**
 * Wait until nothing on the page is moving. An animation can be cancelled while it is waited for, and its `finished`
 * then rejects: a tile clicked while it still lifts under the pointer drops back once the panel covers it, or a sheet's
 * slide-in, when the page's code reopens it after a full load, gives way to one that goes on from the same place.
 * A cancelled one is over, and whatever took its place is waited for in turn.
 * Safari's engine can call a fade finished while the page still shows the last frame it drew, part see-through. The fade
 * is still listed then, so two more frames are waited for; with nothing listed, none.
 */
export const settled = (page: Page) => page.evaluate(async () => {
  const running = () => document.getAnimations().filter((a) => a.playState === "running");
  const frame = () => new Promise((drawn) => requestAnimationFrame(drawn));
  for (;;) {
    for (let now = running(); now.length > 0; now = running()) await Promise.allSettled(now.map((a) => a.finished));
    if (document.getAnimations().length === 0) return;
    await frame();
    await frame();
    if (running().length === 0) return;
  }
});
