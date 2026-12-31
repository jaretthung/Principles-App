import { afterEach, describe, expect, it, vi } from "vitest";
import { DAY_KEY, HIDE_WHY_SCRIPT, cardsLeft, dayOpenOn, hideAgain, reveal, revealedOn } from "@/lib/hide-why";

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

describe("a card's link down to why it moved, in the head script", () => {
  const click = (over: Record<string, unknown> = {}, live = false) => {
    const listeners: Record<string, (e: unknown) => void> = {};
    const why = { focus: vi.fn(), scrollIntoView: vi.fn() };
    const link = { hasAttribute: (k: string) => k === "data-why-jump", getAttribute: () => "the-why", closest: () => null };
    const doc = {
      documentElement: { setAttribute: () => {}, removeAttribute: () => {}, hasAttribute: (k: string) => live && k === "data-live" },
      addEventListener: (type: string, f: (e: unknown) => void) => { listeners[type] = f; },
      querySelectorAll: () => [], querySelector: () => null,
      getElementById: (id: string) => (id === "the-why" ? why : null),
    };
    new Function("document", "localStorage", HIDE_WHY_SCRIPT)(doc, { getItem: () => "0", setItem: () => {} });
    const e = { button: 0, target: { closest: () => link }, preventDefault: vi.fn(), stopImmediatePropagation: vi.fn(), ...over };
    listeners.click!(e);
    return { e, why };
  };

  it("goes there in place, the heading focused, and never as an entry in the history", () => {
    const { e, why } = click();
    expect(why.focus).toHaveBeenCalledOnce();
    expect(why.scrollIntoView).toHaveBeenCalledOnce();
    expect(e.preventDefault).toHaveBeenCalledOnce();
  });

  it("leaves a click with a modifier key to the browser, and every click to the page's code once it runs", () => {
    for (const { e, why } of [click({ ctrlKey: true }), click({ metaKey: true }), click({ shiftKey: true }), click({ altKey: true }), click({}, true)]) {
      expect(why.focus).not.toHaveBeenCalled();
      expect(e.preventDefault).not.toHaveBeenCalled();
      expect(e.stopImmediatePropagation).not.toHaveBeenCalled();
    }
  });
});

// The derived day: the day's story opens on its own Show, or once every card of the day is open (called or shown).
// A call opens only its own card. These run the head script against a page with a day, its gates and its count.
function dayPage(stored: Record<string, string>, date: string, cards: string[]) {
  const node = (a: Record<string, string>) => {
    const n = {
      a, textContent: "",
      hasAttribute: (k: string) => k in a,
      getAttribute: (k: string) => a[k] ?? null,
      setAttribute: (k: string, v: string) => { a[k] = v; },
      closest: (_: string): unknown => null,
    };
    return n;
  };
  const day = node({ "data-day": date, "data-day-cards": JSON.stringify(cards) });
  const dayGate = node({ "data-why-date": date, "data-why-key": DAY_KEY });
  const cardGates = cards.map((c) => node({ "data-why-date": date, "data-why-key": c }));
  const left = node({ "data-why-left": "" });
  const listeners: Record<string, (e: unknown) => void> = {};
  const attrs = new Set<string>();
  const all = (sel: string): unknown[] => {
    if (sel.startsWith(".why-gate[data-why-date]")) return [dayGate, ...cardGates];
    if (sel === "[data-why-left]") return [left];
    return [];
  };
  const doc = {
    documentElement: { setAttribute: (k: string) => attrs.add(k), removeAttribute: (k: string) => attrs.delete(k), hasAttribute: (k: string) => attrs.has(k) },
    addEventListener: (type: string, f: (e: unknown) => void) => { listeners[type] = f; },
    querySelectorAll: all,
    querySelector: (sel: string) => (sel === "[data-day]" ? day : null),
    getElementById: () => null,
  };
  const storage = { getItem: (k: string) => stored[k] ?? null, setItem: (k: string, v: string) => { stored[k] = v; } };
  new Function("document", "localStorage", HIDE_WHY_SCRIPT)(doc, storage);
  listeners.DOMContentLoaded!({});
  const show = (key: string) => {
    const gate = node({ "data-why-date": date, "data-why-key": key });
    const button = node({ "data-why-show": "" });
    button.closest = (sel: string) => (sel === ".why-gate" ? gate : null);
    listeners.click!({ button: 0, target: { closest: () => button }, stopImmediatePropagation: () => {} });
  };
  return {
    show,
    dayOpen: () => "data-day-open" in day.a,
    storyShown: () => "data-shown" in dayGate.a,
    left: () => left.textContent,
  };
}

describe("the derived day, in the head script", () => {
  const D = "2023-12-19";
  const stored = (ids: string[]) => ({ "mca.revealed": JSON.stringify({ [D]: ids }) });

  it("keeps the story back while any card is still to open, and counts them", () => {
    const p = dayPage(stored(["a"]), D, ["a", "b", "c"]);
    expect(p.dayOpen()).toBe(false);
    expect(p.storyShown()).toBe(false);
    expect(p.left()).toBe("2");
  });

  it("opens a one-card day once its card is open", () => {
    const p = dayPage(stored(["a"]), D, ["a"]);
    expect(p.dayOpen()).toBe(true);
    expect(p.storyShown()).toBe(true);
    expect(p.left()).toBe("0");
  });

  it("opens the day when the last card is opened by Show, and a card's Show opens no other card", () => {
    const p = dayPage({}, D, ["a", "b"]);
    p.show("a");
    expect(p.left()).toBe("1");
    expect(p.dayOpen()).toBe(false);
    p.show("b");
    expect(p.left()).toBe("0");
    expect(p.dayOpen()).toBe(true);
    expect(p.storyShown()).toBe(true);
  });

  it("opens on the day's own Show with cards still to open", () => {
    const p = dayPage({}, D, ["a", "b"]);
    p.show(DAY_KEY);
    expect(p.dayOpen()).toBe(true);
    expect(p.storyShown()).toBe(true);
    expect(p.left()).toBe("2");
  });

  it("reads a stored day key from before this rule (a call used to open the day) as open", () => {
    expect(dayPage(stored([DAY_KEY]), D, ["a"]).storyShown()).toBe(true);
  });
});

