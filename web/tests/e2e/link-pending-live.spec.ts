import { expect, test, type Page } from "@playwright/test";
import { accessToken, clickReads, readDelay, reads, signIn, track } from "./live-reads";
import { codeHolds } from "./settled";
import { STEP_MS, withCleanup, within } from "./steps";

// Live mode on 3117, against the second stand-in (MOCK_BOARDS=1 on 3132), which logs every /rest/v1 request per
// sign-in (GET /mock/reads) and can slow that sign-in's reads (POST /mock/read-delay). Unit 8a: a link waiting on the
// server is underlined in the accent colour (components/LinkPending.tsx) after 120 ms, until the new page paints, and it
// costs no read: the counts below are those measured on 12-10 before the mark existed, but for Latest day's, one more since
// the day list it read became two reads of one date each (lib/briefs.ts neighbours).

/**
 * From the next click on: each frame's time after the click, whether the link shows its pending mark, whether `content`
 * exists, and the frame's wall-clock time after the click. The first time is wall-clock (performance.now) by default,
 * or, with `clock` "timeline", the page's animation timeline (document.timeline.currentTime): the clock the mark's
 * 120 ms delay runs on.
 */
async function record(page: Page, link: string, content: string, clock: "wall" | "timeline" = "wall") {
  await page.evaluate(({ link, content, clock }) => {
    type Lp = { t0: number | null; w0: number; frames: [number, boolean, boolean, number][]; stop: boolean };
    const w = window as unknown as { __lp: Lp };
    const now = () => (clock === "timeline" ? (document.timeline.currentTime as number) : performance.now());
    w.__lp = { t0: null, w0: 0, frames: [], stop: false };
    document.addEventListener("click", (e) => {
      w.__lp.t0 ??= clock === "timeline" ? now() : e.timeStamp;
      w.__lp.w0 = e.timeStamp;
    }, { capture: true, once: true });
    const frame = () => {
      const u = w.__lp;
      if (u.t0 !== null) {
        const a = document.querySelector(link);
        // The pending underline: its keyframe is running and past its 120 ms delay (during the delay the link keeps
        // its own decoration; a tab's is none).
        const cs = a ? getComputedStyle(a) : null;
        const bar = !!cs && cs.animationName === "link-pending-line" && cs.textDecorationLine === "underline" && cs.textDecorationThickness === "3px";
        u.frames.push([now() - u.t0, bar, !!document.querySelector(content), performance.now() - u.w0]);
      }
      if (!u.stop) requestAnimationFrame(frame);
    };
    requestAnimationFrame(frame);
  }, { link, content, clock });
}
async function frames(page: Page) {
  return page.evaluate(() => {
    const w = window as unknown as { __lp: { frames: [number, boolean, boolean, number][]; stop: boolean } };
    w.__lp.stop = true;
    return w.__lp.frames;
  });
}

const TODAY = '.site-nav a[href="/"]';
const DAYS = '.site-nav a[href="/days"]';

test("a slow click marks the clicked link after 120 ms, and drops the mark when the page paints", async ({ page }) => {
  await signIn(page, "/morning");
  const token = await accessToken(page);
  await readDelay(page, token, 150); // Latest day's ten reads, five trips, about 0.75 s
  await withCleanup(async () => {
    await record(page, TODAY, '[data-testid="day-top"]');
    await page.locator(TODAY).click();
    await expect(page.getByTestId("day-top")).toBeVisible();
    await page.waitForTimeout(200);
    const f = await frames(page);
    const firstBar = f.find(([, bar]) => bar);
    const firstContent = f.find(([, , c]) => c)!;
    expect(firstBar, "the mark showed while the click waited").toBeTruthy();
    expect(firstBar![0], "not before 120 ms").toBeGreaterThanOrEqual(115);
    expect(firstContent[0] - firstBar![0], "and well before the page came").toBeGreaterThan(500);
    // Gone by the frame after the new page's content exists (the same commit drops it, give or take a frame).
    const after = f.filter(([t]) => t > firstContent[0]);
    expect(after.length).toBeGreaterThan(0);
    expect(after.slice(1).filter(([, bar]) => bar), "no mark once the page has painted").toEqual([]);
    expect(await page.locator(TODAY).evaluate((a) => getComputedStyle(a).animationName)).toBe("none");
    await expect(page.locator(`${TODAY} .link-pending`)).not.toHaveAttribute("data-pending");
    // The mark is no text: the link's name is unchanged.
    await expect(page.getByRole("link", { name: "Latest day", exact: true })).toHaveCount(1);
  }, () => readDelay(page, token, 0));
});

