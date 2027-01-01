import { beforeEach, describe, expect, it, vi } from "vitest";
import { FEAR_GAUGE_CARDS_SELECT, PAIR_CARDS_SELECT, STOCK_CARDS_SELECT } from "@/lib/card-refs";

/* The live read of one stock's days (lib/briefs.ts briefCardsOf): what is asked of the database, and of whom. */

vi.mock("server-only", () => ({}));
const seen = vi.hoisted(() => ({ calls: [] as unknown[][], reader: true, answer: { data: [] as unknown, error: null as unknown } }));
vi.mock("@/lib/auth", () => ({ requireReader: async () => { if (!seen.reader) throw new Error("to sign in"); return { kind: "invited" }; } }));
vi.mock("@/lib/config", async (orig) => ({ ...(await orig<typeof import("@/lib/config")>()), readConfig: () => ({ mode: "supabase" }) }));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => {
    const q: Record<string, unknown> = { then: (done: (v: unknown) => void) => done(seen.answer) };
    for (const m of ["from", "select", "contains", "or", "neq", "order", "limit"]) q[m] = (...a: unknown[]) => { seen.calls.push([m, ...a]); return q; };
    // The client itself is not awaited like a query.
    return { from: q.from };
  },
}));
const { briefCardsOf, briefPairsOf } = await import("@/lib/briefs");
beforeEach(() => { seen.calls = []; seen.reader = true; seen.answer = { data: [], error: null }; });

describe("the live read of one stock's days", () => {
  it("asks the briefs table, as the reader, for the days whose cards hold the ticker, the newest first", async () => {
    seen.answer.data = [{ date: "2024-07-16", c4: "volume-jnj", t4: "JNJ", k4: "volume", c0: "size-v", t0: "V", k0: "size" }];
    expect(await briefCardsOf("JNJ", 6, "2024-12-03")).toEqual([{ date: "2024-07-16", id: "volume-jnj", ticker: "JNJ", check: "volume" }]);
    expect(seen.calls).toEqual([
      ["from", "briefs"], ["select", STOCK_CARDS_SELECT], ["contains", "data_pack->cards", '[{"ticker":"JNJ"}]'],
      ["neq", "date", "2024-12-03"], ["order", "date", { ascending: false }], ["limit", 6]]);
  });

  it("a failed read is an error, never an empty list; and nothing is asked for someone who may not read", async () => {
    seen.answer = { data: null, error: { message: "statement timeout" } };
    await expect(briefCardsOf("JNJ", 21)).rejects.toThrow("statement timeout");
    seen.calls = []; seen.reader = false;
    await expect(briefCardsOf("JNJ", 21)).rejects.toThrow("to sign in");
    expect(seen.calls).toEqual([]);
  });

  it("the fear gauge is asked for by its subject: its cards store no ticker, or the same word", async () => {
    await briefCardsOf("VIX", 21);
    expect(seen.calls.slice(1, 3)).toEqual([["select", FEAR_GAUGE_CARDS_SELECT], ["contains", "data_pack->cards", '[{"subject":"VIX"}]']]);
  });
});

describe("the live read of a name's cards about pairs", () => {
  it("asks, as the reader, for the days whose cards hold the name on either side, the newest first", async () => {
    seen.answer.data = [{ date: "2024-07-16", c0: "broken-pair-spy-tlt", s0: "SPY|TLT", c1: "volume-lqd", s1: "LQD" }];
    expect(await briefPairsOf("TLT", 21)).toEqual([{ date: "2024-07-16", id: "broken-pair-spy-tlt", pair: ["SPY", "TLT"] }]);
    expect(seen.calls).toEqual([
      ["from", "briefs"], ["select", PAIR_CARDS_SELECT],
      ["or", String.raw`data_pack->cards.cs."[{\"lead\":{\"detail\":{\"a\":\"TLT\"}}}]",data_pack->cards.cs."[{\"lead\":{\"detail\":{\"b\":\"TLT\"}}}]"`],
      ["order", "date", { ascending: false }], ["limit", 21]]);
  });

  it("a failed read is an error, never an empty list; and nothing is asked for someone who may not read", async () => {
    seen.answer = { data: null, error: { message: "statement timeout" } };
    await expect(briefPairsOf("TLT", 21)).rejects.toThrow("statement timeout");
    seen.calls = []; seen.reader = false;
    await expect(briefPairsOf("TLT", 21)).rejects.toThrow("to sign in");
    expect(seen.calls).toEqual([]);
  });
});
