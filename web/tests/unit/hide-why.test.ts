import { afterEach, describe, expect, it, vi } from "vitest";
import { HIDE_WHY_SCRIPT, reveal, revealedOn } from "@/lib/hide-why";

// The head script is sent as text and runs before anything else on the page, so it must stand on its own:
// these run it against a bare stand-in for the document, as the browser would, before the page's code.
function run(stored: Record<string, string>) {
  const attrs = new Set<string>();
  const listeners: Record<string, (e: unknown) => void> = {};
  const el = (a: Record<string, string>, gate?: unknown) => ({
    hasAttribute: (k: string) => k in a,
    getAttribute: (k: string) => a[k] ?? null,
    setAttribute: (k: string, v: string) => { a[k] = v; },
    closest: (sel: string) => (sel === ".why-gate" ? gate ?? null : null),
  });
  const env = {
    document: {
      documentElement: {
        setAttribute: (k: string) => attrs.add(k),
        removeAttribute: (k: string) => attrs.delete(k),
        hasAttribute: (k: string) => attrs.has(k),
      },
      addEventListener: (type: string, f: (e: unknown) => void) => { listeners[type] = f; },
      querySelectorAll: () => [],
      querySelector: () => null,
      getElementById: () => null,
    },
    localStorage: { getItem: (k: string) => stored[k] ?? null, setItem: (k: string, v: string) => { stored[k] = v; } },
  };
  new Function("document", "localStorage", HIDE_WHY_SCRIPT)(env.document, env.localStorage);
  /** A click on "Show the explanation" of `key` on `date`, as the browser hands it to the script. */
  const clickShow = (date: string, key: string, over: Record<string, unknown> = {}) => {
    const gate = el({ "data-why-date": date, "data-why-key": key });
    const button = el({ "data-why-show": "" }, gate);
    const e = { button: 0, target: { closest: () => button }, stopImmediatePropagation: vi.fn(), ...over };
    listeners.click!(e);
    return e;
  };
  return { attrs, listeners, stored, clickShow };
}

describe("the practice-mode head script", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("is self-contained and turns practice mode on unless it was turned off", () => {
    expect(run({}).attrs).toEqual(new Set(["data-js", "data-hide-why"]));
    expect(run({ "mca.hideWhy": "1" }).attrs).toEqual(new Set(["data-js", "data-hide-why"]));
    expect(run({ "mca.hideWhy": "0" }).attrs).toEqual(new Set(["data-js"]));
  });

  it("answers the page's buttons itself until the page's code is running", () => {
    expect(Object.keys(run({}).listeners).sort()).toEqual(["DOMContentLoaded", "click"]);
  });

  it("writes what the page's code reads: the same shape as reveal(), merged with what is there", () => {
    const s = run({ "mca.revealed": JSON.stringify({ "2023-12-18": ["a"], "2023-12-19": ["day"] }) });
    s.clickShow("2023-12-19", "card-1");
    s.clickShow("2023-12-19", "card-1"); // a second click adds nothing
    const byScript = s.stored["mca.revealed"]!;

    // The page's own reveal(), from the same start, writes the same text.
    const store: Record<string, string> = { "mca.revealed": JSON.stringify({ "2023-12-18": ["a"], "2023-12-19": ["day"] }) };
    vi.stubGlobal("localStorage", { getItem: (k: string) => store[k] ?? null, setItem: (k: string, v: string) => { store[k] = v; } });
    reveal("2023-12-19", ["card-1"]);
    expect(byScript).toBe(store["mca.revealed"]);
    // And the page's code reads the script's write as open.
    store["mca.revealed"] = byScript;
    expect(revealedOn("2023-12-19")).toEqual(new Set(["day", "card-1"]));
  });

  it("keeps the newest 60 days, as reveal() does", () => {
    const days = Object.fromEntries(Array.from({ length: 60 }, (_, i) => [`2023-01-${String(i + 1).padStart(3, "0")}`, ["x"]]));
    const s = run({ "mca.revealed": JSON.stringify(days) });
    s.clickShow("2023-12-19", "card-1");
    const kept = Object.keys(JSON.parse(s.stored["mca.revealed"]!));
    expect(kept).toHaveLength(60);
    expect(kept).not.toContain("2023-01-001");
    expect(kept.at(-1)).toBe("2023-12-19");
  });

  it("stands down once the page's code runs, and for anything but a primary click; when it answers, nothing else does", () => {
    const s = run({});
    expect(s.clickShow("2023-12-19", "c", { button: 1 }).stopImmediatePropagation).not.toHaveBeenCalled();
    expect(s.clickShow("2023-12-19", "c", { button: 2 }).stopImmediatePropagation).not.toHaveBeenCalled();
    expect(s.stored["mca.revealed"]).toBeUndefined();
    const miss = { button: 0, target: { closest: () => null }, stopImmediatePropagation: vi.fn() };
    s.listeners.click!(miss);
    expect(miss.stopImmediatePropagation).not.toHaveBeenCalled();

    // A key press on a button, or a click with a modifier held: React answers both as a click, so the script does.
    expect(s.clickShow("2023-12-19", "c", { detail: 0 }).stopImmediatePropagation).toHaveBeenCalledOnce();
    expect(s.clickShow("2023-12-19", "d", { shiftKey: true }).stopImmediatePropagation).toHaveBeenCalledOnce();
    expect(JSON.parse(s.stored["mca.revealed"]!)["2023-12-19"]).toEqual(["c", "d"]);

    s.attrs.add("data-live");
    expect(s.clickShow("2023-12-19", "e").stopImmediatePropagation).not.toHaveBeenCalled();
    expect(JSON.parse(s.stored["mca.revealed"]!)["2023-12-19"]).toEqual(["c", "d"]);
  });
});
