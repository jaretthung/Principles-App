import { expect, test, type Browser } from "@playwright/test";
import { declarationsOf, OutOfTime, rulesOf, sheetOf, smallest, type Rule } from "./css-cut";

// A REPORT, NOT A CHECK, and not for merging: it prints what it saw (lines that start "PAINT") and fails only if it
// can't look at all. Known from the second report (2026-12-25): with a day page's code held, WebKit draws nothing at 768
// wide and up until all of it is in; at 320, or without our stylesheet, it draws at once. This one asks which width it
// starts at, and which rules do it.
// The name ends as it does so that the two WebKit projects pick the file up; each runs the whole search, two readings.
// Elsewhere it runs only when asked: PAINT_REPORT=1. PAINT_PRETEND=1 as well makes the page pretend to be blank by two
// rules the test knows, to try the search where no engine holds the picture back.
const ON = process.env.PLAYWRIGHT_WEBKIT === "1" || process.env.PAINT_REPORT === "1";
const PRETEND = process.env.PAINT_PRETEND === "1";

const DAY = "/days/2024-05-07";
const WIDE = 1280;
const HIGH = 900;
/** Long enough to call a page blank: when it was drawn at all, it was within 0.25 s (second report). */
const BLANK_AFTER_MS = 1500;
/** The job has 15 minutes for two of these and all else it does (about 4): under 13 even one after the other. */
const TIME_MS = 260_000;
/** The first search stops here, so that the second has its turn. */
const FIRST_ENDS_MS = 160_000;