test("a fast click never shows the mark", async ({ page }) => {
  test.setTimeout(90_000);
  await signIn(page, "/morning");
  // Whether the mark shows is decided on the page's animation timeline, not the wall clock: the mark is a CSS animation
  // whose 120 ms delay runs on that timeline, and it is dropped when the new page commits. So this test, and only this
  // one, slows the timeline tenfold (CDP Animation.setPlaybackRate) and reads every time off it; the slow click above
  // runs at the normal rate, so the suite still sees the mark come at 120 ms of real time. The delay still ends at
  // 120 ms on the slowed timeline, but a click now has about 1.2 s of wall time to land before it, where it had 120 ms;
  // Days reads two rows and lands in about 30 ms of wall time here, with no read delay (set to 0 below, as a fresh
  // sign-in has it). In every try the mark is never seen before 120 ms, and never at all in a try whose page came
  // before 100 ms. One of TRIES tries must be that fast, or the test fails with each try's times.
  const TRIES = 5;
  const RATE = 0.1;
  const token = await accessToken(page);
  await readDelay(page, token, 0);
  const cdp = await page.context().newCDPSession(page);
  await withCleanup(async () => {
    const fast: number[] = [];
    const tries: string[] = [];
    for (let i = 0; i < TRIES && fast.length === 0; i++) {
      await page.goto("/morning");
      await cdp.send("Animation.enable");
      await cdp.send("Animation.setPlaybackRate", { playbackRate: RATE });
      await record(page, DAYS, ".days-page h1", "timeline");
      await page.locator(DAYS).click();
      await expect(page.locator(".days-page h1")).toBeVisible();
      // Watch until 250 ms on the timeline (2.5 s of wall time), past the delay, so a mark left on after the page came
      // would be seen.
      await page.waitForFunction(() => {
        const u = (window as unknown as { __lp: { t0: number | null } }).__lp;
        return u.t0 !== null && (document.timeline.currentTime as number) - u.t0 > 250;
      }, undefined, { timeout: 10_000 });
      const f = await frames(page);
      const [content, , , wall] = f.find(([, , c]) => c)!;
      // The timeline really was slowed, so the times below are on it (a frame's timeline time over its wall time).
      const [tl, , , w] = f.at(-1)!;
      expect(tl / w, "the animation timeline runs at a tenth of the wall clock").toBeLessThan(RATE * 2);
      expect(f.filter(([t, bar]) => bar && t < 115), "no mark before 120 ms").toEqual([]);
      if (content < 100) {
        expect(f.filter(([, bar]) => bar), `no mark at all when the page came in ${Math.round(content)} ms`).toEqual([]);
        fast.push(content);
      }
      tries.push(`${Math.round(content)} ms on the timeline (${Math.round(wall)} ms wall)`);
    }
    expect(fast.length, `a click that landed in under 100 ms on the timeline; the tries: ${tries.join(", ")}`).toBe(1);
  }, async () => {
    // The page is this test's own, but leave the timeline at its normal rate all the same. The read delay needs
    // nothing: it was set to 0 above, which is the stand-in's default for every sign-in (mock-supabase.mjs).
    await cdp.send("Animation.setPlaybackRate", { playbackRate: 1 });
  });
});

test("a tile whose card is slow to come is marked, on its name; pressing another tile moves the mark there", async ({ page }) => {
  await signIn(page, "/days");
  const token = await accessToken(page);
  await page.goto("/days/2024-10-11");
  const tiles = page.locator("article.tile a.tile__link");
  await codeHolds(tiles.nth(1));
  await readDelay(page, token, 450); // a card's reads, four trips, about 2 s
  await withCleanup(async () => {
    /** The tiles whose names carry the mark's line now. */
    const marked = () => tiles.evaluateAll((all) => all.flatMap((a, i) => (getComputedStyle(a).textDecorationThickness === "3px" ? [i] : [])));
    expect(await marked()).toEqual([]);
    // A tile lifts 2 px under the pointer, over 160 ms, and a box read on the way comes out a hair off: 28.00003 px for
    // 28. So the pointer is on it and its lift is over before the first read, and both reads are of it standing still.
    const tile = page.locator("article.tile").first();
    await tiles.first().hover();
    await tile.evaluate(async (t) => { await Promise.all(t.getAnimations().map((lift) => lift.finished)); });
    await expect(tile, "lifted, and still").toHaveCSS("transform", "matrix(1, 0, 0, 1, 0, -2)");
    const first = (await tiles.first().boundingBox())!;
    await tiles.first().click();
    await expect.poll(marked, { intervals: [50] }).toEqual([0]);
    const { width, height } = (await tiles.first().boundingBox())!;
    expect({ width, height }, "the mark takes no room").toEqual({ width: first.width, height: first.height });
    await tiles.nth(1).click();
    await expect.poll(marked, { intervals: [50] }).toEqual([1]);
    await expect(page.locator("dialog.detail:modal")).toHaveCount(1, { timeout: STEP_MS });
    await expect(page).toHaveURL(new RegExp(`${(await tiles.nth(1).getAttribute("href"))!.replace("?", "\\?")}$`));
    expect(await marked(), "gone with the answer").toEqual([]);
  }, () => readDelay(page, token, 0));
});

test("the mark costs no read: a /morning view's background reads and each click's reads are as before", async ({ page }) => {
  test.setTimeout(90_000);
  await signIn(page, "/morning");
  const token = await accessToken(page);
  const tr = track(page, token);
  // Spread the reads out, so a read's start says which request it belongs to.
  await readDelay(page, token, 100);
  await withCleanup(async () => {
    // A fresh view: the page's own reads end before its document does; the rest are the nav's prefetches.
    await tr.quiet();
    let n = (await reads(page, token)).length;
    const doc = await page.goto("/morning", { waitUntil: "commit" });
    expect(doc?.ok()).toBe(true);
    await within(doc!.finished(), STEP_MS, "the /morning document: the end of its response");
    const docEnd = Date.now();
    await tr.quiet();
    let r = (await reads(page, token)).slice(n);
    expect(r.filter((x) => x.at <= docEnd).length, "the /morning page's own reads").toBe(4);
    expect(r.filter((x) => x.at > docEnd).map((x) => x.path).sort(), "background reads of a /morning view").toEqual(
      ["briefs", "briefs", "briefs", "rpc/my_access", "rpc/my_access"]);

    // Each click: the reads its own request made, up to the end of its response (none from a prefetch: those are held
    // until the count is taken), and none after it.
    for (const [link, content, want] of [[TODAY, '[data-testid="day-top"]', 10], [DAYS, ".days-page h1", 2]] as const) {
      await page.goto("/morning");
      r = await clickReads(page, token, link, content);
      expect(r.length, `reads of the click on ${link}`).toBe(want);
    }
  }, () => readDelay(page, token, 0));
});
