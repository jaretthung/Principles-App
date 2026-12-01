import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import {
  CALL_CAUSE_TYPES, FORM_FIELDS, MIN_SCORED, runningRecord, GRANTED_COLUMNS, callMoveText, callStanding, callText, callTargetOf, instrumentsOf,
  parseCall, refusalText, saveCall, type CallRow, type InsertClient,
} from "@/lib/calls";

vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({ headers: async () => ({ get: () => null }), cookies: async () => ({ getAll: () => [], set: () => {} }) }));
const getClaims = vi.fn();
const insert = vi.fn();
const from = vi.fn(() => ({ insert }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({ auth: { getClaims }, from }) }));

const { recordCall } = await import("@/app/calls/actions");
const { YourCall } = await import("@/components/YourCall");

const LIVE = { MCA_DATA_SOURCE: "supabase", SUPABASE_URL: "https://abc.supabase.co", SUPABASE_PUBLISHABLE_KEY: "sb_publishable_x" };

function form(fields: Record<string, string>): FormData {
  const f = new FormData();
  for (const [k, v] of Object.entries(fields)) f.set(k, v);
  return f;
}
const GOOD = { instrument: "acn", direction: "up", horizon: "5", reason: "  Results beat, guidance raised  ", cause_type: "none" };

function inserting(result: { data: { id: number } | null; error: { code?: string; message?: string } | null }) {
  const single = vi.fn(async () => result);
  const select = vi.fn(() => ({ single }));
  insert.mockImplementation(() => ({ select }));
  return { single, select };
}

beforeEach(() => { getClaims.mockReset(); insert.mockReset(); from.mockClear(); });
afterEach(() => { vi.unstubAllEnvs(); });

