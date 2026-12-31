import { beforeEach, describe, expect, it, vi } from "vitest";
import fixtures from "@/fixtures/briefs.json";

// The day before and the day after a stored day, with the database replaced: two reads of one row, the date alone.
// Neither opens a stored day, as the day list must.
const mode = { value: "supabase" as "supabase" | "fixtures" };
const requireReader = vi.fn(async () => ({ kind: "owner" }));
vi.mock("@/lib/auth", () => ({ requireReader: () => requireReader() }));
vi.mock("@/lib/config", () => ({ readConfig: () => ({ mode: mode.value }) }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({ from: (t: string) => query(t) }) }));

/** 260 days, oldest first: ten more than the day list reads. */
const STORED = Array.from({ length: 260 }, (_, i) => new Date(Date.UTC(2024, 0, 1 + i)).toISOString().slice(0, 10));
type Answer = { data: unknown; error: { message: string } | null };
let asked: string[] = [];
/** What a read answers instead of the stored days, by the read's own text; undefined answers as usual. */
let instead: (read: string) => Answer | undefined = () => undefined;

/** A stand-in for supabase-js that answers from STORED, by the filters, the order and the limit it is given. */
function query(table: string) {
  let rows = [...STORED];
  const said = [table];
  const q = {
    select: (cols: string) => { said.push(`select ${cols}`); return q; },
    gt: (_: string, d: string) => { said.push(`after ${d}`); rows = rows.filter((r) => r > d); return q; },
    lt: (_: string, d: string) => { said.push(`before ${d}`); rows = rows.filter((r) => r < d); return q; },
    order: (_: string, o: { ascending: boolean }) => { said.push(o.ascending ? "oldest first" : "newest first"); if (!o.ascending) rows.reverse(); return q; },
    limit: (n: number) => { said.push(`limit ${n}`); rows = rows.slice(0, n); return q; },
    then: (ok: (v: Answer) => unknown, bad?: (e: unknown) => unknown) => {
      const read = said.join(", ");
      asked.push(read);
      return Promise.resolve(instead(read) ?? { data: rows.map((date) => ({ date })), error: null }).then(ok, bad);
    },
  };
  return q;
}

beforeEach(() => {
  mode.value = "supabase";
  asked = [];
  instead = () => undefined;
  requireReader.mockReset().mockResolvedValue({ kind: "owner" });
});
const { LIST_LIMIT, neighbours } = await import("@/lib/briefs");
const at = (i: number) => STORED.at(i)!;

describe("the day before and the day after", () => {
  it("are read as one date each, never the list", async () => {
    await neighbours(at(100));
    expect(asked.sort()).toEqual([
      `briefs, select date, after ${at(100)}, oldest first, limit 1`,
      `briefs, select date, before ${at(100)}, newest first, limit 1`,
    ]);
  });

  it("at both ends, in the middle, and for a day older than the newest 250", async () => {
    expect(LIST_LIMIT).toBe(250);
    expect(await neighbours(at(100))).toEqual({ newer: at(101), older: at(99) });
    expect(await neighbours(at(-1)), "the newest has no later day").toEqual({ newer: null, older: at(-2) });
    expect(await neighbours(at(0)), "the oldest has no earlier day").toEqual({ newer: at(1), older: null });
    expect(await neighbours(at(5)), "the 255th newest").toEqual({ newer: at(6), older: at(4) });
  });

  it("a failed read fails both, in the day list's words, whichever of the two it is", async () => {
    for (const side of ["after", "before"]) {
      instead = (read) => (read.includes(side) ? { data: null, error: { message: "canceling statement" } } : undefined);
      await expect(neighbours(at(100)), side).rejects.toThrow("Could not load the day list: canceling statement");
    }
  });

  it("an answer that holds no list of dates is a failure, never 'no such day'", async () => {
    for (const side of ["after", "before"]) {
      for (const data of [null, {}, [{}], [{ date: null }]]) {
        instead = (read) => (read.includes(side) ? { data, error: null } : undefined);
        await expect(neighbours(at(100)), `${side} ${JSON.stringify(data)}`).rejects.toThrow(/^Could not load the day list: /);
      }
    }
  });

  it("reads nothing before the reader's right to read is known", async () => {
    requireReader.mockRejectedValue(new Error("to sign-in"));
    await expect(neighbours(at(100))).rejects.toThrow("to sign-in");
    expect(asked).toEqual([]);
  });

  it("the sample days, at both ends and between", async () => {
    mode.value = "fixtures";
    const days = fixtures.briefs.map((b) => b.date).sort();
    for (const [i, d] of days.entries()) expect(await neighbours(d), d).toEqual({ newer: days[i + 1] ?? null, older: days[i - 1] ?? null });
    expect(asked).toEqual([]);
  });
});
