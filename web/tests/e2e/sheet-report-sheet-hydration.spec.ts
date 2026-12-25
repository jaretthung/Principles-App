import { devices, test, type Browser, type BrowserContextOptions, type Page } from "@playwright/test";

// A REPORT, NOT A CHECK, and not for merging: it never fails, it prints what it saw (lines that start "SHEET").
// In pull request 70's run (2026-12-25) WebKit at 1280 waited 30 s for "Next card" to be "visible, enabled and stable"
// on a card's page whose code was held (sheet-hydration.spec.ts:220). "Stable" is the same box in two animation frames,
// so one of three things was so, and each reads differently here:
//   1  the page gets no frame until its code comes:       no first frame, no paint
//   2  the sheet never comes to rest:                     frames, but its slide-in still running or its box moving
//   3  only the test's click waits, the page is sound:    frames, the sheet at rest, and a plain mouse tap goes through
// None found proves little: at one load in 30, the 80 loads of the walk at 1280 all come back fine one time in 15. And it
// says nothing at all about 1 unless G, the day with this morning's fix taken out, shows a page with no frame.
// Every load has a context of its own, as every test has. The name ends as it does so that the WebKit projects pick the
// file up; other projects run it only when asked (SHEET_REPORT=1). Each case stops at its own time limit and says how
// many loads it made.
const ON = process.env.PLAYWRIGHT_WEBKIT === "1" || process.env.SHEET_REPORT === "1";

const DAY = "/days/2023-12-19";
const CARD = `${DAY}?card=own-way-xlv`;
const CLICK_MS = 4000;

type Look = { t: number; box: string; anims: string };
type Watch = { asked: number; answered: number; first: number | null; quiet: number; looks: Look[] };
type Way = { size: readonly [number, number]; reduced?: boolean; scale?: number };

const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const firstLine = (e: unknown) => (String((e as Error)?.message ?? e).split("\n")[0] ?? "").slice(0, 140);

/** A page in a context of its own, set as the WebKit projects set theirs, its code held for good. */
async function held(browser: Browser, baseURL: string, way: Way): Promise<{ page: Page; close: () => Promise<void> }> {
  const like: BrowserContextOptions = browser.browserType().name() === "webkit" ? devices["Desktop Safari"] : devices["Desktop Chrome"];
  const c = await browser.newContext({
    ...like, baseURL, viewport: { width: way.size[0], height: way.size[1] },
    ...(way.scale ? { deviceScaleFactor: way.scale } : {}), ...(way.reduced ? { reducedMotion: "reduce" as const } : {}),
  });
  return { page: await c.newPage(), close: () => c.close() };
}
const hold = (page: Page) => page.route(/\/_next\/static\/chunks\/.+\.js(\?|$)/, () => {});

/** The failing test's own steps, up to the click that stuck. */
async function walk(page: Page) {
  await page.goto("/days");
  await hold(page);
  await page.goto(DAY, { waitUntil: "commit" });
  await page.locator("#card-own-way-xlv a.tile__link").click({ timeout: 8000 });
  await page.waitForURL(/\?card=own-way-xlv$/, { timeout: 8000, waitUntil: "commit" });
}

/**
 * The page watches itself, so no question from the test can wake it. One animation frame is asked for at a time. For
 * the first second nothing else is done; from then on the sheet's box and its animations are read ten times, which
 * works the layout out and might itself wake the page: `quiet` is how many frames had come before that.
 */
const watchFromInside = (page: Page) =>
  page.addInitScript(() => {
    const w: Watch = { asked: 0, answered: 0, first: null, quiet: -1, looks: [] };
    (window as unknown as { __sheet: Watch }).__sheet = w;
    const ask = () => {
      w.asked++;
      requestAnimationFrame(() => {
        w.answered++;
        w.first ??= Math.round(performance.now());
        ask();
      });
    };
    ask();
    const look = () => {
      if (w.quiet < 0) w.quiet = w.answered;
      const d = document.querySelector("dialog.detail");
      const b = d?.getBoundingClientRect();
      const anims = document.getAnimations().map((a) => `${(a as CSSAnimation).animationName ?? "?"}:${a.playState}@${Math.round(Number(a.currentTime ?? -1))}`);
      w.looks.push({ t: Math.round(performance.now()), box: b ? [b.x, b.y, b.width, b.height].map((n) => n.toFixed(1)).join() : "no sheet", anims: anims.join("+") || "none" });
      if (w.looks.length < 10) setTimeout(look, 100);
    };
    setTimeout(look, 1000);
  });

