import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/* Where a panel was scrolled to when the reader left it (lib/panel-place.ts): what is written on the history entry and
   when, when a panel is put back, and what ends the waiting. Each test is a page load of its own. Time and frames are the
   fake timers' (a frame every 16 ms). */

const HERE = "https://app.test/days/2023-12-19?card=a";
const NEXT = { __NA: true, __PRIVATE_NEXTJS_INTERNALS_TREE: { tree: ["", {}] } };
const DEPTH = { panelDepth: 2, panelRootOpen: false };
const PLACE = { top: 1500, length: 2671, width: 390, link: 1 };
let state: Record<string, unknown> | null, heard: Record<string, ((e: unknown) => void)[]>, focused: unknown;

type Link = { href: string; hash: string; target: string; inside: string | null; seen: boolean; checkVisibility(): boolean; focus(): void; closest(s: string): unknown };
let sheet: { scrollTop: number; scrollHeight: number; scrollTo: ReturnType<typeof vi.fn>; querySelectorAll(): Link[] };
/** A link in the panel, or one it stands in (`inside`: a selector it answers to). */
function link(href: string, more: Partial<Link> = {}): Link {
  const l: Link = {
    href, hash: new URL(href).hash, target: "", inside: null, seen: true,
    checkVisibility: () => l.seen, focus: () => { focused = l; },
    closest: (s) => (s === "dialog.detail a[href]" ? l : s === "dialog" ? sheet : l.inside && s.includes(l.inside) ? {} : null), ...more,
  };
  return l;
}
let links: Link[];

async function load(type = "navigate", href = HERE) {
  heard = {};
  const on = { addEventListener: (t: string, f: (e: unknown) => void) => { (heard[t] ??= []).push(f); }, removeEventListener: (t: string, f: (e: unknown) => void) => { heard[t] = (heard[t] ?? []).filter((x) => x !== f); } };
  vi.stubGlobal("history", { get state() { return state; }, replaceState: (s: typeof state) => { state = s; } });
  vi.stubGlobal("location", { href, hash: new URL(href).hash });
  vi.stubGlobal("performance", { now: () => Date.now(), getEntriesByType: () => [{ type }] });
  vi.stubGlobal("innerWidth", 390);
  vi.stubGlobal("window", on);
  vi.stubGlobal("document", { ...on, get activeElement() { return focused; } });
  vi.stubGlobal("requestAnimationFrame", (f: () => void) => setTimeout(f, 16));
  vi.stubGlobal("cancelAnimationFrame", (n: ReturnType<typeof setTimeout>) => clearTimeout(n));
  vi.resetModules();
  const m = await import("@/lib/panel-place");
  m.hearPanelLeft();
  return m;
}
const fire = (t: string, e: unknown = {}) => { for (const f of [...(heard[t] ?? [])]) f(e); };
const click = (target: Link, more = {}) => fire("click", { button: 0, target, ...more });

