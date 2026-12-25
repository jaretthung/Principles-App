import { expect, test, type Browser, type Page } from "@playwright/test";
import { holdScripts } from "./hold-scripts";

// A REPORT, NOT A CHECK, and not for merging: it never fails, it prints what it saw (lines that start "PAINT").
// On CI (2026-12-25) WebKit at 1280 had not drawn a card's own address 5 s after it loaded with the page's code held,
// and answered no animation frame in 30 s; at 320 it had. Other tests on the same address did get frames at 1280.
// What this asks: is the page drawn, and if not, what is it waiting for? The name ends as it does so that the webkit
// projects in playwright.config.ts pick it up.

const CARD = "/days/2024-05-07?card=size-cper";
const DAY = "/days/2024-05-07";

type Sample = { t: number; ready: string; vis: string; css: string; asked: number; answered: number; fcp: number };
type Watch = { samples: Sample[]; asked: number; answered: number; firstFrame: number | null };
type Net = { url: string; type: string; asked: number; done: number | null };

const radioOf = (page: Page) => page.getByTestId("past-cases").getByRole("radio", { name: /CPER Apr 26, 2024/ });

const firstLine = (e: Error) => (e.message.split("\n")[0] ?? "").slice(0, 160);

// The page watches itself from its first moment, so that no question from the test can wake it: every 250 ms the state,
// and one animation frame asked for at a time, the next only once it is answered.
async function watchFromInside(page: Page) {
  await page.addInitScript(() => {
    const w = window as unknown as { __paint: Watch };
    const p: Watch = { samples: [], asked: 0, answered: 0, firstFrame: null };
    w.__paint = p;
    const ask = () => {
      p.asked++;
      requestAnimationFrame(() => {
        p.answered++;
        p.firstFrame ??= Math.round(performance.now());
        setTimeout(ask, 50);
      });
    };
    ask();
    const look = () => {
      const links = [...document.querySelectorAll<HTMLLinkElement>('link[rel="stylesheet"]')];
      p.samples.push({
        t: Math.round(performance.now()),
        ready: document.readyState,
        vis: document.visibilityState,
        css: `${links.filter((l) => l.sheet).length}/${links.length}`,
        asked: p.asked,
        answered: p.answered,
        fcp: performance.getEntriesByName("first-contentful-paint").length,
      });
    };
    look();
    setInterval(look, 250);
  });
}

// Every request the page makes, and when it ended (null: still waiting).
function watchNetwork(page: Page) {
  const from = Date.now();
  const net = new Map<unknown, Net>();
  page.on("request", (r) => net.set(r, { url: new URL(r.url()).pathname.split("/").pop() || "/", type: r.resourceType(), asked: Date.now() - from, done: null }));
  const end = (r: unknown) => {
    const n = net.get(r);
    if (n) n.done = Date.now() - from;
  };
  page.on("requestfinished", end);
  page.on("requestfailed", end);
  return () => [...net.values()];
}

/** Does it in at most `ms`, and says how long it took or that it did not end. Never throws. */
async function timed(what: () => Promise<unknown>, ms: number): Promise<string> {
  const from = Date.now();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const out = await Promise.race([
    what().then(() => "yes", (e: Error) => `no (${firstLine(e).slice(0, 80)})`),
    new Promise<string>((r) => (timer = setTimeout(() => r("no answer"), ms))),
  ]);
  clearTimeout(timer);
  return `${out} ${Date.now() - from}ms`;
}

async function report(page: Page, name: string, net: () => Net[], notes: string[]) {
  const where = `PAINT [${test.info().project.name}] ${name} |`;
  for (const note of notes) console.log(`${where} ${note}`);
  const requests = net();
  const say = (n: Net) => `${n.type}:${n.url} ${n.asked}->${n.done ?? "WAITING"}`;
  console.log(`${where} not scripts: ${requests.filter((n) => n.type !== "script").map(say).join(", ")}`);
  console.log(`${where} scripts asked for: ${requests.filter((n) => n.type === "script").length}, still waiting: ${requests.filter((n) => n.type === "script" && n.done === null).length}`);
  const read = timed(async () => {
    const seen = await page.evaluate(() => {
      const w = window as unknown as { __paint?: Watch };
      const sheet = document.querySelector("dialog.detail");
      const box = sheet?.getBoundingClientRect();
      return {
        samples: w.__paint?.samples ?? [],
        firstFrame: w.__paint ? (w.__paint.firstFrame ?? "NEVER") : "not watched",
        now: `${Math.round(performance.now())}ms ${document.readyState}/${document.visibilityState} css ${[...document.querySelectorAll<HTMLLinkElement>('link[rel="stylesheet"]')].map((l) => (l.sheet ? "loaded" : "NOT LOADED"))}`,
        paints: performance.getEntriesByType("paint").map((p) => `${p.name}@${Math.round(p.startTime)}`),
        text: document.body ? document.body.innerText.length : "NO BODY YET",
        sheet: sheet && box ? `x${Math.round(box.x)} w${Math.round(box.width)} opacity ${getComputedStyle(sheet).opacity} animations ${sheet.getAnimations().map((a) => a.playState)}` : "none",
        paper: getComputedStyle(document.body ?? document.documentElement).backgroundColor,
        fonts: `${document.fonts.status} ${document.fonts.size}`,
      };
    });
    console.log(`${where} at the end ${seen.now}; first frame ${seen.firstFrame}; paints ${seen.paints.join(", ") || "NONE"}; text ${seen.text}; sheet ${seen.sheet}; body ${seen.paper}; fonts ${seen.fonts}`);
    if (seen.samples.length === 0) return;
    // Only the samples at which something other than the clock and the frame count changed, and the last.
    const key = (s: Sample) => [s.ready, s.vis, s.css, s.fcp, s.answered > 0].join();
    const kept = seen.samples.filter((s, i, all) => i === 0 || i === all.length - 1 || key(s) !== key(all[i - 1] ?? s));
    console.log(`${where} ${seen.samples.length} samples: ${kept.map((s) => `${s.t}ms ${s.ready}/${s.vis} css ${s.css} frames ${s.answered}/${s.asked} fcp ${s.fcp}`).join(" ; ")}`);
  }, 5000);
  console.log(`${where} read from the page: ${await read}`);
}

