import { devices, test, type Browser, type BrowserContextOptions, type Page } from "@playwright/test";

// A REPORT, NOT A CHECK, and not for merging: it never fails, it prints what it saw (lines that start "CAUSE").
// In pull request 71's run WebKit at 1280 left a card's page undrawn while its code was held: 2 loads of 37 on the walk
// of sheet-hydration.spec.ts:220. The same walk here, with nothing watching from inside, in three arms that take turns
// load by load:
//   i    the page as it is
//   ii   the anchor rules of the closed glossary pop-ups cut: their @supports (position-area) block for an open one only
//   iii  the sheet's slide-in cut
// HOW IT IS READ, settled before it ran: the cause is found when i sticks 6 times or more and a changed arm not once in
// as many loads (6 against 0 comes by luck about 1 time in 70). Fewer than 6 in i is UNDECIDED.
// The control comes first and must be blank: the day with the fix of commit fcd16e5c taken out. It goes through the same
// steps as a stuck load, so it also shows what those steps say of a page known to be blank, the screenshot above all:
// taking one may itself draw the page.
// In every arm the test serves the stylesheet, changed or not, so the arms differ in the change alone.
const ON = process.env.PLAYWRIGHT_WEBKIT === "1" || process.env.CAUSE_REPORT === "1";
/** Loads for each arm, and the time for everything: the job has 15 minutes and is about 1 min 40 s in when this starts. */
const LOADS = Number(process.env.CAUSE_LOADS ?? 100);
const ALL_MS = Number(process.env.CAUSE_MS ?? 720_000);
const CONTROLS = 4;
const CLICK_MS = 2500;

const DAY = "/days/2023-12-19";
const CARD = `${DAY}?card=own-way-xlv`;
const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const firstLine = (e: unknown) => (String((e as Error)?.message ?? e).split("\n")[0] ?? "").slice(0, 160);
const within = <T>(what: Promise<T>, ms: number): Promise<T | string> =>
  Promise.race([what.catch((e) => `failed: ${firstLine(e)}`), wait(ms).then(() => `NO ANSWER in ${ms / 1000} s`)]);
const middle = (ms: number[]) => { const s = [...ms].sort((a, b) => a - b); return s.length ? `${s[0]} to ${s[s.length - 1]}ms, middle ${s[Math.floor(s.length / 2)]}ms` : "none"; };

type Swap = readonly [from: string, to: string] | null;
const ANCHORED = "@supports (position-area:bottom){.gloss-pop{";
const ARMS: { name: string; swap: Swap }[] = [
  { name: "i as it is", swap: null },
  { name: "ii closed pop-ups' anchor rules cut", swap: [ANCHORED, "@supports (position-area:bottom){.gloss-pop:popover-open{"] },
  { name: "iii slide-in cut", swap: ["dialog.detail[open]{animation:.2s ease-out panel-in}", ""] },
];
const CONTROL: Swap = [".gloss-pop:popover-open{position-try-fallbacks", ".gloss-pop{position-try-fallbacks"];

/** The stylesheet as the page links it, fetched once. */
async function stylesheet(baseURL: string): Promise<string> {
  const html = await (await fetch(baseURL + DAY)).text();
  const links = [...html.matchAll(/<link\b[^>]*\brel="stylesheet"[^>]*>/g)].map((m) => /href="([^"]+)"/.exec(m[0])?.[1]);
  if (new Set(links).size !== 1) throw new Error(`the day links ${links.length} stylesheets, not one`);
  return (await fetch(new URL(links[0]!, baseURL))).text();
}
function changed(css: string, swap: Swap): string {
  if (!swap) return css;
  if (css.split(swap[0]).length !== 2) throw new Error(`THE TEXT IS NOT IN THE STYLESHEET ONCE: ${swap[0]}`);
  return css.replace(swap[0], swap[1]);
}

type Load = { page: Page; served: () => number; release: () => void; close: () => Promise<void>; hold: () => Promise<unknown> };
/** A page in a context of its own, set as the WebKit projects set theirs. */
async function open(browser: Browser, baseURL: string, css: string): Promise<Load> {
  const like: BrowserContextOptions = browser.browserType().name() === "webkit" ? devices["Desktop Safari"] : devices["Desktop Chrome"];
  const c = await browser.newContext({ ...like, baseURL, viewport: { width: 1280, height: 900 } });
  const page = await c.newPage();
  let served = 0, release = () => {};
  const gate = new Promise<void>((r) => { release = r; });
  // From the first page on, so that no page can take the unchanged one from the browser's store.
  await page.route(/\/_next\/static\/.+\.css(\?|$)/, (r) => { served++; return r.fulfill({ contentType: "text/css", body: css }).catch(() => {}); });
  return {
    page, served: () => served, release, close: () => c.close(),
    hold: () => page.route(/\/_next\/static\/chunks\/.+\.js(\?|$)/, async (r) => { await gate; await r.continue().catch(() => {}); }),
  };
}

