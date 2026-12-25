import { test } from "@playwright/test";
import { firstFrame, type Look } from "./first-frame";

// A REPORT, NOT A CHECK, taken out again before the merge: counts beside the kept test (day-layout.spec.ts), printed as
// lines that start "PAINT4". Its name makes the WebKit projects pick it up; elsewhere it runs only with PAINT_REPORT=1.
const ON = process.env.PLAYWRIGHT_WEBKIT === "1" || process.env.PAINT_REPORT === "1";
const LOOKS = 8;
const DAY = "/days/2024-05-07";

/** A stylesheet without one block; it must change, or the case says nothing. */
const without = (what: RegExp) => (sheet: string) => {
  const out = sheet.replace(what, "");
  if (out === sheet) throw new Error(`nothing to take out: ${what}`);
  return out;
};

test.describe("report: counts of blank and drawn while the code is held", () => {
  test.skip(!ON, "a report for WebKit, not a check");

  const cases: [string, Pick<Look, "url" | "width"> & Partial<Look>][] = [
    ["day page, 1280", { url: DAY, width: 1280 }],
    ["day page, 767", { url: DAY, width: 767 }],
    ["day page, 1280, without the web fonts", { url: DAY, width: 1280, css: without(/@font-face\s*\{[^}]*\}/g) }],
    ["day page, 1280, without the 64rem block", { url: DAY, width: 1280, css: without(/@media \(min-width:\s*64rem\)\s*\{(?:[^{}]*\{[^{}]*\})*\s*\}/g) }],
    ["industries, 1280", { url: "/industries", width: 1280 }],
    ["principles, 1280", { url: "/principles", width: 1280 }],
  ];
  for (const [name, look] of cases) test(name, async ({ browser, baseURL }, info) => {
    test.setTimeout(90_000);
    const seen: string[] = [];
    for (let i = 0; i < LOOKS; i++) seen.push(await firstFrame(browser, { height: 900, baseURL: baseURL!, userAgent: info.project.use.userAgent, ...look }));
    console.log(`PAINT4 [${info.project.name}] ${name}: blank ${seen.filter((s) => s === "blank").length} of ${LOOKS}`);
  });

  // The page opens a pop-up by its own button half a second in (no code of ours is needed for that) and counts the
  // frames it is given in the two seconds after; beside it the same page with nothing opened.
  for (const open of [true, false]) test(`frames after ${open ? "a pop-up is opened" : "nothing is opened"}, code held`, async ({ browser, baseURL }, info) => {
    test.setTimeout(90_000);
    const said: string[] = [];
    for (let i = 0; i < 4; i++) {
      const c = await browser.newContext({ baseURL, userAgent: info.project.use.userAgent, viewport: { width: 1280, height: 900 } });
      const page = await c.newPage();
      await page.addInitScript((opens) => {
        let frames = 0, before = 0;
        const count = () => { frames++; requestAnimationFrame(count); };
        requestAnimationFrame(count);
        setTimeout(() => {
          before = frames;
          const b = document.querySelector<HTMLElement>('[data-testid="strip-note"] .term-pop');
          if (opens) b?.click();
          setTimeout(() => {
            const pop = document.querySelector(":popover-open");
            console.log(`PAINT4 frames: ${before} before, ${frames - before} in the 2 s after; ${pop ? `open, ${getComputedStyle(pop).getPropertyValue("position-try-fallbacks")}` : b ? "nothing open" : "NO BUTTON"}`);
          }, 2000);
        }, 500);
      }, open);
      await page.route(/\/_next\/static\/chunks\/.+\.js(\?|$)/, () => {});
      const line = page.waitForEvent("console", { predicate: (m) => m.text().startsWith("PAINT4 frames"), timeout: 10_000 });
      await page.goto(DAY, { waitUntil: "commit" });
      said.push((await line).text().slice("PAINT4 frames: ".length));
      await c.close();
    }
    for (const s of said) console.log(`PAINT4 [${info.project.name}] ${open ? "pop-up opened" : "nothing opened"}: ${s}`);
  });
});