/** How much of a picture is not its commonest colour, in all and in each half: a blank page is 0.0%, 1 colour. */
async function describe(browser: Browser, shots: { name: string; type: string; data: Buffer }[]): Promise<string[]> {
  const context = await browser.newContext();
  const page = await context.newPage();
  const out: string[] = [];
  for (const { name, type, data } of shots) {
    const said = await page
      .evaluate(async (src) => {
        const img = new Image();
        img.src = src;
        await img.decode();
        const c = document.createElement("canvas");
        c.width = img.naturalWidth;
        c.height = img.naturalHeight;
        const g = c.getContext("2d")!;
        g.drawImage(img, 0, 0);
        const part = (x: number, w: number) => {
          const px = new Uint32Array(g.getImageData(x, 0, w, c.height).data.buffer); // one number a pixel: A B G R
          const n = new Map<number, number>();
          for (const v of px) {
            const k = (((v >> 4) & 15) << 8) | (((v >> 12) & 15) << 4) | ((v >> 20) & 15);
            n.set(k, (n.get(k) ?? 0) + 1);
          }
          let [k, most] = [0, 0];
          for (const [colour, count] of n) if (count > most) [k, most] = [colour, count];
          return `${(100 - (100 * most) / px.length).toFixed(1)}% (${n.size} colours, most #${k.toString(16).padStart(3, "0")})`;
        };
        const half = c.width >> 1;
        return `${c.width}x${c.height} all ${part(0, c.width)}, left ${part(0, half)}, right ${part(half, c.width - half)}`;
      }, `data:image/${type};base64,${data.toString("base64")}`)
      .catch((e: Error) => `not read: ${firstLine(e)}`);
    out.push(`${name}: ${said}`);
  }
  await context.close();
  return out;
}

type Case = { name: string; url: string; held: boolean; unwatched?: true; then?: (page: Page, notes: string[]) => Promise<void> };

const quiet = (page: Page) => page.waitForTimeout(4000);
const scroll = async (page: Page, notes: string[]) => {
  notes.push(`scrollIntoViewIfNeeded (waits for frames): ${await timed(() => radioOf(page).scrollIntoViewIfNeeded({ timeout: 4000 }), 4500)}`);
};
const seesRadio = async (page: Page, notes: string[]) => {
  notes.push(`the radio, not checked: ${await timed(() => expect(radioOf(page)).not.toBeChecked({ timeout: 4000 }), 4500)}`);
};

// What the tests that failed on WebKit at 1280 did: on the first run the radio's click at once, on the second a wait for
// the first paint before it. The tests that passed there asked first whether the sheet was modal, then scrolled.
const clickAtOnce = async (page: Page, notes: string[]) => {
  await seesRadio(page, notes);
  notes.push(`click (waits for frames): ${await timed(() => radioOf(page).click({ timeout: 4000 }), 4500)}`);
};
const askForPaint = async (page: Page, notes: string[]) => {
  await seesRadio(page, notes);
  notes.push(
    `first paint within 4 s: ${await timed(() => expect.poll(() => page.evaluate(() => performance.getEntriesByName("first-contentful-paint").length), { timeout: 4000 }).toBe(1), 4500)}`,
  );
  await scroll(page, notes);
};
const scrollAtOnce = async (page: Page, notes: string[]) => {
  await seesRadio(page, notes);
  await scroll(page, notes);
};

const notModalThenScroll = async (page: Page, notes: string[]) => {
  await seesRadio(page, notes);
  notes.push(`not modal: ${await timed(() => expect(page.locator("dialog.detail:modal")).toHaveCount(0, { timeout: 4000 }), 4500)}`);
  await scroll(page, notes);
};