/** Asked once, before anything else: has it been drawn, and a note of when its next frame comes. */
const plant = (page: Page) => page.evaluate(() => {
  const w = window as unknown as { __frame: number | null };
  w.__frame = null;
  requestAnimationFrame(() => { w.__frame = performance.now(); });
});
const drawn = (page: Page) => page.evaluate(() => ({
  now: Math.round(performance.now()),
  paint: Math.round(performance.getEntriesByName("first-contentful-paint")[0]?.startTime ?? -1),
  // -2: never asked for (see plant); -1: asked for and not come.
  frame: ((f) => (f === undefined ? -2 : f === null ? -1 : Math.round(f)))((window as unknown as { __frame?: number | null }).__frame),
}));
type Drawn = Awaited<ReturnType<typeof drawn>>;
const say = (d: Drawn | string) => (typeof d === "string" ? d : `at ${d.now}ms first paint ${d.paint < 0 ? "NONE" : `${d.paint}ms`}, frame ${d.frame === -2 ? "not asked for" : d.frame < 0 ? "NONE" : `${d.frame}ms`}`);
const isDrawn = (d: Drawn | string) => typeof d !== "string" && d.paint >= 0 && d.frame >= 0;

const picture = async (page: Page) => {
  const p = await within(page.screenshot({ timeout: 3000 }).then((b) => b.toString("base64")), 3500);
  return /^(failed|NO ANSWER)/.test(p) ? { error: p } : { png: p };
};
/** Each part of a picture against the day's own and the card's own: how much is not its commonest colour, how much differs. */
async function compare(page: Page, shot: string, day: string, card: string): Promise<string> {
  return page.evaluate(async (srcs) => {
    const read = async (s: string) => {
      const img = new Image();
      img.src = `data:image/png;base64,${s}`;
      await img.decode();
      const k = document.createElement("canvas");
      k.width = 1280; k.height = 900;
      const g = k.getContext("2d")!;
      g.drawImage(img, 0, 0, 1280, 900);
      return new Uint32Array(g.getImageData(0, 0, 1280, 900).data.buffer);
    };
    const [a, d, c] = await Promise.all(srcs.map(read));
    const part = (name: string, x0: number, x1: number) => {
      const n = new Map<number, number>();
      let total = 0, notDay = 0, notCard = 0;
      for (let y = 0; y < 900; y++) for (let x = x0; x < x1; x++) {
        const i = y * 1280 + x, v = a![i]!;
        total++;
        n.set(v, (n.get(v) ?? 0) + 1);
        if (v !== d![i]) notDay++;
        if (v !== c![i]) notCard++;
      }
      const pc = (k: number) => `${((100 * k) / total).toFixed(1)}%`;
      return `${name}: ${pc(total - Math.max(...n.values()))} not one colour, ${pc(notDay)} unlike the day, ${pc(notCard)} unlike the card`;
    };
    return `${part("left of the sheet", 0, 576)}; ${part("where the sheet is", 576, 1280)}`;
  }, [shot, day, card]);
}

