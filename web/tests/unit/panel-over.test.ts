import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { STEP_LIMIT_MS, panelHistory } from "@/lib/panel-history";

/** A browser's history, as far as lib/panel-history.ts uses it: entries with a state each, and a place among them. */
let entries: unknown[], at: number;
const go = vi.fn((n: number) => { at += n; });
const push = (state: unknown = {}) => { entries = [...entries.slice(0, at + 1), state]; at++; };

beforeEach(() => {
  vi.useFakeTimers();
  entries = [{}]; at = 0;
  go.mockClear();
  vi.stubGlobal("history", {
    get state() { return entries[at]; },
    replaceState: (s: unknown) => { entries[at] = s; },
    go,
  });
  // A shared link: no page of the app's before it.
  vi.stubGlobal("location", { href: "https://app.test/days/2023-12-19?card=a" });
  vi.stubGlobal("document", { referrer: "" });
  panelHistory.reset();
  // A card's own address loaded, then Next twice: depth 2 over an entry with a panel of its own.
  panelHistory.settle(true);
  for (const card of ["b", "c"]) {
    panelHistory.opened(); push();
    vi.stubGlobal("location", { href: `https://app.test/days/2023-12-19?card=${card}` });
    panelHistory.settle(true);
  }
});
afterEach(() => { panelHistory.reset(); vi.useRealTimers(); vi.unstubAllGlobals(); });

describe("the one step Close keeps from the router", () => {
  it("is its own, onto the walk's first entry, once", () => {
    const showDay = vi.fn();
    expect(panelHistory.closeRoot()).toBe(true);
    panelHistory.closeBack(showDay);
    expect(go).toHaveBeenCalledWith(-2);
    expect(showDay).not.toHaveBeenCalled();
    expect(panelHistory.passing()).toBe(true);
    expect(showDay).toHaveBeenCalledTimes(1);
    expect(panelHistory.passing()).toBe(false);
    expect(showDay).toHaveBeenCalledTimes(1);
  });

  it("is never a Back or Forward with no Close before it, not even onto that entry", () => {
    at = 0;
    expect(panelHistory.passing()).toBe(false);
    at = 1;
    expect(panelHistory.passing()).toBe(false);
  });

  it("is not a move that lands on another card, which came in between", () => {
    const showDay = vi.fn();
    panelHistory.closeBack(showDay);
    at = 1;
    expect(panelHistory.passing()).toBe(false);
    expect(showDay).not.toHaveBeenCalled();
  });

  it("is asked for once, however many Closes come before it is taken", () => {
    const first = vi.fn(), second = vi.fn();
    panelHistory.closeBack(first);
    panelHistory.closeBack(second);
    expect(go).toHaveBeenCalledTimes(1);
    expect(panelHistory.passing()).toBe(true);
    expect(first).toHaveBeenCalledTimes(1);
    expect(second).not.toHaveBeenCalled();
  });

  it("leaves nothing to go back over once taken, until the reader goes Forward to a card again", () => {
    panelHistory.closeBack(vi.fn());
    panelHistory.passing();
    expect(panelHistory.depth()).toBe(0);
    expect(panelHistory.closeRoot()).toBe(false);
    at = 1;
    panelHistory.traversed();
    expect(panelHistory.depth()).toBe(1);
    expect(panelHistory.closeRoot()).toBe(true);
  });

  it("is everyone's to hear when it lands on the day itself, and is asked for once there too", () => {
    panelHistory.closeBack();
    panelHistory.closeBack();
    expect(go).toHaveBeenCalledTimes(1);
    expect(panelHistory.passing()).toBe(false);
    expect(panelHistory.depth()).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("is over after the limit, should the browser never take it", () => {
    const showDay = vi.fn();
    panelHistory.closeBack(showDay);
    vi.advanceTimersByTime(STEP_LIMIT_MS - 1);
    expect(vi.getTimerCount()).toBe(1);
    vi.advanceTimersByTime(1);
    expect(panelHistory.passing()).toBe(false);
    expect(showDay).not.toHaveBeenCalled();
    // And the next Close can ask again.
    panelHistory.closeBack(showDay);
    expect(go).toHaveBeenCalledTimes(2);
  });

  it("is over once the page with the panel is gone", () => {
    const showDay = vi.fn();
    panelHistory.closeBack(showDay);
    panelHistory.reset();
    expect(panelHistory.passing()).toBe(false);
    expect(showDay).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  // Kept whole by the browser and brought back (its back/forward cache), the page is as it was when it was left.
  it("is over once the document is left, so Close works at once on a page brought back, as deep as before", () => {
    panelHistory.closeBack();
    panelHistory.left();
    expect(vi.getTimerCount()).toBe(0);
    expect(panelHistory.depth()).toBe(2);
    panelHistory.closeBack();
    expect(go).toHaveBeenCalledTimes(2);
  });
});