const CASES: Case[] = [
  { name: "card, code held, left alone", url: CARD, held: true },
  { name: "day without a card, code held, left alone", url: DAY, held: true },
  { name: "card, code NOT held, left alone", url: CARD, held: false },
  { name: "card, code held, as the failing tests' second run: radio, then ask for the paint", url: CARD, held: true, then: askForPaint },
  { name: "card, code held, radio, then scroll at once", url: CARD, held: true, then: scrollAtOnce },
  { name: "card, code held, as the passing tests: radio, not modal, then scroll", url: CARD, held: true, then: notModalThenScroll },
  // With nothing watching: the watching asks for frames itself, which could wake a page that sleeps.
  { name: "UNWATCHED, card, code held, as the failing tests' first run: radio, then click at once", url: CARD, held: true, unwatched: true, then: clickAtOnce },
  { name: "UNWATCHED, card, code held, as the failing tests' second run: radio, then ask for the paint", url: CARD, held: true, unwatched: true, then: askForPaint },
  { name: "UNWATCHED, card, code held, radio, then scroll at once", url: CARD, held: true, unwatched: true, then: scrollAtOnce },
  { name: "UNWATCHED, card, code held, as the passing tests: radio, not modal, then scroll", url: CARD, held: true, unwatched: true, then: notModalThenScroll },
];

async function run(page: Page, c: Case) {
  const net = watchNetwork(page);
  const notes: string[] = [];
  if (!c.unwatched) await watchFromInside(page);
  const release = c.held ? await holdScripts(page) : null;
  notes.push(`goto: ${await timed(() => page.goto(c.url, { waitUntil: "commit", timeout: 9000 }), 10_000)}`);
  await c.then?.(page, notes);
  await quiet(page);
  await report(page, c.name, net, notes);
  if (release) console.log(`PAINT [${test.info().project.name}] ${c.name} | let go: ${await timed(release, 1000)}; then a frame: ${await timed(() => page.evaluate(() => new Promise<void>((r) => requestAnimationFrame(() => r()))), 4000)}`);
}

for (const c of CASES) {
  test(`report: ${c.name}`, async ({ page }) => {
    test.setTimeout(60_000);
    await run(page, c).catch((e: Error) => console.log(`PAINT [${test.info().project.name}] ${c.name} | THE REPORT BROKE: ${firstLine(e)}`));
  });
}

test.describe("with reduced motion", () => {
  test.use({ contextOptions: { reducedMotion: "reduce" } });
  test("report: card, code held, no slide-in, left alone", async ({ page }) => {
    test.setTimeout(60_000);
    await run(page, { name: "card, code held, no slide-in, left alone", url: CARD, held: true }).catch((e: Error) =>
      console.log(`PAINT [${test.info().project.name}] no slide-in | THE REPORT BROKE: ${firstLine(e)}`),
    );
  });
});

// The pictures are taken apart from the watching above: taking one can itself make the browser draw. The recording is
// what the browser put on its screen; a screenshot may be drawn on request, and so show a page nobody had seen.
for (const [name, url] of [["card", CARD], ["day without a card", DAY]] as const) {
  test(`report: pictures of the ${name}, code held`, async ({ page, browser }) => {
    test.setTimeout(60_000);
    const where = `PAINT [${test.info().project.name}] pictures of the ${name} |`;
    try {
      const shots: { name: string; type: string; data: Buffer }[] = [];
      const frames: { at: number; data: Buffer }[] = [];
      await holdScripts(page);
      const from = Date.now();
      console.log(`${where} recording: ${await timed(() => page.screencast.start({ onFrame: ({ data }) => void frames.push({ at: Date.now() - from, data }) }), 3000)}`);
      console.log(`${where} goto: ${await timed(() => page.goto(url, { waitUntil: "commit", timeout: 9000 }), 10_000)}`);
      const loaded = Date.now();
      await page.waitForTimeout(900);
      const before = frames.length; // what the screen showed before any screenshot was asked for
      for (const s of [1, 3, 6]) {
        await page.waitForTimeout(Math.max(0, s * 1000 - (Date.now() - loaded)));
        console.log(`${where} screenshot at ${s} s: ${await timed(async () => void shots.push({ name: `screenshot ${s} s`, type: "png", data: await page.screenshot({ timeout: 4000 }) }), 4500)}`);
      }
      console.log(`${where} recording stopped: ${await timed(() => page.screencast.stop(), 3000)}`);
      const pick = [...new Set([0, before - 1, before, frames.length - 1])].filter((i) => i >= 0 && i < frames.length);
      for (const i of pick) {
        const f = frames[i];
        if (f) shots.push({ name: `recorded frame ${i + 1} of ${frames.length} at ${f.at}ms${i < before ? "" : " (after a screenshot)"}`, type: "jpeg", data: f.data });
      }
      if (frames.length === 0) console.log(`${where} the recording gave NO frame`);
      for (const line of await describe(browser, shots)) console.log(`${where} ${line}`);
    } catch (e) {
      console.log(`${where} THE REPORT BROKE: ${firstLine(e as Error)}`);
    }
  });
}