describe("a call's form", () => {
  it("sends only columns the database grants for insert, and every granted one but principle_id", () => {
    expect(GRANTED_COLUMNS.filter((c) => c !== "principle_id")).toEqual([...FORM_FIELDS]);
    for (const banned of ["user_id", "created_at", "start_date", "closes_at", "move", "hit", "outcome", "scored_at", "origin_key"]) {
      expect(FORM_FIELDS as readonly string[]).not.toContain(banned);
    }
  });

  it("renders exactly the granted fields, named as the columns", () => {
    const html = renderToStaticMarkup(<YourCall date="2024-10-11" cardId="size-acn" target={{ instruments: ["VIX", "SPY"], notes: { VIX: "index level, not tradable" } }} benchmarks={["SPY", "QQQ"]} enabled />);
    const names = new Set([...html.matchAll(/ name="([^"]+)"/g)].map((m) => m[1]));
    expect([...names].sort()).toEqual([...FORM_FIELDS].sort());
    expect(html).toContain("A recorded call can’t be edited or deleted");
  });

  it("on the synthetic copy shows the form switched off, with a note", () => {
    const html = renderToStaticMarkup(<YourCall date="2024-10-11" cardId="size-acn" target={{ instruments: ["ACN"] }} benchmarks={[]} enabled={false} />);
    expect(html).toContain('data-testid="call-disabled"');
    expect(html).toMatch(/<fieldset class="call__fields" disabled=""/);
  });

  it("says so when a card has nothing to call", () => {
    const html = renderToStaticMarkup(<YourCall date="2024-10-11" cardId="size-acn" target={{ instruments: [] }} benchmarks={[]} enabled />);
    expect(html).toContain("no single fund or stock");
    expect(html).not.toContain("<form");
  });
});

describe("checking a call", () => {
  it("keeps a good call, trimmed and upper-cased, with no benchmark for up or down", () => {
    expect(parseCall(form(GOOD))).toEqual({
      ok: true, row: { instrument: "ACN", benchmark: null, direction: "up", horizon: 5, reason: "Results beat, guidance raised", cause_type: null },
    });
  });
  it("drops a typed benchmark unless the call is against one", () => {
    const r = parseCall(form({ ...GOOD, benchmark: "SPY" }));
    expect(r.ok && r.row.benchmark).toBe(null);
  });
  it("needs a benchmark, other than the instrument, to beat or trail", () => {
    expect(parseCall(form({ ...GOOD, direction: "over", benchmark: "" }))).toMatchObject({ ok: false, errors: { benchmark: expect.any(String) } });
    expect(parseCall(form({ ...GOOD, direction: "under", benchmark: "acn" }))).toMatchObject({ ok: false, errors: { benchmark: "Choose a benchmark other than ACN." } });
    const r = parseCall(form({ ...GOOD, direction: "over", benchmark: "spy" }));
    expect(r.ok && r.row).toMatchObject({ direction: "over", benchmark: "SPY" });
  });
  it("refuses a missing direction, an unoffered horizon, a blank reason and an unknown cause", () => {
    const r = parseCall(form({ instrument: "ACN", horizon: "7", reason: "   ", cause_type: "none_found" }));
    expect(r.ok).toBe(false);
    if (!r.ok) expect(Object.keys(r.errors).sort()).toEqual(["cause_type", "direction", "horizon", "reason"]);
  });
  it("offers the brief's cause kinds less none_found, as the database allows", () => {
    expect(CALL_CAUSE_TYPES).toHaveLength(12);
    expect(CALL_CAUSE_TYPES).not.toContain("none_found");
  });
  it("finds the instruments in a card's subject", () => {
    expect(instrumentsOf("ACN")).toEqual(["ACN"]);
    expect(instrumentsOf("PEP:200d")).toEqual(["PEP"]);
    expect(instrumentsOf("SPY|TLT")).toEqual(["SPY", "TLT"]);
    expect(instrumentsOf("tariff headlines")).toEqual([]);
    expect(instrumentsOf("market:breadth")).toEqual([]);
  });
  it("offers each kind of card what the daily job can score", () => {
    expect(callTargetOf("size", "ACN")).toEqual({ instruments: ["ACN"] });
    expect(callTargetOf("streak", "PEP:200d")).toEqual({ instruments: ["PEP"] });
    expect(callTargetOf("broken_pair", "SPY|TLT")).toEqual({ instruments: ["SPY"], benchmark: "TLT", relativeOnly: true });
    expect(callTargetOf("fear_gauge", "VIX")).toEqual({ instruments: ["VIX", "SPY"], notes: { VIX: "index level, not tradable" } });
    expect(callTargetOf("under_surface", "market:breadth")).toEqual({ instruments: ["RSP"], benchmark: "SPY", relativeOnly: true });
    expect(callTargetOf("under_surface", "market:equal_weight_gap")).toMatchObject({ instruments: ["RSP"] });
    for (const [check, subject] of [["under_surface", "market:sector_spread"], ["news_spike", "tariffs"], ["data_surprise", "CPI"], ["sector_spread", "XLK|XLE"]]) {
      expect(callTargetOf(check!, subject!).instruments, check).toEqual([]);
    }
  });
  it("names VIX as an index level, and a pair card offers only a call against the other fund", () => {
    const vix = renderToStaticMarkup(<YourCall date="d" cardId="c" target={callTargetOf("fear_gauge", "VIX")} benchmarks={[]} enabled />);
    expect(vix).toContain("VIX (index level, not tradable)");
    const pair = renderToStaticMarkup(<YourCall date="d" cardId="c" target={callTargetOf("broken_pair", "SPY|TLT")} benchmarks={[]} enabled />);
    expect(pair).not.toContain('value="up"');
    expect(pair).toContain('value="over"');
    expect(pair).toMatch(/aria-describedby="[^"]*" name="benchmark" value="TLT"/);
  });
  it("says the call in words", () => {
    expect(callText({ instrument: "ACN", benchmark: null, direction: "up", horizon: 1 })).toBe("ACN up over 1 session");
    expect(callText({ instrument: "SMH", benchmark: "SPY", direction: "over", horizon: 5 })).toBe("SMH to beat SPY over 5 sessions");
    expect(callText({ instrument: "SMH", benchmark: "SPY", direction: "under", horizon: 20 })).toBe("SMH to trail SPY over 20 sessions");
  });
});

describe("saving a call", () => {
  const row: CallRow = { instrument: "ACN", benchmark: null, direction: "up", horizon: 5, reason: "r", cause_type: null };

  it("inserts only the granted columns into market_views", async () => {
    inserting({ data: { id: 7 }, error: null });
    const db = { from } as unknown as InsertClient;
    const sneaky = { ...row, user_id: "someone-else", hit: true } as unknown as CallRow;
    expect(await saveCall(db, sneaky)).toMatchObject({ status: "saved", id: 7 });
    expect(from).toHaveBeenCalledWith("market_views");
    expect(Object.keys(insert.mock.calls[0]![0] as object).sort()).toEqual([...FORM_FIELDS].sort());
  });

  it("shows the database's refusal plainly, with its own words kept", async () => {
    inserting({ data: null, error: { code: "42501", message: 'new row violates row-level security policy for table "market_views"' } });
    expect(await saveCall({ from } as unknown as InsertClient, row)).toEqual({
      status: "refused",
      message: "The database refused this call: only the owner’s account can record calls.",
      detail: 'new row violates row-level security policy for table "market_views"',
    });
    expect(refusalText({ code: "23514", message: "check" }).message).toMatch(/not allowed/);
    expect(refusalText({ code: "XX000" }).message).toBe("The database refused this call.");
  });
});

describe("the record-a-call action", () => {
  it("refuses on the synthetic copy without touching the database", async () => {
    vi.stubEnv("MCA_DATA_SOURCE", "fixtures");
    const r = await recordCall({ status: "idle" }, form(GOOD));
    expect(r).toMatchObject({ status: "refused" });
    expect(getClaims).not.toHaveBeenCalled();
    expect(from).not.toHaveBeenCalled();
  });

  it("refuses when signed out, or signed in anonymously, before any insert", async () => {
    for (const [k, v] of Object.entries(LIVE)) vi.stubEnv(k, v);
    getClaims.mockResolvedValueOnce({ data: null, error: { message: "no session" } });
    expect(await recordCall({ status: "idle" }, form(GOOD))).toEqual({ status: "refused", message: "Sign in to record a call." });
    getClaims.mockResolvedValueOnce({ data: { claims: { sub: "u", is_anonymous: true } }, error: null });
    expect(await recordCall({ status: "idle" }, form(GOOD))).toEqual({ status: "refused", message: "Sign in to record a call." });
    expect(from).not.toHaveBeenCalled();
  });

  it("signed in, checks the form, then lets the database decide", async () => {
    for (const [k, v] of Object.entries(LIVE)) vi.stubEnv(k, v);
    getClaims.mockResolvedValue({ data: { claims: { sub: "u", is_anonymous: false } }, error: null });
    expect(await recordCall({ status: "idle" }, form({ ...GOOD, reason: "" }))).toMatchObject({ status: "invalid" });
    expect(from).not.toHaveBeenCalled();
    inserting({ data: { id: 3 }, error: null });
    expect(await recordCall({ status: "idle" }, form(GOOD))).toMatchObject({ status: "saved", id: 3 });
  });
});

describe("reading a call back", () => {
  it("says where it stands", () => {
    expect(callStanding({ start_date: null, closes_at: null, scored_at: null, hit: null }).text).toBe("Not started yet");
    expect(callStanding({ start_date: "2026-11-30", closes_at: "2026-12-29", scored_at: null, hit: null }).text).toBe("Waiting for the close");
    expect(callStanding({ start_date: "a", closes_at: "b", scored_at: "c", hit: true }).kind).toBe("hit");
    expect(callStanding({ start_date: "a", closes_at: "b", scored_at: "c", hit: false }).kind).toBe("miss");
  });
  it("prints the move in percentage points, against the benchmark when there is one, with a true minus sign", () => {
    expect(callMoveText(1.844, "%")).toBe("+1.84%");
    expect(callMoveText(-0.5, "percentage points (target minus benchmark)", "SPY")).toBe("−0.50 pts vs SPY");
    expect(callMoveText(null)).toBe(null);
  });
});

describe("the running record", () => {
  const scored = (horizon: number, hit: boolean, move: number, units = "%") => ({ horizon, hit, move, outcome: { units } });
  const open = (horizon: number) => ({ horizon, hit: null, move: null, outcome: null });

  it("is split by horizon, shortest first, never blended", () => {
    const lines = runningRecord([open(20), scored(5, true, 2), scored(5, false, -1), open(5), scored(1, true, 0.5)]);
    expect(lines.map((l) => [l.horizon, l.calls, l.scored, l.hits])).toEqual([[1, 1, 1, 1], [5, 3, 2, 1], [20, 1, 0, 0]]);
    expect(lines[1]).toMatchObject({ avgHit: 2, avgMiss: -1, units: "%", mixedUnits: false });
  });
  it("leaves out a call the job could not score, and averages nothing across units", () => {
    const [l] = runningRecord([{ horizon: 5, hit: null, move: null, outcome: { units: "%" } }, scored(5, true, 3), scored(5, true, 1.2, "percentage points (target minus benchmark)")]);
    expect(l).toMatchObject({ calls: 3, scored: 2, hits: 2, avgHit: null, mixedUnits: true });
  });
  it("waits for ten scored calls before a rate", () => {
    expect(MIN_SCORED).toBe(10);
  });
});
