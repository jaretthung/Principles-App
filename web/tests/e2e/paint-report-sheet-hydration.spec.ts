import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { expect, test, type Browser, type Page, type Route } from "@playwright/test";

// A REPORT, NOT A CHECK, and not for merging: it never fails, it prints what it saw (lines that start "PAINT").
// Known from the first report (2026-12-25): with a day page's code held, WebKit at 1280x900 draws nothing until the code
// comes or scrollIntoViewIfNeeded is called; at 320x720 it draws at once. This one asks: is it our page or the engine,
// which size, which script, and which step of that call.
// Every case sets its own window, so the two WebKit projects run the same cases: two readings of each.
// The name ends as it does so that those projects pick the file up. The e2e job has no time to spare for it, so other
// projects run it only when asked (PAINT_REPORT=1).
const ON = process.env.PLAYWRIGHT_WEBKIT === "1" || process.env.PAINT_REPORT === "1";

const CARD = "/days/2024-05-07?card=size-cper";
const DAY = "/days/2024-05-07";
const WIDE = [1280, 900] as const;
const NARROW = [320, 720] as const;

type Sample = { t: number; ready: string; css: string; asked: number; answered: number };
type Watch = { samples: Sample[]; asked: number; answered: number; firstFrame: number | null };
type Net = { name: string; type: string; asked: number; done: number | null };
type Ctx = { page: Page; since: () => number; notes: string[]; held: Held[] };
type Held = { name: string; go: () => void };
type Case = {
  name: string;
  url: string;
  size: readonly [number, number];
  hold: boolean;
  /** The day's document sent on by the test: as it came, or with its stylesheet's tag taken out. */
  document?: "unchanged" | "no stylesheet";
  then?: (c: Ctx) => Promise<void>;
};

const firstLine = (e: Error) => (e.message.split("\n")[0] ?? "").slice(0, 160);
const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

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

// (a) Bare pages, served by the test itself: plain text with no stylesheet, and one async script that is held.
// The long one is taller than the window at both sizes.
const LINE = "Plain words on a plain page, long enough to fill a line or two and say nothing at all about any market. ";
const bare = (lines: number, script: boolean) =>
  `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Bare</title>${
    script ? '<script async src="/held.js"></script>' : ""
  }</head><body>${`<p>${LINE}</p>`.repeat(lines)}</body></html>`;
const BARE: Record<string, string> = {
  "/bare-long-held": bare(80, true),
  "/bare-long-no-script": bare(80, false),
  "/bare-short-held": `<!doctype html><html lang="en"><head><title>Bare</title><script async src="/held.js"></script></head><body><p>One line.</p></body></html>`,
};
let server: Server;
let bareOrigin = "";

// The page watches itself from its first moment, so that no question from the test can wake it: every 250 ms the state,
// and one animation frame asked for at a time, the next only once it is answered. Times are the machine's clock.
async function watchFromInside(page: Page) {
  await page.addInitScript(() => {
    const w = window as unknown as { __paint: Watch };
    const p: Watch = { samples: [], asked: 0, answered: 0, firstFrame: null };
    w.__paint = p;
    const ask = () => {
      p.asked++;
      requestAnimationFrame(() => {
        p.answered++;
        p.firstFrame ??= Date.now();
        setTimeout(ask, 50);
      });
    };
    ask();
    const look = () => {
      const links = [...document.querySelectorAll<HTMLLinkElement>('link[rel="stylesheet"]')];
      p.samples.push({ t: Date.now(), ready: document.readyState, css: `${links.filter((l) => l.sheet).length}/${links.length}`, asked: p.asked, answered: p.answered });
    };
    look();
    setInterval(look, 250);
  });
}

// Every request the page makes, and when it ended (null: still waiting).
function watchNetwork(page: Page, since: () => number) {
  const net = new Map<unknown, Net>();
  page.on("request", (r) => net.set(r, { name: new URL(r.url()).pathname.split("/").pop() || "/", type: r.resourceType(), asked: since(), done: null }));
  const end = (r: unknown) => {
    const n = net.get(r);
    if (n) n.done = since();
  };
  page.on("requestfinished", end);
  page.on("requestfailed", end);
  return () => [...net.values()];
}

