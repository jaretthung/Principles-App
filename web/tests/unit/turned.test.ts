import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { watchTurns } from "@/lib/turned";

type Win = Parameters<typeof watchTurns>[0];
/** A window with just what watchTurns uses; `without` takes a part away, as an older browser has it. */
function fakeWindow(without?: "CSSStyleSheet" | "replaceSync" | "adoptedStyleSheets") {
  const written: string[] = [], heard = new Set<() => void>();
  class Sheet { replaceSync(text: string) { written.push(text); } }
  class OldSheet {}
  const other = {} as CSSStyleSheet; // a sheet that was there before
  const doc = without === "adoptedStyleSheets" ? {} : { adoptedStyleSheets: [other] };
  const win = {
    innerWidth: 390, innerHeight: 844, document: doc,
    ...(without === "CSSStyleSheet" ? {} : { CSSStyleSheet: without === "replaceSync" ? OldSheet : Sheet }),
    setTimeout: (f: () => void, ms: number) => setTimeout(f, ms), clearTimeout: (t: never) => clearTimeout(t),
    addEventListener: (_: string, f: () => void) => heard.add(f), removeEventListener: (_: string, f: () => void) => heard.delete(f),
  };
  const resize = (size: { innerWidth?: number; innerHeight?: number }) => { Object.assign(win, size); for (const f of heard) f(); };
  return { win: win as unknown as Win, doc: doc as { adoptedStyleSheets: CSSStyleSheet[] }, other, written, heard, resize };
}

describe("a phone that is turned", () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  it("the rule is there before the first turn, and has a new value once each turn has come to rest", () => {
    const { win, doc, other, written, resize } = fakeWindow();
    watchTurns(win);
    expect(written).toEqual(["* { --turned: 0; }"]);
    expect(doc.adoptedStyleSheets).toHaveLength(2);
    expect(doc.adoptedStyleSheets[0]).toBe(other);
    for (const innerWidth of [500, 700, 844]) { resize({ innerWidth }); vi.advanceTimersByTime(20); }
    expect(written).toHaveLength(1);
    vi.advanceTimersByTime(50);
    expect(written).toEqual(["* { --turned: 0; }", "* { --turned: 1; }"]);
    resize({ innerWidth: 390 });
    vi.advanceTimersByTime(50);
    expect(written.at(-1)).toBe("* { --turned: 2; }");
  });

  it("a change of height alone, a phone's address bar, touches nothing and starts no timer", () => {
    const { win, written, resize } = fakeWindow();
    watchTurns(win);
    for (let innerHeight = 844; innerHeight > 744; innerHeight -= 5) resize({ innerHeight });
    expect(vi.getTimerCount()).toBe(0);
    vi.advanceTimersByTime(1000);
    expect(written).toHaveLength(1);
  });

  it("taken off the page, it leaves nothing: no listener, no timer, no sheet, and the other sheets stay", () => {
    const { win, doc, other, written, heard, resize } = fakeWindow();
    const stop = watchTurns(win);
    resize({ innerWidth: 844 });
    stop();
    vi.advanceTimersByTime(1000);
    expect([heard.size, vi.getTimerCount(), written.length]).toEqual([0, 0, 1]);
    expect(doc.adoptedStyleSheets).toEqual([other]);
  });

  it.each(["CSSStyleSheet", "replaceSync", "adoptedStyleSheets"] as const)("a browser without %s: nothing is done and nothing is thrown", (part) => {
    const { win, written, heard, resize } = fakeWindow(part);
    const stop = watchTurns(win);
    resize({ innerWidth: 844 });
    stop();
    expect([heard.size, vi.getTimerCount(), written.length]).toEqual([0, 0, 0]);
  });

  it("a browser that has the parts and refuses them: nothing is thrown", () => {
    const { win, heard } = fakeWindow();
    Object.assign(win, { CSSStyleSheet: Object.assign(function () { throw new TypeError("Illegal constructor"); }, { prototype: { replaceSync() {} } }) });
    expect(() => watchTurns(win)()).not.toThrow();
    expect(heard.size).toBe(0);
  });
});
