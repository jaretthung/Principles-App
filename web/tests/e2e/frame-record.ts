import type { Page, Request } from "@playwright/test";

/**
 * What each document of a test did on screen: when its first animation frames came, its first paint, its changes of
 * visibility, each stylesheet's load or error, and its fonts. For a tap that hangs because the page is not being drawn
 * (sheet-hydration.spec.ts, seen in WebKit): Playwright's click waits for animation frames, and says no more than that.
 * Only noted while the test runs, never waited on: a wait before the tap would give the page the time it lacked.
 *
 * Fonts are here because in the one hang recorded so far the stylesheet had long loaded. Each of the site's fonts (all
 * preloaded) is [file, start, end] in the page's own timing, or [file, "no entry"]: not asked for, or not finished. A request
 * that failed has an end too: only the outside record tells it from one that finished.
 */
type Font = [file: string, start: number, end: number] | [file: string, none: "no entry"];
type Seen = { url: string; frames: number[]; seen: [number, string][]; sheets: [number, string, string][] };
type Doc = Seen & { paint: number | null; fonts: Font[] | string; fontSet?: string; faces?: string[] };
type Now = { docs: Doc[]; ready: string; visible: string; missing: string[] };

/** The same from outside the page, which needs no answer from it: ms since the document itself was asked for. */
type Ask = { file: string; asked: number; ended: number | null; how: "waiting" | "finished" | "failed" };
type Asked = { url: string; at: number; files: Ask[]; scripts: Set<Request> };

const KEY = "__frameRecord";

/** Call before the first page.goto. Gives back what reads the record: every document so far, the one on screen last, as
 *  one line for the run's log. Reading needs no animation frame. */
export async function recordFrames(page: Page): Promise<() => Promise<string>> {
  await page.addInitScript((key) => {
    if (window !== window.top) return;
    const at = () => Math.round(performance.now());
    const doc: Seen = { url: location.pathname + location.search, frames: [], seen: [[at(), document.visibilityState]], sheets: [] };
    const name = (url: string) => url.split("/").pop()!;
    // On its own, so that whatever a browser throws here costs the fonts and not the rest of the record.
    const readFonts = (): Pick<Doc, "fonts" | "fontSet" | "faces"> => {
      try {
        // The files the stylesheet names: before the page's code runs, a preload is only in the answer's headers.
        const files = [...document.styleSheets].flatMap((s) => [...s.cssRules]).flatMap((r) =>
          r instanceof CSSFontFaceRule ? r.style.getPropertyValue("src").match(/[^/"]+\.woff2/g) ?? [] : []);
        const timed = performance.getEntriesByType("resource") as PerformanceResourceTiming[];
        const fonts = files.map((file): Font => {
          const e = timed.find((t) => name(t.name) === file);
          return e ? [file, Math.round(e.startTime), Math.round(e.responseEnd)] : [file, "no entry"];
        });
        const faces = [...document.fonts].map((f) => `${f.family} ${f.style} ${f.weight}: ${f.status}`);
        return { fonts, fontSet: document.fonts.status, faces };
      } catch (e) {
        return { fonts: `not read: ${e}` };
      }
    };
    const read = (): Doc => {
      const paint = performance.getEntriesByName("first-contentful-paint")[0]?.startTime;
      return { ...doc, paint: paint === undefined ? null : Math.round(paint), ...readFonts() };
    };
    (window as unknown as Record<string, () => Doc>)[key] = read;
    const frame = () => { doc.frames.push(at()); if (doc.frames.length < 5) requestAnimationFrame(frame); };
    requestAnimationFrame(frame);
    document.addEventListener("visibilitychange", () => doc.seen.push([at(), document.visibilityState]));
    for (const kind of ["load", "error"]) {
      document.addEventListener(kind, (e) => {
        if (e.target instanceof HTMLLinkElement && e.target.rel === "stylesheet") doc.sheets.push([at(), kind, name(e.target.href)]);
      }, true);
    }
    // The next document finds what this one noted. Written as it is left, so nothing is stored while a tap is under way.
    addEventListener("pagehide", () => {
      const before = JSON.parse(sessionStorage.getItem(key) ?? "[]") as Doc[];
      sessionStorage.setItem(key, JSON.stringify([...before, read()]));
    });
  }, KEY);

  const asked: Asked[] = [];
  const found = new Map<Request, { doc: Asked; ask: Ask }>();
  page.on("request", (r) => {
    const { pathname, search } = new URL(r.url());
    if (r.isNavigationRequest()) asked.push({ url: pathname + search, at: Date.now(), files: [], scripts: new Set() });
    const doc = asked.at(-1);
    if (!doc) return;
    if (r.resourceType() === "script") doc.scripts.add(r);
    // By the file's name: a preload's type is not told alike by every browser.
    if (!/\.(woff2?|css)$/.test(pathname)) return;
    const ask: Ask = { file: pathname.split("/").pop()!, asked: Date.now() - doc.at, ended: null, how: "waiting" };
    doc.files.push(ask);
    found.set(r, { doc, ask });
  });
  const ended = (how: "finished" | "failed") => (r: Request) => {
    for (const doc of asked) doc.scripts.delete(r);
    const f = found.get(r);
    if (f) Object.assign(f.ask, { ended: Date.now() - f.doc.at, how });
  };
  page.on("requestfinished", ended("finished"));
  page.on("requestfailed", ended("failed"));

  return async () => {
    // Taken before the page is asked, so both are of the same moment. A script asked for and not
    // ended is one held; those of a document already left stay counted under it.
    const outside = JSON.stringify(asked.map(({ url, files, scripts }) => ({ url, files, scriptsHeld: scripts.size })));
    const read = page.evaluate((key): Now => ({
      docs: [...(JSON.parse(sessionStorage.getItem(key) ?? "[]") as Doc[]), (window as unknown as Record<string, () => Doc>)[key]!()],
      ready: document.readyState,
      visible: document.visibilityState,
      missing: [...document.querySelectorAll<HTMLLinkElement>('link[rel="stylesheet"]')].filter((l) => !l.sheet).map((l) => l.href.split("/").pop()!),
    }), KEY);
    // A page too stuck to answer is an answer too.
    const late = new Promise<null>((r) => setTimeout(() => r(null), 3000));
    const now = await Promise.race([read.catch((e: Error) => e.message.split("\n")[0]!), late]);
    const inside = now === null ? "the page did not answer within 3 s" : typeof now === "string" ? now : JSON.stringify(now);
    return `${inside} ASKED ${outside}`;
  };
}