/** Holds each script on its own, in the order the page asked for them. */
async function holdEach(page: Page): Promise<Held[]> {
  const held: Held[] = [];
  await page.route(/(\/_next\/static\/chunks\/.+|\/held)\.js(\?|$)/, async (route: Route) => {
    let go!: () => void;
    const gate = new Promise<void>((r) => (go = r));
    held.push({ name: new URL(route.request().url()).pathname.split("/").pop() ?? "", go });
    await gate;
    await route.continue().catch(() => {}); // the page may have gone by now
  });
  return held;
}

async function sendDocumentOn(page: Page, how: NonNullable<Case["document"]>, notes: string[]) {
  await page.route(/\/days\/2024-05-07$/, async (route) => {
    if (route.request().resourceType() !== "document") return route.continue();
    const response = await route.fetch();
    const html = await response.text();
    const out = how === "unchanged" ? html : html.replace(/<link\b[^>]*\brel="stylesheet"[^>]*>/g, "");
    notes.push(`the document sent on: ${how}, ${html.length} characters in, ${out.length} out`);
    await route.fulfill({ response, body: out });
  });
}

const seen = () => {
  const w = window as unknown as { __paint?: Watch };
  const sheet = document.querySelector("dialog.detail");
  return {
    samples: w.__paint?.samples ?? [],
    firstFrame: w.__paint?.firstFrame ?? null,
    origin: performance.timeOrigin,
    ready: `${document.readyState}/${document.visibilityState}`,
    css: [...document.querySelectorAll<HTMLLinkElement>('link[rel="stylesheet"]')].map((l) => (l.sheet ? "loaded" : "NOT LOADED")).join() || "NO TAG",
    paints: performance.getEntriesByType("paint").map((p) => ({ name: p.name, at: p.startTime })),
    text: document.body ? document.body.innerText.length : -1,
    height: document.documentElement.scrollHeight,
    window: `${innerWidth}x${innerHeight}`,
    sheet: sheet ? `opacity ${getComputedStyle(sheet).opacity}` : "none",
  };
};

async function run(page: Page, where: string, c: Case) {
  const from = Date.now();
  const since = () => Date.now() - from;
  const notes: string[] = [];
  const net = watchNetwork(page, since);
  await page.setViewportSize({ width: c.size[0], height: c.size[1] });
  await watchFromInside(page);
  if (c.document) await sendDocumentOn(page, c.document, notes);
  const held = c.hold ? await holdEach(page) : [];
  notes.push(`goto at ${since()}ms: ${await timed(() => page.goto(c.url, { waitUntil: "commit", timeout: 9000 }), 10_000)}`);
  if (c.then) await c.then({ page, since, notes, held });
  else await wait(4000);

  for (const note of notes) console.log(`${where} ${note}`);
  const requests = net();
  const say = (n: Net) => `${n.type === "script" ? "" : `${n.type}:`}${n.name} ${n.asked}->${n.done ?? "WAITING"}`;
  console.log(`${where} not scripts: ${requests.filter((n) => !["script", "fetch"].includes(n.type)).map(say).join(", ")}`);
  console.log(`${where} scripts: ${requests.filter((n) => n.type === "script").map(say).join(", ") || "none"}`);
  const read = await timed(async () => {
    const s = await page.evaluate(seen);
    const at = (t: number) => Math.round(t - from);
    console.log(
      `${where} FIRST FRAME ${s.firstFrame === null ? "NEVER" : `${at(s.firstFrame)}ms`}; paints ${s.paints.map((p) => `${p.name}@${at(s.origin + p.at)}ms`).join(", ") || "NONE"}; read at ${since()}ms: ${s.ready}, css ${s.css}, window ${s.window}, page ${s.height} high, text ${s.text}, sheet ${s.sheet}`,
    );
    const key = (x: Sample) => [x.ready, x.css, x.answered > 0].join();
    const kept = s.samples.filter((x, i, all) => i === 0 || i === all.length - 1 || key(x) !== key(all[i - 1] ?? x));
    console.log(`${where} samples: ${kept.map((x) => `${at(x.t)}ms ${x.ready} css ${x.css} frames ${x.answered}/${x.asked}`).join(" ; ")}`);
  }, 5000);
  if (!read.startsWith("yes")) console.log(`${where} THE PAGE WAS NOT READ: ${read}`);
  for (const h of held) h.go();
}