/** What the page says of itself when asked. Asking can wake it, so this comes last. */
const state = (page: Page) =>
  page.evaluate(async () => {
    const paint = () => performance.getEntriesByType("paint").map((p) => `${p.name}@${Math.round(p.startTime)}`).join() || "NO PAINT";
    const before = paint();
    const boxOf = () => {
      const b = document.querySelector("dialog.detail")?.getBoundingClientRect();
      return b ? [b.x, b.y, b.width, b.height].map((n) => n.toFixed(1)).join() : "no sheet";
    };
    const anims = document.getAnimations().map((a) => `${(a as CSSAnimation).animationName ?? "?"}:${a.playState}@${Math.round(Number(a.currentTime ?? -1))}`).join("+") || "none";
    let frames = 0;
    const count = () => { frames++; requestAnimationFrame(count); };
    requestAnimationFrame(count);
    const from = boxOf();
    await new Promise((r) => setTimeout(r, 500));
    return `${before}; at ${Math.round(performance.now())}ms ${document.readyState}/${document.visibilityState}; frames in the next 500ms ${frames}; box ${from} then ${boxOf()}; animations ${anims}`;
  });
const stateOr = (page: Page) => Promise.race([state(page), wait(3000).then(() => "NO ANSWER in 3 s")]).catch((e) => `not read: ${firstLine(e)}`);

type Load = { ok: boolean; say: string };
type Say = (line: string) => void;

/** The failing click itself, with nothing added to the page. When it sticks: what the page says, then a plain mouse tap. */
async function clickNext(page: Page, print: Say): Promise<Load> {
  await walk(page);
  const from = Date.now();
  const error = await page.getByTestId("panel-next").click({ timeout: CLICK_MS }).then(() => null, firstLine);
  if (error === null) return { ok: true, say: `${Date.now() - from}ms` };
  // Printed before the tap, so that a tap that never comes back can't take it along.
  print(`STUCK (${error}); ${await stateOr(page)}`);
  return { ok: false, say: `after that, a mouse tap: ${(await tap(page)).say}` };
}

/** A reader's tap: the mouse at the middle of the link, with none of the test tool's waiting. */
async function tap(page: Page): Promise<Load> {
  const b = await page.getByTestId("panel-next").boundingBox({ timeout: 3000 }).catch(() => null);
  if (!b) return { ok: false, say: "NO BOX" };
  const from = Date.now();
  // The engine may never answer a click on a page that gets no frames.
  const back = await Promise.race([page.mouse.click(b.x + b.width / 2, b.y + b.height / 2).then(() => true, () => false), wait(3000).then(() => false)]);
  if (!back) return { ok: false, say: `THE CLICK ITSELF DID NOT RETURN; the address is ${page.url().replace(/^.*\/days/, "/days")}` };
  const there = await page.waitForURL(/\?card=own-way-xlf$/, { timeout: 3000, waitUntil: "commit" }).then(() => true, () => false);
  return { ok: there, say: there ? `went on in ${Date.now() - from}ms` : "DID NOT GO ON" };
}

/** Two seconds of the page watching itself, then its notes. */
async function watched(page: Page): Promise<Load> {
  await wait(2200);
  const w = await Promise.race([page.evaluate(() => (window as unknown as { __sheet: Watch }).__sheet), wait(3000).then(() => null)]);
  if (!w) return { ok: false, say: "NO ANSWER in 3 s" };
  const last = w.looks[w.looks.length - 1];
  const boxes = new Set(w.looks.map((l) => l.box));
  const rest = w.looks.length > 0 && boxes.size === 1 && last?.anims === "none";
  const ok = w.quiet > 1 && rest;
  const brief = `first frame ${w.first ?? "NEVER"}, ${w.quiet} in the quiet second`;
  return { ok, say: ok ? brief : `ODD: ${brief}, ${w.answered} of ${w.asked} by the end; ${w.looks.map((l) => `${l.t}ms ${l.box} ${l.anims}`).join(" ; ")}; ${await stateOr(page)}` };
}

type Case = { name: string; way: Way; loads: number; limit: number; go: (page: Page, print: Say, baseURL: string) => Promise<Load> };
const WIDE = [1280, 900] as const;
const NARROW = [320, 720] as const;
const byWalk = async (page: Page) => { await watchFromInside(page); await walk(page); return watched(page); };
const byAddress = (url: string) => async (page: Page) => { await watchFromInside(page); await hold(page); await page.goto(url, { waitUntil: "commit" }); return watched(page); };

