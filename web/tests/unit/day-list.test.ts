import { describe, expect, it } from "vitest";
import { spyOf } from "@/lib/day-list";

// The day list's row beyond the counts: SPY's move from the glance.

describe("spyOf", () => {
  it("picks SPY by ticker, never by position", () => {
    const spy = { ticker: "SPY", return: -0.01, z: -1, percentile: 0.8, n_history: 100, n_as_extreme: 20 };
    expect(spyOf([{ ticker: "QQQ", return: 0.02, z: 1, percentile: 0.5 }, spy])).toBe(spy);
  });
  it("is null when the glance has no SPY, no finite move, or is not a list", () => {
    expect(spyOf([{ ticker: "QQQ", return: 0.02 }])).toBeNull();
    expect(spyOf([{ ticker: "SPY", return: null }])).toBeNull();
    expect(spyOf([{ ticker: "SPY", return: Number.NaN }])).toBeNull();
    expect(spyOf(null)).toBeNull();
    expect(spyOf({ SPY: 1 })).toBeNull();
  });
});