const radioOf = (page: Page) => page.getByTestId("past-cases").getByRole("radio", { name: /CPER Apr 26, 2024/ });

/** (e) One script let go every 1.5 s, in the order asked for; the notes' times say which one the first frame followed. */
const oneAtATime = async ({ since, notes, held }: Ctx) => {
  await wait(3000);
  for (const [i, h] of [...held].entries()) {
    notes.push(`let go ${i + 1} of ${held.length} at ${since()}ms: ${h.name}`);
    h.go();
    await wait(1500);
  }
};
const allButOne = (which: "first" | "last") => async ({ since, notes, held }: Ctx) => {
  await wait(3000);
  const kept = which === "first" ? held[0] : held[held.length - 1];
  notes.push(`let go all but the ${which} asked for (${kept?.name}) at ${since()}ms, ${held.length} held`);
  for (const h of held) if (h !== kept) h.go();
  await wait(4000);
};

/** (g) One step of scrollIntoViewIfNeeded, 1.5 s after the load, on a card's page with nothing asked of it before. */
const step = (name: string, what: (page: Page) => Promise<unknown>) => async ({ page, since, notes }: Ctx) => {
  await wait(1500);
  const at = since();
  notes.push(`${name}, begun at ${at}ms: ${await timed(() => what(page), 4500)}`);
  await wait(2500);
};
const handleOf = async (page: Page) => (await radioOf(page).elementHandle({ timeout: 4000 }))!;

const at = ([w, h]: readonly [number, number]) => `${w}x${h}`;
const day = (name: string, size: readonly [number, number], more: Partial<Case> = {}): Case => ({ name: `${name} ${at(size)}`, url: DAY, size, hold: true, ...more });
const card = (name: string, what: (page: Page) => Promise<unknown>): Case => ({ name: `(g) card, held, ${name}`, url: CARD, size: WIDE, hold: true, then: step(name, what) });

const BARES: [string, string][] = [
  ["(a) bare long page, one script held", "/bare-long-held"],
  ["(a) CONTROL bare long page, no script", "/bare-long-no-script"],
  ["(a) bare one-line page, one script held", "/bare-short-held"],
];

const CASES: Case[] = [
  ...BARES.flatMap(([name, url]) => [NARROW, WIDE].map((size) => ({ name: `${name} ${at(size)}`, url, size, hold: true }))),
  ...[320, 768, 1024, 1280].map((w) => day("(b) day, held", [w, 720])),
  ...([[1280, 900], [1280, 2000], [320, 900], [320, 2000]] as const).map((size) => day("(c) day, held", size)),
  day("(d) CONTROL day, held, document sent on unchanged", WIDE, { document: "unchanged" }),
  day("(d) day, held, stylesheet's tag taken out", WIDE, { document: "no stylesheet" }),
  day("(e) day, scripts let go one at a time", WIDE, { then: oneAtATime }),
  day("(e) day, all but the first script let go", WIDE, { then: allButOne("first") }),
  day("(e) day, all but the last script let go", WIDE, { then: allButOne("last") }),
  day("(f) day, NOT held", WIDE, { hold: false }),
  // Does any question from the test wake the page? Read these two before the lines after them.
  card("CONTROL nothing asked", async () => {}),
  card("CONTROL a question that touches no element", (p) => p.evaluate(() => 1)),
  card("CONTROL click", (p) => radioOf(p).click({ timeout: 4000 })),
  card("CONTROL scrollIntoViewIfNeeded", (p) => radioOf(p).scrollIntoViewIfNeeded({ timeout: 4000 })),
  card("the element's handle only", handleOf),
  card("handle, then its stable wait", async (p) => (await handleOf(p)).waitForElementState("stable", { timeout: 4000 })),
  card("handle, then its box", async (p) => (await handleOf(p)).boundingBox()),
  card("handle, then its click", async (p) => (await handleOf(p)).click({ timeout: 4000 })),
];

