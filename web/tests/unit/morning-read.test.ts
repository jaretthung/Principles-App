import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The morning briefing's reads, with the database replaced. Only PostgREST's "table not found" answer (PGRST205)
// means the briefing isn't set up yet; any other read error still throws, and the fixture path is unchanged.
const mode = { value: "supabase" as "supabase" | "fixtures" };
vi.mock("@/lib/auth", () => ({ requireReader: vi.fn(async () => ({ kind: "owner" })) }));
vi.mock("@/lib/config", () => ({ readConfig: () => ({ mode: mode.value }) }));
const answer = { value: { data: null as unknown, error: null as unknown } };
vi.mock("@/lib/supabase/server", () => ({ createClient: () => client }));

/** A stand-in for supabase-js whose every read gives `answer`. */
const client = {
  from: () => {
    const q = {
      select: () => q, eq: () => q, lt: () => q, gt: () => q, order: () => q, limit: () => q,
      maybeSingle: () => Promise.resolve(answer.value),
      then: (ok: (v: unknown) => unknown, bad?: (e: unknown) => unknown) => Promise.resolve(answer.value).then(ok, bad),
    };
    return q;
  },
};

const MISSING = { code: "PGRST205", message: "Could not find the table 'public.morning_briefs' in the schema cache", details: null, hint: null };
// What an older PostgREST answers: Postgres's undefined_table.
const UNDEFINED_TABLE = { code: "42P01", message: 'relation "public.morning_briefs" does not exist', details: null, hint: null };
const DENIED = { code: "42501", message: "permission denied for table morning_briefs", details: null, hint: null };
// The same words as a missing table, with another code: matched on the code, never the message.
const LOOKALIKE = { code: "PGRST000", message: MISSING.message, details: null, hint: null };

let warn: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  vi.resetModules();
  mode.value = "supabase";
  warn = vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => warn.mockRestore());

const load = () => import("@/lib/morning-read");

describe.each([["PGRST205", MISSING], ["42P01", UNDEFINED_TABLE]] as const)("the morning_briefs table isn't there yet (%s)", (code, error) => {
  beforeEach(() => {
    answer.value = { data: null, error };
  });

  it("is NOT_SET_UP for the newest and a dated edition, null either side, and is said once", async () => {
    const m = await load();
    expect(await (await load()).teaser()).toBeNull();
    expect(await m.newestEdition()).toBe(m.NOT_SET_UP);
    expect(await m.getEdition("2024-12-04")).toBe(m.NOT_SET_UP);
    expect(await m.olderDate("2024-12-04")).toBeNull();
    expect(await m.newerDate("2024-12-04")).toBeNull();
    expect(m.isNotSetUp(await m.newestEdition())).toBe(true);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0]?.[0])).toBe(`morning briefing not set up: morning_briefs not found (${code})`);
  });

  it("leaves the home teaser out, nothing thrown, and says so once however often it is asked", async () => {
    const m = await load();
    expect(await m.teaser()).toBeNull();
    expect(await m.newestEdition()).toBe(m.NOT_SET_UP);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0]?.[0])).toMatch(/^morning briefing not set up/);
  });
});

describe("any other read error still throws", () => {
  for (const [name, error] of [["a permission error", DENIED], ["a missing-table message under another code", LOOKALIKE], ["an error with no code", { message: "fetch failed" }]] as const) {
    it(name, async () => {
      answer.value = { data: null, error };
      const m = await load();
      await expect(m.newestEdition()).rejects.toThrow(/Could not load the newest morning briefing/);
      await expect(m.getEdition("2024-12-04")).rejects.toThrow(/Could not load the morning briefing for 2024-12-04/);
      await expect(m.olderDate("2024-12-04")).rejects.toThrow(/Could not load the briefing before/);
      await expect(m.newerDate("2024-12-04")).rejects.toThrow(/Could not load the briefing after/);
    });
  }
});

describe("fixtures", () => {
  it("reads the sample editions as before", async () => {
    mode.value = "fixtures";
    answer.value = { data: null, error: MISSING };
    const m = await load();
    const n = await m.newestEdition();
    expect(n.state).toBe("ok");
    expect(m.isNotSetUp(n)).toBe(false);
    expect(await m.getEdition("2024-12-04")).toMatchObject({ date: "2024-12-04" });
    expect(warn).not.toHaveBeenCalledWith(expect.stringMatching(/not set up/));
  });
});

describe("the home teaser knows an edition written by code", () => {
  const row = (r: Record<string, unknown>) => { answer.value = { data: [{ date: "2024-10-15", status: "ok", version: "morning-render/1", opener: null, ...r }], error: null }; };
  const codeOnly = async () => (await (await load()).teaser())?.codeOnly;

  it("only by the stored word, in a version this page knows; absent or anything else is as before", async () => {
    row({ written_by: "code" });
    expect(await codeOnly()).toBe(true);
    for (const r of [{}, { written_by: null }, { written_by: "model" }, { written_by: "someone" }, { written_by: "code", version: "morning-render/2" }]) {
      row(r);
      expect(await codeOnly(), JSON.stringify(r)).toBe(false);
    }
  });
});