describe("the derived day, in the page's code", () => {
  afterEach(() => vi.unstubAllGlobals());
  const D = "2023-12-19";
  const with_ = (ids: string[]) => {
    const store: Record<string, string> = { "mca.revealed": JSON.stringify({ [D]: ids }) };
    vi.stubGlobal("localStorage", { getItem: (k: string) => store[k] ?? null, setItem: (k: string, v: string) => { store[k] = v; } });
  };

  it("counts the cards still to open, and opens the day when none are left", () => {
    with_(["a"]);
    expect(cardsLeft(D, ["a", "b", "c"])).toBe(2);
    expect(dayOpenOn(D, ["a", "b", "c"])).toBe(false);
    expect(cardsLeft(D, ["a"])).toBe(0);
    expect(dayOpenOn(D, ["a"])).toBe(true); // a one-card day
  });

  it("opens on the day's own key; a day with no cards is never opened by the count", () => {
    with_([DAY_KEY]);
    expect(dayOpenOn(D, ["a", "b"])).toBe(true);
    with_([]);
    expect(dayOpenOn(D, [])).toBe(false);
  });

  it("does not count ids that are not the day's cards", () => {
    with_(["release:CPI", "x"]);
    expect(cardsLeft(D, ["a"])).toBe(1);
    expect(dayOpenOn(D, ["a"])).toBe(false);
  });
});

describe("a browser that keeps nothing (storage blocked, or full)", () => {
  afterEach(() => { reveal("2023-12-19", []); vi.unstubAllGlobals(); });
  const D = "2023-12-19", before = JSON.stringify({ "2023-12-18": ["x"] });
  const no = () => { throw new Error("no storage"); };

  it("still opens what the reader asks for, for as long as the page is open", () => {
    for (const getItem of [no, () => before]) {
      vi.stubGlobal("localStorage", { getItem, setItem: no });
      reveal(D, ["a"]);
      reveal(D, ["b"]);
      expect(revealedOn(D)).toEqual(new Set(["a", "b"]));
      expect(cardsLeft(D, ["a", "b", "c"])).toBe(1);
      expect(dayOpenOn(D, ["a", "b"])).toBe(true);
      // Then a write works again: what is stored is the whole of it, and the page reads the store.
      const store: Record<string, string> = {};
      vi.stubGlobal("localStorage", { getItem: (k: string) => store[k] ?? null, setItem: (k: string, v: string) => { store[k] = v; } });
      reveal(D, ["c"]);
      expect(JSON.parse(store["mca.revealed"]!)[D]).toEqual(["a", "b", "c"]);
      store["mca.revealed"] = "{}";
      expect(revealedOn(D)).toEqual(new Set());
    }
  });
});

describe("a card to be practised again", () => {
  afterEach(() => vi.unstubAllGlobals());
  const D = "2023-12-19";
  it("leaves the opened list, and the gates the head script opened for it close; nothing else does", () => {
    const store: Record<string, string> = { "mca.revealed": JSON.stringify({ "2023-12-18": ["a"], [D]: ["a", "b", "release:CPI"] }) };
    vi.stubGlobal("localStorage", { getItem: (k: string) => store[k] ?? null, setItem: (k: string, v: string) => { store[k] = v; } });
    const gate = (whyDate: string, whyKey: string) => ({ dataset: { whyDate, whyKey }, shown: true, removeAttribute() { this.shown = false; } });
    const gates = [gate(D, "a"), gate(D, "b"), gate(D, DAY_KEY), gate(D, "release:CPI"), gate("2023-12-18", "a")];
    const fired = vi.fn();
    vi.stubGlobal("document", { querySelectorAll: () => gates });
    vi.stubGlobal("window", { dispatchEvent: fired });
    expect(dayOpenOn(D, ["a", "b"])).toBe(true);
    hideAgain(D, "a");
    expect(JSON.parse(store["mca.revealed"]!)).toEqual({ "2023-12-18": ["a"], [D]: ["b", "release:CPI"] });
    expect(dayOpenOn(D, ["a", "b"])).toBe(false);
    expect(gates.map((g) => g.shown)).toEqual([false, true, false, true, true]);
    expect(fired).toHaveBeenCalledTimes(1);
  });

  it("leaves a story the reader showed open", () => {
    const store: Record<string, string> = { "mca.revealed": JSON.stringify({ [D]: [DAY_KEY, "a"] }) };
    vi.stubGlobal("localStorage", { getItem: (k: string) => store[k] ?? null, setItem: (k: string, v: string) => { store[k] = v; } });
    vi.stubGlobal("document", { querySelectorAll: () => [] });
    vi.stubGlobal("window", { dispatchEvent: () => true });
    hideAgain(D, "a");
    expect(dayOpenOn(D, ["a"])).toBe(true);
  });
});