/** How much of a picture is not its commonest colour: a blank page is 0.0%, 1 colour. */
async function describeFrames(browser: Browser, shots: { name: string; data: Buffer }[]): Promise<string[]> {
  const context = await browser.newContext();
  const page = await context.newPage();
  const out: string[] = [];
  for (const { name, data } of shots) {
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
        const px = new Uint32Array(g.getImageData(0, 0, c.width, c.height).data.buffer); // one number a pixel: A B G R
        const n = new Map<number, number>();
        for (const v of px) {
          const k = (((v >> 4) & 15) << 8) | (((v >> 12) & 15) << 4) | ((v >> 20) & 15);
          n.set(k, (n.get(k) ?? 0) + 1);
        }
        const most = Math.max(...n.values());
        return `${c.width}x${c.height} ${(100 - (100 * most) / px.length).toFixed(1)}% (${n.size} colours)`;
      }, `data:image/jpeg;base64,${data.toString("base64")}`)
      .catch((e: Error) => `not read: ${firstLine(e)}`);
    out.push(`${name}: ${said}`);
  }
  await context.close();
  return out;
}

if (ON) {
  test.beforeAll(async () => {
    server = createServer((req, res) => {
      const path = (req.url ?? "/").split("?")[0] ?? "/";
      const html = BARE[path];
      if (html) res.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(html);
      else if (path === "/held.js") res.writeHead(200, { "content-type": "text/javascript" }).end("window.held = 1;");
      else res.writeHead(404).end();
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    bareOrigin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  test.afterAll(async () => {
    server.closeAllConnections();
    await new Promise((r) => server.close(r));
  });

  const urlOf = (url: string) => (url in BARE ? bareOrigin + url : url);

  for (const c of CASES) {
    test(`report: ${c.name}`, async ({ page }) => {
      test.setTimeout(60_000);
      const where = `PAINT [${test.info().project.name}] ${c.name} |`;
      await run(page, where, { ...c, url: urlOf(c.url) }).catch((e: Error) => console.log(`${where} THE REPORT BROKE: ${firstLine(e)}`));
    });
  }

  // What the browser put on its screen, with nothing watching from inside and no screenshot asked for.
  const FILMED: [string, string][] = [["bare long page, one script held", "/bare-long-held"], ["CONTROL bare long page, no script", "/bare-long-no-script"], ["day, held", DAY]];
  for (const [name, url] of FILMED) {
    for (const size of [NARROW, WIDE]) {
      test(`report: recording of ${name} ${at(size)}`, async ({ page, browser }) => {
        test.setTimeout(60_000);
        const where = `PAINT [${test.info().project.name}] recording of ${name} ${at(size)} |`;
        try {
          const frames: { at: number; data: Buffer }[] = [];
          await page.setViewportSize({ width: size[0], height: size[1] });
          const held = await holdEach(page);
          const from = Date.now();
          await page.screencast.start({ onFrame: ({ data }) => void frames.push({ at: Date.now() - from, data }) });
          console.log(`${where} goto: ${await timed(() => page.goto(urlOf(url), { waitUntil: "commit", timeout: 9000 }), 10_000)}`);
          await wait(4000);
          const before = frames.length;
          const freed = Date.now() - from;
          for (const h of held) h.go();
          await wait(1000);
          console.log(`${where} ${held.length} scripts held; ${before} frames before they were let go at ${freed}ms, ${frames.length - before} after`);
          console.log(`${where} stopped: ${await timed(() => page.screencast.stop(), 3000)}`);
          const pick = [...new Set([0, before - 1, before, frames.length - 1])].filter((i) => i >= 0 && i < frames.length);
          const shots = pick.flatMap((i) => {
            const f = frames[i];
            return f ? [{ name: `frame ${i + 1} of ${frames.length} at ${f.at}ms${i < before ? "" : " (after they were let go)"}`, data: f.data }] : [];
          });
          for (const line of await describeFrames(browser, shots)) console.log(`${where} ${line}`);
        } catch (e) {
          console.log(`${where} THE REPORT BROKE: ${firstLine(e as Error)}`);
        }
      });
    }
  }
}
