import { beforeEach, describe, expect, it, vi } from "vitest";
import packs from "@/fixtures/briefs.json";
import retimes from "@/fixtures/brief-retimes.json";

// The read, in both modes, with the database client replaced. The table may be
// missing (before migration 1300), unreadable or the call may throw: each is
// "no row", with nothing thrown to the page.
const mode = { value: "supabase" as "supabase" | "fixtures" };
vi.mock("@/lib/auth", () => ({ requireReader: vi.fn(async () => ({ kind: "owner" })) }));
vi.mock("@/lib/config", () => ({ readConfig: () => ({ mode: mode.value }) }));
const createClient = vi.fn();
vi.mock("@/lib/supabase/server", () => ({ createClient: () => createClient() }));

const { readCardRetime, RETIME_SELECT } = await import("@/lib/retimes-read");

const DATE = "2024-10-11";
const HASH = (packs.briefs.find((b) => b.date === DATE) as unknown as { pack_hash: string }).pack_hash;
const rows = (retimes as unknown as { rows: Record<string, unknown>[] }).rows;
const row = (id: string) => structuredClone(rows.find((r) => r.card_id === id)!);

/** A stand-in for supabase-js's query builder: records the calls, resolves to `result`. */
function db(result: { data: unknown; error: unknown }) {
  const calls: [string, ...unknown[]][] = [];
  const q = {
    select: (...a: unknown[]) => { calls.push(["select", ...a]); return q; },
    eq: (...a: unknown[]) => { calls.push(["eq", ...a]); return q; },
    then: (ok: (v: unknown) => unknown, bad?: (e: unknown) => unknown) => Promise.resolve(result).then(ok, bad),
  };
  return { calls, client: { from: (t: string) => { calls.push(["from", t]); return q; } } };
}

let errors: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  mode.value = "supabase";
  createClient.mockReset();
  errors = vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("brief_retimes read, live", () => {
  it("asks for this date, card and pack hash, with only the listed columns", async () => {
    const d = db({ data: [row("streak-pep-200d")], error: null });
    createClient.mockResolvedValue(d.client);
    const r = await readCardRetime(DATE, HASH, "streak-pep-200d");
    expect(r?.outcome).toBe("retimed");
    expect(d.calls).toEqual([
      ["from", "brief_retimes"],
      ["select", RETIME_SELECT],
      ["eq", "date", DATE], ["eq", "card_id", "streak-pep-200d"], ["eq", "pack_hash", HASH],
    ]);
    expect(RETIME_SELECT).toBe("date,card_id,ticker,outcome,timing,cause_fit,bars,retime_version,pack_hash,retimed_at");
  });

  it("the table missing is no row, said only in the server log", async () => {
    for (const error of [
      { code: "PGRST205", message: "Could not find the table 'public.brief_retimes' in the schema cache" },
      { code: "42P01", message: 'relation "public.brief_retimes" does not exist' },
      { code: "42501", message: "permission denied for table brief_retimes" },
      { message: "mock-supabase: no route for GET /rest/v1/brief_retimes" },
    ]) {
      createClient.mockResolvedValue(db({ data: null, error }).client);
      await expect(readCardRetime(DATE, HASH, "streak-pep-200d")).resolves.toBeNull();
    }
    expect(errors).toHaveBeenCalledTimes(4);
    expect(String(errors.mock.calls[0]![0])).toContain("[brief_retimes] read failed");
  });

  it("a client or network that throws is no row too", async () => {
    createClient.mockRejectedValue(new Error("fetch failed"));
    await expect(readCardRetime(DATE, HASH, "streak-pep-200d")).resolves.toBeNull();
    createClient.mockResolvedValue({ from: () => { throw new Error("boom"); } });
    await expect(readCardRetime(DATE, HASH, "streak-pep-200d")).resolves.toBeNull();
    expect(String(errors.mock.calls[0]![0])).toContain("[brief_retimes] read threw");
  });

  it("a row the database returns for another pack hash is still never shown", async () => {
    createClient.mockResolvedValue(db({ data: [{ ...row("streak-pep-200d"), pack_hash: "sha256:older" }], error: null }).client);
    await expect(readCardRetime(DATE, HASH, "streak-pep-200d")).resolves.toBeNull();
  });

  it("with no pack hash it doesn't read at all", async () => {
    await expect(readCardRetime(DATE, null, "streak-pep-200d")).resolves.toBeNull();
    expect(createClient).not.toHaveBeenCalled();
  });
});

describe("brief_retimes read, fixtures", () => {
  it("reads the synthetic rows through the same match", async () => {
    mode.value = "fixtures";
    expect((await readCardRetime(DATE, HASH, "streak-pep-200d"))?.outcome).toBe("retimed");
    expect((await readCardRetime(DATE, HASH, "size-ma"))?.outcome).toBe("never_served");
    // Stored against an older pack: never shown.
    expect(await readCardRetime(DATE, HASH, "size-intc")).toBeNull();
    expect(await readCardRetime(DATE, HASH, "size-acn")).toBeNull();
    expect(createClient).not.toHaveBeenCalled();
  });
});
