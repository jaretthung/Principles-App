import { expect, type Locator, type Page } from "@playwright/test";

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

/**
 * Wait until the page's code holds this part of it. A test that changes a page's words does this first, on the very part
 * it changes: code that arrives later finds words the server never sent, and draws the page's own again. Nothing on
 * screen says when it has come. React marks an element as it takes it over, after all that is inside it; two more frames
 * let what it does on arriving be done.
 */
export const codeHolds = async (part: Locator) => {
  await expect.poll(() => part.evaluate((e) => Object.keys(e).some((k) => k.startsWith("__reactFiber"))), { message: "the page's code has arrived" }).toBe(true);
  await part.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
};
/**
 * After the last look: the part still says what the test made it say, every word put in and none taken out back again.
 * Else the looks before it were at the page's own words, and a green there says nothing.
 */
export const wordsHold = async (part: Locator, said: string | null) => {
  expect.soft(await part.textContent(), "the words this test put in the page are still there").toBe(said);
};
