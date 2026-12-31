import { beforeEach, describe, expect, it, vi } from "vitest";
import { STOCK_CARDS_SELECT } from "@/lib/card-refs";

/* The live read of one stock's days (lib/briefs.ts briefCardsOf): what is asked of the database, and of whom. */

vi.mock("server-only", () => ({}));
const seen = vi.hoisted(() => ({ calls: [] as unknown[][], reader: true, answer: { data: [] as unknown, error: null as unknown } }));
vi.mock("@/lib/auth", () => ({ requireReader: async () => { if (!seen.reader) throw new Error("to sign in"); return { kind: "invited" }; } }));
vi.mock("@/lib/config", async (orig) => ({ ...(await orig<typeof import("@/lib/config")>()), readConfig: () => ({ mode: "supabase" }) }));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => {
    const q: Record<string, unknown> = { then: (done: (v: unknown) => void) => done(seen.answer) };
    for (const m of ["from", "select", "contains", "neq", "order", "limit"]) q[m] = (...a: unknown[]) => { seen.calls.push([m, ...a]); return q; };
    // The client itself is not awaited like a query.
    return { from: q.from };
  },
}));
const { briefCardsOf } = await import("@/lib/briefs");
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
});
