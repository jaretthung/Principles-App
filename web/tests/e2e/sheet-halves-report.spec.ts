import { devices, test, type Browser, type BrowserContextOptions, type Page } from "@playwright/test";

// A REPORT, NOT A CHECK, and not for merging: it never fails, it prints what it saw (lines that start "HALVES").
// WebKit at 1280 leaves a card's page undrawn while its code is held, now and then, on the walk of
// sheet-hydration.spec.ts:220. Pull request 73 cleared two suspects. This one names no suspect, it halves the ground,
// in four arms that take turns load by load:
//   i    as it is: the day, an early tap on a card
//   ii   the same, and the card's page gets an empty stylesheet (the day keeps its own)
//   iii  the same tap made late, 1 s after the day's first paint
//   iv   the card's address opened directly, no tap
// STUCK means the same in every arm: 2.5 s after the card's address commits there is no first paint, and a frame asked
// for then does not come in half a second. Until then nothing is asked of the page.
// HOW IT IS READ, settled before it ran: i at 6 or more, else undecided. ii at 0: something in the stylesheet, or its
// cost, matters. ii stuck even once: no rule of ours is needed for it. iii at 0: it takes an early tap. iv at 0: it
// takes the tap.
// A limit of iii: that arm asks the day's page questions every 50 ms until it is drawn, and i and ii do not. So iii at 0
// reads "late, or asked"; it does not show that lateness alone is the cure.
// A load that fails the stylesheet check, and one that does not answer, count for no arm, but each is said apart: the
// first may be stuck because its stylesheet never came, and a page that cannot answer is not a drawn one.
// The control comes first and must be blank: the day with the fix of commit fcd16e5c taken out. It goes through the same
// steps as a stuck load, so it also shows what those steps say of a page known to be blank, the screenshot above all:
// taking one may itself draw the page.
const ON = process.env.PLAYWRIGHT_WEBKIT === "1" || process.env.HALVES_REPORT === "1";
/** Loads for each arm, and the time for everything: the job has 15 minutes and is about 1 min 40 s in when this starts. */
const LOADS = Number(process.env.HALVES_LOADS ?? 100);
const ALL_MS = Number(process.env.HALVES_MS ?? 720_000);
const CONTROLS = 4;
/** From the commit of the card's address to the one question; how long a frame asked for then may take. */
const JUDGE_MS = 2500, FRAME_MS = 500;
const LATE_MS = 1000;
/** Stuck loads of each arm that go through all the steps; the others are counted only, so that the time goes to loads. */
const IN_FULL = 2;
// A picture waits for document.fonts.ready, which in WebKit does not come while the page's code is held. Playwright reads
// this at each picture, in this process.
if (ON) process.env.PW_TEST_SCREENSHOT_NO_FONTS_READY = "1";

const DAY = "/days/2023-12-19";
const CARD = `${DAY}?card=own-way-xlv`;
const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const firstLine = (e: unknown) => (String((e as Error)?.message ?? e).split("\n")[0] ?? "").slice(0, 160);
const within = <T>(what: Promise<T>, ms: number): Promise<T | string> =>
  Promise.race([what.catch((e) => `failed: ${firstLine(e)}`), wait(ms).then(() => `NO ANSWER in ${ms / 1000} s`)]);
const middle = (ms: number[]) => { const s = [...ms].sort((a, b) => a - b); return s.length ? `${s[0]} to ${s[s.length - 1]}ms, middle ${s[Math.floor(s.length / 2)]}ms` : "none"; };

type Arm = { name: string; bare?: true; late?: true; direct?: true };
const ARMS: Arm[] = [
  { name: "i as it is" },
  { name: "ii the card's stylesheet empty", bare: true },
  { name: "iii the tap late", late: true },
  { name: "iv opened directly", direct: true },
];
const CONTROL = [".gloss-pop:popover-open{position-try-fallbacks", ".gloss-pop{position-try-fallbacks"] as const;

