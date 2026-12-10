import { expect, test, type Page } from "@playwright/test";
import { accessToken, readDelay, reads, signIn, track } from "./live-reads";

// Live mode on 3117, against the second stand-in (MOCK_BOARDS=1 on 54400), which logs every /rest/v1 request per
// sign-in (GET /mock/reads) and can slow that sign-in's reads (POST /mock/read-delay). Unit 8a: a link waiting on the
// server is underlined in the accent colour (components/LinkPending.tsx) after 120 ms, until the new page paints, and it
// costs no read: the counts below are those measured on 12-10 before the mark existed.

/** From the next click on: each frame's time after the click, whether the link shows its pending mark, and whether `content` exists. */
async function record(page: Page, link: string, content: string) {
  await page.evaluate(({ link, content }) => {
    const w = window as unknown as { __lp: { t0: number | null; frames: [number, boolean, boolean][]; stop: boolean } };
    w.__lp = { t0: null, frames: [], stop: false };
    document.addEventListener("click", (e) => { w.__lp.t0 ??= e.timeStamp; }, { capture: true, once: true });
    const frame = () => {
      const u = w.__lp;
      if (u.t0 !== null) {
        const a = document.querySelector(link);
        // The pending underline: its keyframe is running and past its 120 ms delay (during the delay the link keeps
        // its own decoration; a tab's is none).
        const cs = a ? getComputedStyle(a) : null;
        const bar = !!cs && cs.animationName === "link-pending-line" && cs.textDecorationLine === "underline" && cs.textDecorationThickness === "3px";
        u.frames.push([performance.now() - u.t0, bar, !!document.querySelector(content)]);
      }
      if (!u.stop) requestAnimationFrame(frame);
    };
    requestAnimationFrame(frame);
  }, { link, content });
}
async function frames(page: Page) {
  return page.evaluate(() => {
    const w = window as unknown as { __lp: { frames: [number, boolean, boolean][]; stop: boolean } };
    w.__lp.stop = true;
    return w.__lp.frames;
  });
}

const TODAY = '.site-nav a[href="/"]';
const DAYS = '.site-nav a[href="/days"]';

test("a slow click marks the clicked link after 120 ms, and drops the mark when the page paints", async ({ page }) => {
  await signIn(page, "/morning");
  const token = await accessToken(page);
  await readDelay(page, token, 150); // Today's nine reads, about 1.2 s
  try {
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
    await expect(page.getByRole("link", { name: "Today", exact: true })).toHaveCount(1);
  } finally {
    await readDelay(page, token, 0);
  }
});

test("a fast click never shows the mark", async ({ page }) => {
  await signIn(page, "/morning");
  // Days reads two rows and lands in about 30 ms here; the mark waits 120. A loaded machine can be slower, so: in
  // every try the mark is never seen before 120 ms, and never in a try whose page came first; one try must be fast.
  const fast: number[] = [];
  for (let i = 0; i < 3 && fast.length === 0; i++) {
    await page.goto("/morning");
    await record(page, DAYS, ".days-page h1");
    await page.locator(DAYS).click();
    await expect(page.locator(".days-page h1")).toBeVisible();
    await page.waitForTimeout(200);
    const f = await frames(page);
    const content = f.find(([, , c]) => c)![0];
    expect(f.filter(([t, bar]) => bar && t < 115), "no mark before 120 ms").toEqual([]);
    if (content < 100) {
      expect(f.filter(([, bar]) => bar), `no mark at all when the page came in ${Math.round(content)} ms`).toEqual([]);
      fast.push(content);
    }
  }
  expect(fast.length, "a click that landed in under 100 ms").toBe(1);
});

test("the mark costs no read: a /morning view's background reads and each click's reads are as before", async ({ page }) => {
  test.setTimeout(90_000);
  await signIn(page, "/morning");
  const token = await accessToken(page);
  const tr = track(page, token);
  // Spread the reads out, so a read's start says which request it belongs to.
  await readDelay(page, token, 100);
  try {
    // A fresh view: the page's own reads end before its document does; the rest are the nav's prefetches.
    await tr.quiet();
    let n = (await reads(page, token)).length;
    const doc = await page.goto("/morning", { waitUntil: "commit" });
    expect(doc?.ok()).toBe(true);
    await doc!.finished();
    const docEnd = Date.now();
    await tr.quiet();
    let r = (await reads(page, token)).slice(n);
    expect(r.filter((x) => x.at <= docEnd).length, "the /morning page's own reads").toBe(4);
    expect(r.filter((x) => x.at > docEnd).map((x) => x.path).sort(), "background reads of a /morning view").toEqual(
      ["briefs", "briefs", "briefs", "rpc/my_access", "rpc/my_access"]);

    // Each click: the reads its own request made (none from a prefetch it set off).
    for (const [link, content, want] of [[TODAY, '[data-testid="day-top"]', 9], [DAYS, ".days-page h1", 2]] as const) {
      await page.goto("/morning");
      await tr.quiet();
      n = (await reads(page, token)).length;
      const click = Date.now();
      const rsc = page.waitForRequest((q) => new URL(q.url()).searchParams.has("_rsc") && !("next-router-prefetch" in q.headers()));
      await page.locator(link).click();
      const res = await (await rsc).response();
      await res!.finished();
      const end = Date.now(); // the click's render has done its reads; the new page's own prefetches come after
      await expect(page.locator(content).first()).toBeVisible();
      await tr.quiet();
      r = (await reads(page, token)).slice(n);
      expect(r.filter((x) => x.at >= click && x.at <= end).length, `reads of the click on ${link}`).toBe(want);
      expect(r.length, "and none before the click").toBe(r.filter((x) => x.at >= click).length);
    }
  } finally {
    await readDelay(page, token, 0);
  }
});