if (ON) {
  test("report: what keeps a card's page undrawn while its code is held", async ({ browser, baseURL }) => {
    // One project runs it; asked for by hand (CAUSE_REPORT=1), any does.
    if (process.env.CAUSE_REPORT !== "1" && test.info().project.name !== "webkit") return;
    test.setTimeout(ALL_MS + 60_000);
    const from = Date.now();
    const left = () => ALL_MS - (Date.now() - from);
    const print = (line: string) => console.log(`CAUSE [${test.info().project.name}] ${line}`);
    const css = await stylesheet(baseURL!);
    const sheets = ARMS.map((a) => changed(css, a.swap)), blank = changed(css, CONTROL);

    // What a drawn day and a drawn card look like, their code held, and proof that each arm's change reaches the page.
    const reference: string[] = [];
    for (const at of [DAY, CARD]) {
      const l = await open(browser, baseURL!, css);
      await l.hold();
      await l.page.goto(at, { waitUntil: "commit" });
      await wait(2500);
      const p = await picture(l.page);
      print(`REFERENCE ${at === DAY ? "day" : "card"}: ${say(await within(drawn(l.page), 2000))}; ${p.error ?? "pictured"}`);
      reference.push(p.png ?? "");
      await l.close();
    }
    for (const [i, a] of ARMS.entries()) {
      const l = await open(browser, baseURL!, sheets[i]!);
      await l.hold();
      await l.page.goto(CARD, { waitUntil: "commit" });
      await wait(1500);
      print(`ARM ${a.name}: ${await within(l.page.evaluate(() => {
        const pop = getComputedStyle(document.querySelector(".gloss-pop")!);
        return `closed pop-up position-area "${pop.getPropertyValue("position-area")}", tries "${pop.getPropertyValue("position-try-fallbacks")}"; sheet animation "${getComputedStyle(document.querySelector("dialog.detail")!).animationName}"`;
      }), 2000)}`);
      await l.close();
    }
    const bench = await (await browser.newContext()).newPage();

    /** The steps for a page that is not drawn, in the settled order. `total`: when, from the start of the wait, it is asked again. */
    const undrawn = async (l: Load, where: string, since: number, total: number) => {
      const p = await picture(l.page);
      const seen = p.png && reference[0] && reference[1] ? await within(compare(bench, p.png, reference[0], reference[1]), 5000) : (p.error ?? "no reference");
      print(`${where}: screenshot ${seen}`);
      print(`${where}: after the screenshot, ${say(await within(drawn(l.page), 2000))}`);
      await within(plant(l.page), 2000);
      await wait(Math.max(0, since + total - Date.now()));
      const before = await within(drawn(l.page), 2000);
      print(`${where}: ${Math.round((Date.now() - since) / 1000)} s in, ${isDrawn(before) ? "DRAWN BY ITSELF" : "STILL NOT DRAWN"}, ${say(before)}`);
      l.release();
      let after: Drawn | string = "not asked";
      for (const end = Date.now() + 8000; Date.now() < end && !isDrawn(after);) { await wait(100); after = await within(drawn(l.page), 2000); }
      const took = typeof before !== "string" && typeof after !== "string" && isDrawn(after) ? `${Math.max(after.paint, after.frame) - before.now}ms after` : "NOT within 8 s";
      print(`${where}: its code let go, drawn ${isDrawn(before) ? "already" : took}, ${say(after)}`);
    };

    let blanks = 0;
    for (let n = 1; n <= CONTROLS; n++) {
      const l = await open(browser, baseURL!, blank);
      try {
        await l.hold();
        const since = Date.now();
        await l.page.goto(DAY, { waitUntil: "commit" });
        await wait(CLICK_MS);
        const d = await within(drawn(l.page), 2000);
        if (typeof d !== "string" && d.paint < 0) {
          blanks++;
          print(`CONTROL load ${n}: NOT DRAWN, ${say(d)}`);
          await undrawn(l, `CONTROL load ${n}`, since, 6000);
        } else print(`CONTROL load ${n}: ${say(d)}`);
      } catch (e) { print(`CONTROL load ${n} BROKE: ${firstLine(e)}`); }
      await l.close().catch(() => {});
    }
    print(`RESULT CONTROL, MUST BE BLANK: ${blanks} not drawn of ${CONTROLS}`);

    const tally = ARMS.map(() => ({ made: 0, stuck: 0, broke: 0, fine: [] as number[] }));
    const totals = (when: string) => tally.forEach((t, i) =>
      print(`${when} ${ARMS[i]!.name}: ${t.stuck} STUCK of ${t.stuck + t.fine.length}, ${t.broke} broke; the click when it went on ${middle(t.fine)}`));
    let round = 0;
    // A whole round or none, so that the arms always have the same number of loads; the last needs room for a stuck one.
    for (; round < LOADS && left() > 25_000; round++) {
      for (let k = 0; k < ARMS.length; k++) {
        const i = (round + k) % ARMS.length, t = tally[i]!;
        const n = ++t.made, where = `${ARMS[i]!.name}, load ${n}`;
        const l = await open(browser, baseURL!, sheets[i]!);
        try {
          await l.page.goto("/days");
          await l.hold();
          await l.page.goto(DAY, { waitUntil: "commit" });
          await l.page.locator("#card-own-way-xlv a.tile__link").click({ timeout: 8000 });
          await l.page.waitForURL(/\?card=own-way-xlv$/, { timeout: 8000, waitUntil: "commit" });
          const since = Date.now();
          const error = await l.page.getByTestId("panel-next").click({ timeout: CLICK_MS }).then(() => null, firstLine);
          if (l.served() === 0) throw new Error("the stylesheet was never asked for: this load says nothing of its arm");
          if (error === null) t.fine.push(Date.now() - since);
          else {
            t.stuck++;
            print(`${where}: STUCK (${error})`);
            await undrawn(l, where, since, 10_000);
          }
        } catch (e) {
          t.broke++;
          print(`${where} BROKE: ${firstLine(e)}`);
        }
        await l.close().catch(() => {});
      }
      if ((round + 1) % 10 === 0) totals(`SO FAR, ${round + 1} rounds, ${Math.round((Date.now() - from) / 1000)}s:`);
    }
    totals(`RESULT, ${round} rounds of ${LOADS} meant, ${Math.round((Date.now() - from) / 1000)}s:`);
  });
}