/** The stylesheet as the page links it, fetched once. */
async function stylesheet(baseURL: string): Promise<string> {
  const html = await (await fetch(baseURL + DAY)).text();
  const links = [...html.matchAll(/<link\b[^>]*\brel="stylesheet"[^>]*>/g)].map((m) => /href="([^"]+)"/.exec(m[0])?.[1]);
  if (new Set(links).size !== 1) throw new Error(`the day links ${links.length} stylesheets, not one`);
  return (await fetch(new URL(links[0]!, baseURL))).text();
}
function changed(css: string, swap: readonly [from: string, to: string]): string {
  if (css.split(swap[0]).length !== 2) throw new Error(`THE TEXT IS NOT IN THE STYLESHEET ONCE: ${swap[0]}`);
  return css.replace(swap[0], swap[1]);
}

type Load = { page: Page; release: () => void; close: () => Promise<void>; hold: () => Promise<unknown> };
/** A page in a context of its own, set as the WebKit projects set theirs. `forCard`: the card's page gets this one. */
async function open(browser: Browser, baseURL: string, css: string, forCard = css): Promise<Load> {
  const like: BrowserContextOptions = browser.browserType().name() === "webkit" ? devices["Desktop Safari"] : devices["Desktop Chrome"];
  const c = await browser.newContext({ ...like, baseURL, viewport: { width: 1280, height: 900 } });
  const page = await c.newPage();
  let release = () => {};
  const gate = new Promise<void>((r) => { release = r; });
  // From the first page on, so that no page can take the unchanged one from the browser's store.
  await page.route(/\/_next\/static\/.+\.css(\?|$)/, (r) => {
    const body = /[?&]card=/.test(r.request().headers()["referer"] ?? "") ? forCard : css;
    return r.fulfill({ contentType: "text/css", headers: { "cache-control": "no-store" }, body }).catch(() => {});
  });
  return {
    page, release, close: () => c.close(),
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
/** Rules in the page's linked stylesheets. */
const rules = (page: Page) => page.evaluate(() =>
  [...document.styleSheets].filter((s) => s.href).reduce((n, s) => n + s.cssRules.length, 0));
/** Whether the page is drawn, asked JUDGE_MS after its commit and not before. */
const judge = async (page: Page, since: number): Promise<{ stuck: boolean; seen: Drawn | string }> => {
  await wait(Math.max(0, since + JUDGE_MS - Date.now()));
  let seen = await within(drawn(page), 2000);
  if (typeof seen === "string" || seen.paint >= 0) return { stuck: false, seen };
  await within(plant(page), 2000);
  await wait(FRAME_MS);
  seen = await within(drawn(page), 2000);
  return { stuck: typeof seen !== "string" && seen.paint < 0 && seen.frame < 0, seen };
};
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
    // One project runs it; asked for by hand (HALVES_REPORT=1), any does.
    if (process.env.HALVES_REPORT !== "1" && test.info().project.name !== "webkit") return;
    test.setTimeout(ALL_MS + 60_000);
    const from = Date.now();
    const left = () => ALL_MS - (Date.now() - from);
    const print = (line: string) => console.log(`HALVES [${test.info().project.name}] ${line}`);
    const css = await stylesheet(baseURL!);
    const blank = changed(css, CONTROL);

    // What a drawn day and a drawn card look like, their code held.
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
        const { stuck, seen: d } = await judge(l.page, since);
        if (stuck) {
          blanks++;
          print(`CONTROL load ${n}: NOT DRAWN, ${say(d)}`);
          await undrawn(l, `CONTROL load ${n}`, since, 6000);
        } else print(`CONTROL load ${n}: ${say(d)}`);
      } catch (e) { print(`CONTROL load ${n} BROKE: ${firstLine(e)}`); }
      await l.close().catch(() => {});
    }
    print(`RESULT CONTROL, MUST BE BLANK: ${blanks} not drawn of ${CONTROLS}`);

    const tally = ARMS.map(() => ({ made: 0, stuck: 0, broke: 0, brokeStuck: 0, silent: 0, paints: [] as number[], taps: [] as number[] }));
    const totals = (when: string) => tally.forEach((t, i) =>
      print(`${when} ${ARMS[i]!.name}: ${t.stuck} STUCK of ${t.made - t.broke - t.silent}, ${t.broke} broke (${t.brokeStuck} of them STUCK as well), ${t.silent} did not answer; first paint when drawn ${middle(t.paints)}; tapped after the day's commit ${middle(t.taps)}`));
    let round = 0;
    // A whole round or none, so that the arms always have the same number of loads; the last needs room for stuck ones.
    for (; round < LOADS && left() > 40_000; round++) {
      for (let k = 0; k < ARMS.length; k++) {
        const i = (round + k) % ARMS.length, a = ARMS[i]!, t = tally[i]!;
        const n = ++t.made, where = `${a.name}, load ${n}`;
        const l = await open(browser, baseURL!, css, a.bare ? "" : css);
        let wasStuck = false, counted = false;
        try {
          await l.page.goto("/days");
          await l.hold();
          await l.page.goto(a.direct ? CARD : DAY, { waitUntil: "commit" });
          if (!a.direct) {
            const day = Date.now();
            if (a.late) {
              let d: Drawn | string = "not asked";
              while (Date.now() - day < 8000 && !(typeof d !== "string" && d.paint >= 0)) { await wait(50); d = await within(drawn(l.page), 2000); }
              if (typeof d === "string" || d.paint < 0) throw new Error(`the day itself was not drawn: ${say(d)}`);
              await wait(Math.max(0, d.paint + LATE_MS - d.now));
            }
            await l.page.locator("#card-own-way-xlv a.tile__link").click({ timeout: 8000 });
            t.taps.push(Date.now() - day);
            await l.page.waitForURL(/\?card=own-way-xlv$/, { timeout: 8000, waitUntil: "commit" });
          }
          const since = Date.now();
          const { stuck, seen } = await judge(l.page, since);
          wasStuck = stuck;
          if (typeof seen === "string") {
            t.silent++;
            print(`${where}: DID NOT ANSWER, ${seen}`);
            await l.close().catch(() => {});
            continue;
          }
          const got = await within(rules(l.page), 2000);
          if (typeof got === "string" || (got === 0) !== Boolean(a.bare)) throw new Error(`not this arm's stylesheet: ${got} rules`);
          if (n === 1) print(`ARM ${a.name}: the card's page has ${got} rules, ${say(seen)}`);
          if (!stuck) {
            if (seen.paint < 0) print(`${where}: a frame came and no first paint, NOT counted as stuck, ${say(seen)}`);
            else t.paints.push(seen.paint);
          } else {
            t.stuck++;
            counted = true;
            print(`${where}: STUCK, ${say(seen)}`);
            if (t.stuck <= IN_FULL) await undrawn(l, where, since, 10_000);
          }
        } catch (e) {
          // One counted as stuck already, whose later steps failed, keeps that count and is no broken load.
          if (counted) print(`${where}: ITS LATER STEPS FAILED, still counted as stuck: ${firstLine(e)}`);
          else {
            t.broke++;
            if (wasStuck) t.brokeStuck++;
            print(`${where} BROKE${wasStuck ? ", AND IT WAS STUCK" : ""}: ${firstLine(e)}`);
          }
        }
        await l.close().catch(() => {});
      }
      if ((round + 1) % 10 === 0) totals(`SO FAR, ${round + 1} rounds, ${Math.round((Date.now() - from) / 1000)}s:`);
    }
    totals(`RESULT, ${round} rounds of ${LOADS} meant, ${Math.round((Date.now() - from) / 1000)}s:`);
  });
}