beforeEach(() => {
  vi.useFakeTimers();
  state = { ...NEXT, ...DEPTH };
  focused = "the heading";
  links = [link("https://app.test/days/2023-12-18"), link("https://example.com/story")];
  sheet = { scrollTop: 1500, scrollHeight: 2671, scrollTo: vi.fn((to: { top: number }) => { sheet.scrollTop = to.top; }), querySelectorAll: () => links };
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

describe("what is written on the entry", () => {
  it("four numbers, beside what Next and the panel's depth keep there", async () => {
    await load();
    click(links[1]!);
    expect(state).toEqual({ ...NEXT, ...DEPTH, panelPlace: PLACE });
  });

  it("an entry with nothing on it yet: a link tapped before Next has written its own", async () => {
    await load();
    state = null;
    click(links[1]!);
    expect(state).toEqual({ panelPlace: PLACE });
  });

  it.each<[string, () => [Link, object?]]>([
    ["a new tab", () => [links[1]!, { metaKey: true }]],
    ["another button", () => [links[1]!, { button: 1 }]],
    ["a link that opens elsewhere", () => [link("https://example.com/", { target: "_blank" })]],
    ["Close", () => [link("https://app.test/days/2023-12-19", { inside: ".detail__close" })]],
    ["a link to the page behind the panel", () => [link("https://app.test/days/2023-12-19", { inside: "[data-close-to]" })]],
    ["a place in the panel itself", () => [link(`${HERE}#why`)]],
    ["a link outside a panel", () => [link("https://app.test/days", { closest: () => null })]],
  ])("nothing for %s", async (_, of) => {
    await load();
    click(...of());
    expect(state).toEqual({ ...NEXT, ...DEPTH });
  });
});

describe("which panel is put back", () => {
  it("one come back to: by a page load, or by Back within the page", async () => {
    state!.panelPlace = PLACE;
    expect((await load("back_forward")).placeHere()).toEqual(PLACE);
    const m = await load();
    expect(m.placeHere()).toBeNull(); // the entry kept it, but this is no Back
    m.cameBack();
    expect(m.placeHere()).toEqual(PLACE);
  });

  it("not a reload, an address with a place in it, an entry without one, or a panel left at its top", async () => {
    state!.panelPlace = PLACE;
    expect((await load("reload")).placeHere()).toBeNull();
    expect((await load("back_forward", `${HERE}#why`)).placeHere()).toBeNull();
    const m = await load("back_forward");
    for (const p of [undefined, null, { ...PLACE, top: 0 }, { top: 5 }, { ...PLACE, top: "1500" }, { ...PLACE, length: NaN }]) {
      state = { ...NEXT, panelPlace: p };
      expect(m.placeHere()).toBeNull();
    }
    state = null;
    expect(m.placeHere()).toBeNull();
  });
});

describe("putting it back", () => {
  const heading = () => ({ focus: () => { focused = "the heading"; } }) as unknown as HTMLElement;
  const put = async () => (await load("back_forward")).putBack(sheet as unknown as HTMLElement, PLACE, heading);
  const moved = () => sheet.scrollTo.mock.calls;

  it("at once where the panel has its length, without a smooth scroll; then the focus on the link they left by", async () => {
    sheet.scrollTop = 0;
    await put();
    expect(moved()).toEqual([[{ top: 1500, behavior: "instant" }]]);
    expect(focused).toBe("the heading");
    vi.advanceTimersByTime(1);
    expect(focused).toBe(links[1]);
  });

  it("within a pixel of its length, and no further off", async () => {
    sheet.scrollHeight = 2672; await put();
    expect(moved()).toHaveLength(1);
    sheet.scrollHeight = 2669; await put(); vi.advanceTimersByTime(3000);
    expect(moved()).toHaveLength(1);
  });

  it("once it has its length, and only once", async () => {
    sheet.scrollHeight = 2032; await put(); vi.advanceTimersByTime(300);
    expect(moved()).toEqual([]);
    sheet.scrollHeight = 2671; vi.advanceTimersByTime(3000);
    expect(moved()).toHaveLength(1);
  });

  it("never after a second, nor at another width", async () => {
    sheet.scrollHeight = 2032; await put(); vi.advanceTimersByTime(1100);
    sheet.scrollHeight = 2671; vi.advanceTimersByTime(3000);
    await put(); // at its length now, so this one is
    expect(moved()).toHaveLength(1);
    const m = await load("back_forward");
    vi.stubGlobal("innerWidth", 844);
    m.putBack(sheet as unknown as HTMLElement, PLACE, heading); vi.advanceTimersByTime(3000);
    expect(moved()).toHaveLength(1);
  });

  it.each(["wheel", "touchstart", "pointerdown", "keydown"])("never once the reader has begun: %s", async (t) => {
    sheet.scrollHeight = 2032; await put(); vi.advanceTimersByTime(100);
    fire(t);
    sheet.scrollHeight = 2671; vi.advanceTimersByTime(3000);
    expect(moved()).toEqual([]);
    expect(focused).toBe("the heading");
    expect(HANDS.flatMap((x) => heard[x] ?? [])).toEqual([]);
  });

  it("the focus stays where the reader put it; the heading has it where the link is hidden or gone", async () => {
    await put(); focused = "a field"; vi.advanceTimersByTime(10);
    expect(focused).toBe("a field");
    // The first link holds it when a dialog opens (showModal).
    links[1]!.seen = false; focused = links[0]; await put(); vi.advanceTimersByTime(10);
    expect(focused).toBe("the heading");
    focused = links[0]; links = []; await put(); vi.advanceTimersByTime(10);
    expect(focused).toBe("the heading");
  });

  it("stopped (the panel is gone), it does nothing more", async () => {
    sheet.scrollHeight = 2032;
    (await put())();
    sheet.scrollHeight = 2671; vi.advanceTimersByTime(3000);
    expect(moved()).toEqual([]);
  });
});

describe("bringing something into view after giving it the focus", () => {
  const bring = async () => { const show = vi.fn(); return { show, stop: (await load()).bringIntoView(show) }; };

  it("at once, and once more when the browser's own scroll to the focus is through; then nothing is listened to", async () => {
    const { show } = await bring();
    expect(show).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(3000);
    expect(show).toHaveBeenCalledTimes(2);
    expect(HANDS.flatMap((x) => heard[x] ?? [])).toEqual([]);
  });

  it.each(["wheel", "touchstart", "pointerdown", "keydown"])("not again once the reader has begun: %s", async (t) => {
    const { show } = await bring();
    fire(t); vi.advanceTimersByTime(3000);
    expect(show).toHaveBeenCalledTimes(1);
    expect(HANDS.flatMap((x) => heard[x] ?? [])).toEqual([]);
  });

  it("nor once the card is gone", async () => {
    const { show, stop } = await bring();
    stop(); vi.advanceTimersByTime(3000);
    expect(show).toHaveBeenCalledTimes(1);
  });
});
const HANDS = ["wheel", "touchstart", "pointerdown", "keydown"];
