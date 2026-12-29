import type { Page } from "@playwright/test";

/**
 * What each document of a test did on screen: when its first animation frames came, its first paint, its changes of
 * visibility, and each stylesheet's load or error. For a tap that hangs because the page is not being drawn
 * (sheet-hydration.spec.ts, seen in WebKit): Playwright's click waits for animation frames, and says no more than that.
 * Only noted while the test runs, never waited on: a wait before the tap would give the page the time it lacked.
 */
type Doc = { url: string; frames: number[]; seen: [number, string][]; sheets: [number, string, string][]; paint?: number | null };
type Now = { docs: Doc[]; ready: string; visible: string; missing: string[] };

const KEY = "__frameRecord";

/** Call before the first page.goto. */
export async function recordFrames(page: Page): Promise<void> {
  await page.addInitScript((key) => {
    if (window !== window.top) return;
    const at = () => Math.round(performance.now());
    const doc: Doc = { url: location.pathname + location.search, frames: [], seen: [[at(), document.visibilityState]], sheets: [] };
    (window as unknown as Record<string, Doc>)[key] = doc;
    const frame = () => { doc.frames.push(at()); if (doc.frames.length < 5) requestAnimationFrame(frame); };
    requestAnimationFrame(frame);
    document.addEventListener("visibilitychange", () => doc.seen.push([at(), document.visibilityState]));
    for (const kind of ["load", "error"]) {
      document.addEventListener(kind, (e) => {
        if (e.target instanceof HTMLLinkElement && e.target.rel === "stylesheet") doc.sheets.push([at(), kind, e.target.href.split("/").pop()!]);
      }, true);
    }
    // The next document finds what this one noted. Written as it is left, so nothing is stored while a tap is under way.
    addEventListener("pagehide", () => {
      const paint = performance.getEntriesByName("first-contentful-paint")[0]?.startTime;
      const before = JSON.parse(sessionStorage.getItem(key) ?? "[]") as Doc[];
      sessionStorage.setItem(key, JSON.stringify([...before, { ...doc, paint: paint === undefined ? null : Math.round(paint) }]));
    });
  }, KEY);
}

/** Every document so far, the one on screen last, as one line for the run's log. Needs no animation frame. */
export async function framesSoFar(page: Page): Promise<string> {
  const read = page.evaluate((key): Now => {
    const paint = performance.getEntriesByName("first-contentful-paint")[0]?.startTime;
    const here = (window as unknown as Record<string, Doc>)[key]!;
    return {
      docs: [...(JSON.parse(sessionStorage.getItem(key) ?? "[]") as Doc[]), { ...here, paint: paint === undefined ? null : Math.round(paint) }],
      ready: document.readyState,
      visible: document.visibilityState,
      missing: [...document.querySelectorAll<HTMLLinkElement>('link[rel="stylesheet"]')].filter((l) => !l.sheet).map((l) => l.href.split("/").pop()!),
    };
  }, KEY);
  // A page too stuck to answer is an answer too.
  const late = new Promise<null>((r) => setTimeout(() => r(null), 3000));
  const now = await Promise.race([read.catch((e: Error) => e.message.split("\n")[0]!), late]);
  return now === null ? "the page did not answer within 3 s" : typeof now === "string" ? now : JSON.stringify(now);
}
