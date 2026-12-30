import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/* A panel link tapped while the page's code is taking over is heard before the page has learned its own depth
   (lib/panel-history.ts hearPanelLinks, instrumentation-client.ts). Each test is a page load of its own. */

const DAY = "https://app.test/days/2023-12-19";
let entries: unknown[], heard: Record<string, [(e: unknown) => void, unknown]>;
const push = (url: string) => { entries.push({}); vi.stubGlobal("location", { href: url }); };
const card = (id: string) => `${DAY}?card=${id}`;
const depthStored = () => (entries.at(-1) as { panelDepth?: number }).panelDepth;

/** The app's module as a fresh page load has it, at this address, having come from the day by a plain link or not. */
async function load(url: string, referrer = "") {
  entries = [{}, {}]; heard = {};
  vi.stubGlobal("history", { get state() { return entries.at(-1); }, replaceState: (s: unknown) => { entries[entries.length - 1] = s; }, get length() { return entries.length; } });
  vi.stubGlobal("location", { href: url });
  vi.stubGlobal("performance", { now: () => 0, getEntriesByType: () => [{ type: "navigate", name: url }] });
  vi.stubGlobal("document", { referrer, addEventListener: (type: string, f: (e: unknown) => void, capture: unknown) => { heard[type] = [f, capture]; } });
  vi.resetModules();
  const { hearPanelLinks, panelHistory } = await import("@/lib/panel-history");
  hearPanelLinks();
  return panelHistory;
}
const tap = (more = {}, selector = "a[data-panel-link]") =>
  heard.click![0]({ button: 0, target: { closest: (s: string) => (s === selector ? {} : null) }, ...more });
beforeEach(() => vi.useFakeTimers());
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

describe("a panel link tapped before the page has learned its own depth", () => {
  it("a card on the day: one deep, and the next card two", async () => {
    const h = await load(DAY);
    tap(); h.settle(false);
    push(card("a")); h.settle(true);
    expect([h.depth(), depthStored(), h.closeRoot()]).toEqual([1, 1, false]);
    tap(); push(card("b")); h.settle(true);
    expect([h.depth(), depthStored(), h.closeRoot()]).toEqual([2, 2, false]);
  });

  it("Next, on a card that was itself loaded from the day by an earlier tap: two deep", async () => {
    const h = await load(card("a"), DAY);
    tap(); h.settle(true);
    expect(h.depth()).toBe(1);
    push(card("b")); h.settle(true);
    expect([h.depth(), depthStored(), h.closeRoot()]).toEqual([2, 2, false]);
  });

  it("Next, on a shared card's own address: one deep, over an entry with a panel of its own", async () => {
    const h = await load(card("a"));
    tap(); h.settle(true);
    expect([h.depth(), h.closeRoot()]).toEqual([0, false]);
    push(card("b")); h.settle(true);
    expect([h.depth(), h.closeRoot()]).toEqual([1, true]);
  });

  it("two taps on Next in one go are one", async () => {
    const h = await load(card("a"), DAY);
    tap(); tap(); h.settle(true);
    push(card("b")); h.settle(true);
    expect(h.depth()).toBe(2);
  });

  it.each([["one deep", DAY, 1], ["on its own address", "", 0]])("a tap whose card has not come, then a past case chosen in the card it was made in, %s: no deeper until it comes", async (_what, referrer, deep) => {
    const h = await load(card("a"), referrer);
    tap(); h.settle(true);
    // The case is written into the address of the same entry (components/PastCasesSync.tsx).
    vi.stubGlobal("location", { href: `${card("a")}&case=2022-05-04` }); h.settle(true);
    expect(h.depth()).toBe(deep);
    push(card("b")); h.settle(true);
    expect(h.depth()).toBe(deep + 1);
  });

  it("counts for nothing once the link has led out of the document, or Back has come after it", async () => {
    const h = await load(DAY);
    h.settle(false);
    tap(); h.left();
    push(card("b")); h.settle(true);
    expect(h.depth()).toBe(0);
    const b = await load(DAY);
    tap(); b.traversed(); b.settle(false);
    push(card("b")); b.settle(true);
    expect(b.depth()).toBe(0);
  });
});

it("hears a plain tap on such a link, before next/link does, and no other click", async () => {
  const h = await load(DAY);
  h.settle(false);
  expect(heard.click![1]).toBe(true);
  for (const other of [{ button: 1 }, { metaKey: true }, { ctrlKey: true }, { shiftKey: true }, { altKey: true }]) tap(other);
  tap({}, "a"); tap({ target: null });
  push(card("b")); h.settle(true);
  expect(h.depth()).toBe(0);
});