/** F: the tap comes after the page's own two seconds are over, never before: finding the link's place asks the page. */
const tapAfter = async (page: Page): Promise<Load> => {
  const w = await byWalk(page);
  const t = await tap(page);
  return { ok: w.ok && t.ok, say: w.ok && t.ok ? t.say : `${w.say}; the tap: ${t.say}` };
};

/**
 * G, the case that must show blank: the day with this morning's fix taken out of the stylesheet on its way to the page.
 * If it never does, "no fault found" in the other cases means nothing. The app's own file is untouched.
 */
const FIXED = ".gloss-pop:popover-open{position-try-fallbacks";
const UNFIXED = ".gloss-pop{position-try-fallbacks";
const fixTakenOut = async (page: Page, _: Say, baseURL: string): Promise<Load> => {
  const html = await (await fetch(baseURL + DAY)).text();
  const href = /<link\b[^>]*\brel="stylesheet"[^>]*>/.exec(html)?.[0].match(/href="([^"]+)"/)?.[1];
  const css = href ? await (await fetch(new URL(href, baseURL))).text() : "";
  if (css.split(FIXED).length !== 2) throw new Error(`THE FIX IS NOT IN THE STYLESHEET ONCE (${css.length} characters): this load says nothing`);
  let served = 0;
  await page.route(/\/_next\/static\/.+\.css(\?|$)/, (r) => { served++; return r.fulfill({ contentType: "text/css", body: css.replace(FIXED, UNFIXED) }).catch(() => {}); });
  const l = await byAddress(DAY)(page);
  if (served === 0) throw new Error("the changed stylesheet was never asked for: this load says nothing");
  return l;
};

const CASES: Record<"webkit" | "webkit-320", Case[]> = {
  webkit: [
    { name: "G CONTROL, MUST SHOW BLANK: the day, this morning's fix taken out", way: { size: WIDE }, loads: 8, limit: 45_000, go: fixTakenOut },
    { name: "A the failing click, nothing added", way: { size: WIDE }, loads: 40, limit: 80_000, go: clickNext },
    { name: "B the same page watching itself, no click", way: { size: WIDE }, loads: 20, limit: 75_000, go: byWalk },
    { name: "C as B, reduced motion (no slide-in)", way: { size: WIDE, reduced: true }, loads: 12, limit: 45_000, go: byWalk },
    { name: "D the card by its address", way: { size: WIDE }, loads: 12, limit: 40_000, go: byAddress(CARD) },
    { name: "E CONTROL the day by its address", way: { size: WIDE }, loads: 8, limit: 30_000, go: byAddress(DAY) },
    { name: "F the walk, then a plain mouse tap", way: { size: WIDE }, loads: 20, limit: 85_000, go: tapAfter },
  ],
  "webkit-320": [
    { name: "A the failing click, nothing added", way: { size: NARROW }, loads: 12, limit: 30_000, go: clickNext },
    { name: "B the same page watching itself, no click", way: { size: NARROW }, loads: 6, limit: 25_000, go: byWalk },
  ],
};

if (ON) {
  for (const [project, cases] of Object.entries(CASES)) {
    for (const c of cases) {
      test(`report: ${project} ${c.name}`, async ({ browser, baseURL }) => {
        // Each project runs its own cases; asked for by hand (SHEET_REPORT=1), a project runs them all.
        if (process.env.SHEET_REPORT !== "1" && test.info().project.name !== project) return;
        test.setTimeout(c.limit + 40_000);
        const where = `SHEET [${test.info().project.name}] ${c.way.size.join("x")} ${c.name} |`;
        const from = Date.now();
        const fine: string[] = [];
        let odd = 0, broke = 0, made = 0;
        while (made < c.loads && Date.now() - from < c.limit) {
          made++;
          let close = async () => {};
          try {
            const h = await held(browser, baseURL!, c.way);
            close = h.close;
            const l = await c.go(h.page, (line) => console.log(`${where} load ${made}: ${line}`), baseURL!);
            if (l.ok) fine.push(l.say);
            else { odd++; console.log(`${where} load ${made}: ${l.say}`); }
          } catch (e) {
            broke++;
            console.log(`${where} load ${made} BROKE: ${firstLine(e)}`);
          }
          await close().catch(() => {});
        }
        console.log(`${where} RESULT ${odd} odd, ${broke} broke, ${fine.length} fine of ${made} loads (${c.loads} meant) in ${Math.round((Date.now() - from) / 1000)}s`);
        console.log(`${where} fine: ${fine.join(" / ") || "none"}`);
      });
    }
  }
}