test.describe("report: which rules keep a day page blank while its code is held", () => {
  test.skip(!ON, "a report for WebKit, not a check");

  test("the width it starts at, then the rules", async ({ browser, baseURL }, info) => {
    test.setTimeout(TIME_MS + 60_000);
    const from = Date.now();
    const say = (s: string) => console.log(`PAINT3 [${info.project.name}] ${((Date.now() - from) / 1000).toFixed(0)}s ${s}`);
    const { userAgent, deviceScaleFactor } = info.project.use;

    const css: string = await (async () => {
      const html = await (await fetch(`${baseURL}${DAY}`)).text();
      const href = /<link\b[^>]*\brel="stylesheet"[^>]*>/.exec(html)?.[0].match(/href="([^"]+)"/)?.[1];
      expect(html.match(/<link\b[^>]*\brel="stylesheet"/g), "one stylesheet").toHaveLength(1);
      return (await fetch(`${baseURL}${href}`)).text();
    })();

    /** One page with this stylesheet and its scripts never answered: when its first frame came, or null for blank. */
    async function look(b: Browser, sheet: string | null, width: number, giveUp: Promise<void>): Promise<number | null> {
      const c = await b.newContext({ baseURL, userAgent, deviceScaleFactor, viewport: { width, height: HIGH } });
      try {
        const page = await c.newPage();
        // The page says so itself: the test asks it nothing (a question can wake it).
        let frame!: () => void;
        const drawn = new Promise<void>((r) => (frame = r));
        page.on("console", (m) => { if (m.text() === "PAINT3 frame") frame(); });
        await page.addInitScript((pretend) => {
          const told = () => console.log("PAINT3 frame");
          if (!pretend) return void requestAnimationFrame(told);
          const wait = setInterval(() => {
            if (!document.body || document.readyState === "loading") return;
            clearInterval(wait);
            const inner = document.querySelector(".site-header__inner")!, tile = document.querySelector(".tile")!;
            if (innerWidth > 640 && getComputedStyle(inner).display === "flex" && getComputedStyle(tile).position === "relative") return;
            requestAnimationFrame(told);
          }, 20);
        }, PRETEND);
        await page.route(/\/_next\/static\/chunks\/.+\.js(\?|$)/, () => {}); // held for good
        await page.route(/\/_next\/static\/.+\.css(\?|$)/, (r) => r.fulfill({ contentType: "text/css", body: sheet ?? "" }));
        if (sheet === null) await page.route(new RegExp(`${DAY}$`), async (route) => {
          const response = await route.fetch();
          await route.fulfill({ response, body: (await response.text()).replace(/<link\b[^>]*\brel="stylesheet"[^>]*>/g, "") });
        });
        await page.goto(DAY, { waitUntil: "commit" });
        const at = Date.now();
        return await Promise.race([drawn.then(() => Date.now() - at), giveUp.then(() => null), new Promise<null>((r) => setTimeout(() => r(null), BLANK_AFTER_MS))]);
      } finally {
        await c.close();
      }
    }
    const never = new Promise<void>(() => {});

    /**
     * Whether the page is blank with this stylesheet, asked beside two controls opened at the same moment: the whole
     * stylesheet, which must be blank, and none, which must be drawn. A look with a control the wrong way round doesn't
     * count and is taken again. Once the page asked about is drawn there is nothing more to wait for but the controls'
     * own start, so the blank one is then given 400 ms more.
     */
    let looks = 0, off = 0, slowest = 0, ends = TIME_MS;
    const known = new Map<string, boolean>();
    async function blank(sheet: string, width = WIDE): Promise<boolean> {
      const key = `${width} ${sheet}`;
      const before = known.get(key);
      if (before !== undefined) return before;
      for (let go = 0; go < 3; go++) {
        if (Date.now() - from > ends) throw new OutOfTime();
        looks++;
        let enough!: () => void;
        const settled = new Promise<void>((r) => (enough = r));
        const [is, whole, none] = await Promise.all([
          look(browser, sheet, width, never).then((v) => { if (v !== null) setTimeout(enough, 400); return v; }),
          look(browser, css, WIDE, settled),
          look(browser, null, WIDE, never),
        ]);
        if (none !== null) slowest = Math.max(slowest, none);
        if (is !== null) slowest = Math.max(slowest, is);
        if (whole === null && none !== null) { known.set(key, is === null); return is === null; }
        off++;
        say(`a look that does not count: whole stylesheet ${whole === null ? "blank" : `drawn at ${whole}ms`}, none ${none === null ? "BLANK" : "drawn"}`);
      }
      throw new Error("the controls were the wrong way round three times running");
    }

    const rules = rulesOf(css);
    const show = (r: Rule) => `${r.inside.join(" ")} ${r.head} { ${r.body} }`.trim().slice(0, 600);
    const list = (what: string, part: Rule[]) => {
      say(`${what}: ${part.length} rule${part.length === 1 ? "" : "s"}`);
      for (const r of part.slice(0, 25)) say(`    ${show(r)}`);
      if (part.length > 25) say(`    and ${part.length - 25} more`);
    };
    /** Pieces of the file first, then rules, then single declarations. `holds` is asked about a part of the rules. */
    async function search(what: string, holds: (part: Rule[]) => Promise<boolean>): Promise<Rule[] | null> {
      let part = rules;
      try {
        const pieces = [...new Set(rules.map((r) => r.piece))].map((n) => rules.filter((r) => r.piece === n));
        part = (await smallest(pieces, (p) => holds(p.flat()), (p) => (part = p.flat()))).flat();
        say(`${what}: by pieces of the file, ${part.length} rules left`);
        part = await smallest(part, holds, (p) => (part = p));
        list(`${what}, whole rules`, part);
        // From here on a rule stands as its declarations, in the same place: what a search over them says is about these.
        part = await smallest(part.flatMap(declarationsOf), holds, (p) => (part = p));
        list(`${what}, single declarations: THE ANSWER`, part);
        return part;
      } catch (e) {
        if (!(e instanceof OutOfTime)) throw e;
        list(`${what}: OUT OF TIME, down to`, part);
        return null;
      }
    }

    try {
      say(`stylesheet ${css.length} characters, ${rules.length} rules in ${new Set(rules.map((r) => r.piece)).size} pieces${PRETEND ? "; PRETENDING" : ""}`);
      say(`put together again from its rules: ${(await blank(sheetOf(rules))) ? "blank, as the whole" : "DRAWN: the taking apart changes it"}`);
      const empty = await blank("");
      say(`its file empty, its tag in place: ${empty ? "BLANK: no rule is needed" : "drawn"}`);

      let lo = 320, hi = 768;
      const at = [await blank(css, lo), await blank(css, hi)];
      say(`width ${lo}: ${at[0] ? "BLANK" : "drawn"}; ${hi}: ${at[1] ? "blank" : "DRAWN"}`);
      if (!at[0] && at[1]) {
        while (hi - lo > 1) { const w = Math.floor((lo + hi) / 2); if (await blank(css, w)) hi = w; else lo = w; }
        say(`WIDTH: drawn at ${lo}, blank from ${hi}`);
      }

      // Guesses, named before the search so that it can bear them out or not.
      const isTabBar = (r: Rule) => r.inside.some((w) => /max-width:\s*40rem/.test(w)) && /^\.site-nav\b/.test(r.head);
      const wider = (rem: number[]) => sheetOf(rules.filter((r) => !r.inside.some((w) => rem.some((n) => new RegExp(`min-width:\\s*${n}rem`).test(w)))));
      const steps = [40, 48, 56, 62, 64, 72];
      const guesses: [string, string][] = [
        ...steps.map((n): [string, string] => [`without the blocks from ${n}rem up`, wider([n])]),
        [`without any of those ${steps.length}`, wider(steps)],
        ["the phone's fixed tab bar put in at 1280", sheetOf(rules.map((r) => (isTabBar(r) ? { ...r, inside: [] } : r)))],
        ["without the web fonts", sheetOf(rules.filter((r) => !r.head.startsWith("@font-face")))],
        ["a layer of its own for the header", `${css}\n.site-header{will-change:transform}`],
      ];
      for (const [name, sheet] of guesses) say(`GUESS ${name} (${sheet === sheetOf(rules) ? "CHANGES NOTHING" : "changed"}): ${(await blank(sheet)) ? "still blank" : "DRAWN"}`);

      if (!empty) {
        const minus = (gone: Rule[]) => {
          // By rule, or by declaration once the rule has been taken apart: what is gone is left out where it stood.
          const left = (r: Rule) => (gone.includes(r) ? [] : declarationsOf(r).filter((d) => !gone.some((g) => g.head === d.head && g.body === d.body && g.piece === d.piece && g.inside.join() === d.inside.join())));
          return sheetOf(rules.flatMap(left));
        };
        ends = FIRST_ENDS_MS;
        const take = await search("TAKEN OUT, the page is drawn", async (part) => !(await blank(minus(part))));
        ends = TIME_MS;
        const keep = await search("ENOUGH to keep the page blank", async (part) => blank(sheetOf(part)));
        if (keep) say(keep.length === 1 ? "that one is ENOUGH ALONE" : `those ${keep.length} are NEEDED TOGETHER: none can be left out`);
        if (take) say(take.length === 1 ? "taking out that one alone draws the page" : `all ${take.length} have to go before the page is drawn`);
        for (const r of (keep ?? []).slice(0, 8)) say(`without only this one the page is ${(await blank(minus([r]))) ? "still blank" : "DRAWN"}: ${show(r).slice(0, 160)}`);
      }
    } catch (e) {
      if (!(e instanceof OutOfTime)) throw e;
      say("OUT OF TIME");
    } finally {
      say(`END: ${looks} looks, ${off} did not count, slowest first frame ${slowest}ms (blank is called after ${BLANK_AFTER_MS}ms)`);
    }
  });
});
