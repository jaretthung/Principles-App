import { unstable_isUnrecognizedActionError } from "next/navigation";
import { UnrecognizedActionError } from "next/dist/client/components/unrecognized-action-error";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import {
  CALL_CAUSE_TYPES, FORM_FIELDS, MIN_SCORED, runningRecord, GRANTED_COLUMNS, callMoveText, callStanding, callText, callTargetOf, instrumentsOf,
  ORIGIN_FIELDS, callOrigin, checkTarget, parseCall, refusalText, saveCall, type CallRow, type InsertClient,
} from "@/lib/calls";

vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({ headers: async () => ({ get: () => null }), cookies: async () => ({ getAll: () => [], set: () => {} }) }));
const getClaims = vi.fn();
const insert = vi.fn();
const from = vi.fn(() => ({ insert }));
// my_access(): the owner unless a test says otherwise.
const rpc = vi.fn();
beforeEach(() => { rpc.mockReset(); rpc.mockResolvedValue({ data: "owner", error: null }); });
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({ auth: { getClaims }, from, rpc }) }));
const getBrief = vi.fn();
vi.mock("@/lib/briefs", () => ({ getBrief }));
// The stored day the action looks the card up in: one single-stock card and one pair.
const DAY = {
  date: "2024-10-11",
  data_pack: {
    cards: [
      { id: "size-acn", check: "size", lead: { subject: "ACN" } },
      { id: "pair-spy-tlt", check: "broken_pair", lead: { subject: "SPY|TLT" } },
    ],
  },
};

const { recordCall } = await import("@/app/calls/actions");
const { YourCall } = await import("@/components/YourCall");

const LIVE = { MCA_DATA_SOURCE: "supabase", SUPABASE_URL: "https://abc.supabase.co", SUPABASE_PUBLISHABLE_KEY: "sb_publishable_x" };

function form(fields: Record<string, string>): FormData {
  const f = new FormData();
  for (const [k, v] of Object.entries(fields)) f.set(k, v);
  return f;
}
const GOOD = {
  date: "2024-10-11", card: "size-acn",
  instrument: "acn", direction: "up", horizon: "5", reason: "  Results beat, guidance raised  ", cause_type: "none",
};
/** GOOD's own fields as a refusal sends them back: as posted, untrimmed, without the origin. */
const TYPED = { instrument: "acn", direction: "up", horizon: "5", reason: "  Results beat, guidance raised  ", cause_type: "none" };

function inserting(result: { data: { id: number } | null; error: { code?: string; message?: string } | null; status?: number }) {
  const single = vi.fn(async () => result);
  const select = vi.fn(() => ({ single }));
  insert.mockImplementation(() => ({ select }));
  return { single, select };
}

beforeEach(() => {
  getClaims.mockReset(); insert.mockReset(); from.mockClear();
  getBrief.mockReset(); getBrief.mockImplementation(async (d: string) => (d === DAY.date ? DAY : null));
});
afterEach(() => { vi.unstubAllEnvs(); });

describe("a call's form", () => {
  it("sends only columns the database grants for insert, and every granted one but principle_id", () => {
    expect(GRANTED_COLUMNS.filter((c) => c !== "principle_id")).toEqual([...FORM_FIELDS]);
    for (const banned of ["user_id", "created_at", "start_date", "closes_at", "move", "hit", "outcome", "scored_at", "origin_key"]) {
      expect(FORM_FIELDS as readonly string[]).not.toContain(banned);
    }
  });

  it("renders exactly the granted fields, named as the columns, plus the day and card it came from", () => {
    const html = renderToStaticMarkup(<YourCall date="2024-10-11" cardId="size-acn" target={{ instruments: ["VIX", "SPY"], notes: { VIX: "index level, not tradable" } }} benchmarks={["SPY", "QQQ"]} enabled />);
    const names = new Set([...html.matchAll(/ name="([^"]+)"/g)].map((m) => m[1]));
    expect([...names].sort()).toEqual([...FORM_FIELDS, ...ORIGIN_FIELDS].sort());
    expect(html).toContain('name="date" value="2024-10-11"');
    expect(html).toContain('name="card" value="size-acn"');
    // The origin fields are looked up, never written.
    for (const f of ORIGIN_FIELDS) expect(GRANTED_COLUMNS as readonly string[]).not.toContain(f);
    expect(html).toContain("A recorded call can’t be edited or deleted");
  });

  it("on the synthetic copy shows the form switched off, with a note", () => {
    const html = renderToStaticMarkup(<YourCall date="2024-10-11" cardId="size-acn" target={{ instruments: ["ACN"] }} benchmarks={[]} enabled={false} />);
    expect(html).toContain('data-testid="call-disabled"');
    expect(html).toMatch(/<fieldset class="call__fields" disabled=""/);
    // The button stands outside the fields, so it is switched off by itself.
    expect(html).toMatch(/<button type="submit"[^>]* disabled=""[^>]*>Record my call</);
  });

  it("for an invited reader shows the form switched off, with no button, under a line saying calls are the owner's", () => {
    const html = renderToStaticMarkup(<YourCall date="2024-10-11" cardId="size-acn" target={{ instruments: ["ACN"] }} benchmarks={[]} enabled readerOnly />);
    expect(html).toContain('data-testid="call-reader"');
    expect(html).toContain(">Making calls is for the app’s owner, so the form is switched off.<");
    expect(html).not.toContain('data-testid="call-disabled"');
    expect(html).toMatch(/<fieldset class="call__fields" disabled=""/);
    expect(html).not.toContain("Record my call");
    expect(html).not.toContain('type="submit"');
    // The line comes before the form it explains.
    expect(html.indexOf("call-reader")).toBeLessThan(html.indexOf("<form"));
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
    expect(callText({ instrument: "ACN", benchmark: null, direction: "up", horizon: 1 })).toBe("ACN up over 1 trading day");
    expect(callText({ instrument: "SMH", benchmark: "SPY", direction: "over", horizon: 5 })).toBe("SMH to beat SPY over 5 trading days");
    expect(callText({ instrument: "SMH", benchmark: "SPY", direction: "under", horizon: 20 })).toBe("SMH to trail SPY over 20 trading days");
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

  it("an error with no code is no refusal: the way to the database broke, and the call may be stored", async () => {
    // As supabase-js gives them: a line that broke, and a gateway's page in place of an answer.
    for (const [status, error] of [[0, { code: "", message: "TypeError: fetch failed" }], [502, { message: "<html>502 Bad Gateway</html>" }]] as const) {
      inserting({ data: null, error, status });
      const state = await saveCall({ from } as unknown as InsertClient, row);
      expect(state).toEqual({ status: "refused", unknown: true, message: "The database gave no answer, so it isn’t known whether this call was recorded." });
      expect(JSON.stringify(state)).not.toMatch(/refused this call|not recorded/i);
    }
  });

  it("a real refusal keeps its words, whoever gave it: only a failure without an answer is not known", async () => {
    const owner = "The database refused this call: only the owner’s account can record calls.";
    for (const [status, error, message] of [
      [403, { code: "42501", message: "rls" }, owner],
      [400, { code: "23514", message: "check" }, "The database refused this call: one of its values is not allowed."],
      [401, { code: "PGRST301", message: "JWT expired" }, "Your sign-in has expired. Sign in again, then record the call."],
      [401, { message: "Invalid API key" }, "The database refused this call."],
      [500, { code: "57014", message: "canceling statement due to statement timeout" }, "The database refused this call."],
      [503, { code: "PGRST002", message: "Could not query the database for the schema cache. Retrying." }, "The database refused this call."],
    ] as const) {
      inserting({ data: null, error, status });
      expect(await saveCall({ from } as unknown as InsertClient, row)).toEqual({ status: "refused", message, detail: error.message });
    }
  });

  it("sends the same row, once, whatever comes back", async () => {
    const saved = { data: { id: 7 }, error: null }, refused = { data: null, error: { code: "23514", message: "check" } }, broke = { data: null, error: { code: "", message: "TypeError: fetch failed" } };
    for (const answer of [saved, refused, broke]) {
      vi.clearAllMocks();
      inserting(answer);
      await saveCall({ from } as unknown as InsertClient, row);
      expect(from.mock.calls).toEqual([["market_views"]]);
      expect(insert.mock.calls).toEqual([[{ instrument: "ACN", benchmark: null, direction: "up", horizon: 5, reason: "r", cause_type: null }]]);
    }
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
    expect(await recordCall({ status: "idle" }, form(GOOD))).toEqual({ status: "refused", message: "Sign in to record a call.", values: TYPED });
    getClaims.mockResolvedValueOnce({ data: { claims: { sub: "u", is_anonymous: true } }, error: null });
    expect(await recordCall({ status: "idle" }, form(GOOD))).toEqual({ status: "refused", message: "Sign in to record a call.", values: TYPED });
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

  it("works out what the card offers from the stored pack, not from the form", async () => {
    for (const [k, v] of Object.entries(LIVE)) vi.stubEnv(k, v);
    getClaims.mockResolvedValue({ data: { claims: { sub: "u", is_anonymous: false } }, error: null });
    const call = (f: Record<string, string>) => recordCall({ status: "idle" }, form({ ...GOOD, ...f }));
    // A ticker the card never offered.
    expect(await call({ instrument: "NVDA" })).toEqual({ status: "invalid", errors: { instrument: "This card takes a call on ACN only." }, values: { ...TYPED, instrument: "NVDA" } });
    // A pair takes only A against B.
    expect(await call({ card: "pair-spy-tlt", instrument: "SPY", direction: "up" })).toMatchObject({ status: "invalid", errors: { direction: expect.stringMatching(/only a call against TLT/) } });
    expect(await call({ card: "pair-spy-tlt", instrument: "SPY", direction: "over", benchmark: "QQQ" })).toMatchObject({ status: "invalid", errors: { benchmark: "This card’s benchmark is TLT." } });
    // A card or day that isn't there, or no origin at all.
    for (const f of [{ card: "size-nvda" }, { date: "2024-10-12" }, { date: "" }, { card: "" }] as Record<string, string>[]) {
      expect(await call(f)).toMatchObject({ status: "refused", message: expect.stringMatching(/not on that day/) });
    }
    // A brief that can't be read is a plain refusal, not a crash.
    getBrief.mockRejectedValueOnce(new Error("timeout"));
    expect(await call({})).toMatchObject({ status: "refused", message: expect.stringMatching(/could not be read/) });
    expect(from).not.toHaveBeenCalled();
    // What the card offers goes through.
    inserting({ data: { id: 4 }, error: null });
    expect(await call({ card: "pair-spy-tlt", instrument: "SPY", direction: "under", benchmark: "tlt" })).toMatchObject({ status: "saved", id: 4 });
  });

  it("refuses an invited reader, or an account whose access can't be checked, before reading or writing anything", async () => {
    for (const [k, v] of Object.entries(LIVE)) vi.stubEnv(k, v);
    getClaims.mockResolvedValue({ data: { claims: { sub: "u", is_anonymous: false } }, error: null });
    for (const data of ["reader", "none"]) {
      rpc.mockResolvedValueOnce({ data, error: null });
      expect(await recordCall({ status: "idle" }, form(GOOD))).toEqual({
        status: "refused", message: "Making calls is for the app’s owner. This account can read the days and cards, but not record calls.", values: TYPED,
      });
    }
    rpc.mockResolvedValueOnce({ data: null, error: { message: "function my_access() does not exist" } });
    expect(await recordCall({ status: "idle" }, form(GOOD))).toMatchObject({ status: "refused", message: expect.stringMatching(/couldn’t be checked/) });
    rpc.mockRejectedValueOnce(new Error("fetch failed"));
    expect(await recordCall({ status: "idle" }, form(GOOD))).toMatchObject({ status: "refused", message: expect.stringMatching(/couldn’t be checked/) });
    expect(getBrief).not.toHaveBeenCalled();
    expect(from).not.toHaveBeenCalled();
  });

  it("refuses the shared guest account like any invited reader, before reading or writing anything", async () => {
    for (const [k, v] of Object.entries({ ...LIVE, GUEST_EMAIL: "guest@example.com" })) vi.stubEnv(k, v);
    getClaims.mockResolvedValue({ data: { claims: { sub: "g", email: "guest@example.com", is_anonymous: false } }, error: null });
    rpc.mockResolvedValueOnce({ data: "reader", error: null });
    expect(await recordCall({ status: "idle" }, form(GOOD))).toEqual({
      status: "refused", message: "Making calls is for the app’s owner. This account can read the days and cards, but not record calls.", values: TYPED,
    });
    expect(getBrief).not.toHaveBeenCalled();
    expect(from).not.toHaveBeenCalled();
  });
});

describe("checking a call against its card", () => {
  const row = (r: Partial<CallRow>): CallRow => ({ instrument: "ACN", benchmark: null, direction: "up", horizon: 5, reason: "r", cause_type: null, ...r });
  it("accepts only what the card offers", () => {
    expect(checkTarget(row({}), callTargetOf("size", "ACN"))).toEqual({});
    expect(checkTarget(row({ instrument: "VIX" }), callTargetOf("fear_gauge", "market:vix"))).toEqual({});
    expect(checkTarget(row({ instrument: "QQQ" }), callTargetOf("fear_gauge", "market:vix")).instrument).toBe("This card takes a call on VIX or SPY only.");
    expect(checkTarget(row({}), callTargetOf("news_spike", "ACN")).instrument).toMatch(/no single fund/);
  });
  it("keeps a free call's benchmark the reader's own", () => {
    expect(checkTarget(row({ direction: "over", benchmark: "QQQ" }), callTargetOf("size", "ACN"))).toEqual({});
  });
  it("reads the day and card from the form, or nothing", () => {
    expect(callOrigin(form({ date: "2024-10-11", card: "size-acn" }))).toEqual({ date: "2024-10-11", cardId: "size-acn" });
    expect(callOrigin(form({ date: "11/10/2024", card: "size-acn" }))).toBeNull();
    expect(callOrigin(form({ date: "2024-10-11", card: "x".repeat(201) }))).toBeNull();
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

describe("what was typed comes back with a refusal", () => {
  it("keeps each of the form's own fields as posted, capped to what its input allows, and nothing else", async () => {
    const { typedValues, REASON_MAX } = await import("../../lib/calls");
    const f = new FormData();
    f.set("instrument", "ACN"); f.set("horizon", "20"); f.set("reason", "x".repeat(REASON_MAX + 50)); f.set("date", "2024-10-11"); f.set("card", "size-acn");
    const v = typedValues(f);
    expect(Object.keys(v).sort()).toEqual(["horizon", "instrument", "reason"]);
    expect(v.reason).toHaveLength(REASON_MAX);
    expect(v.horizon).toBe("20");
  });
});

/* components/YourCall.tsx says "the site has been updated" by a function whose name Next marks as one that may go.
   Written against next 16.4.6: red here means that sentence has lost its sign, not that a test needs changing. */
it("Next still tells an action the site no longer knows from every other failure", () => {
  expect(unstable_isUnrecognizedActionError).toBeTypeOf("function");
  expect(unstable_isUnrecognizedActionError(new UnrecognizedActionError("gone"))).toBe(true);
  for (const e of [new TypeError("Failed to fetch"), new Error("An unexpected response was received from the server."), null]) expect(unstable_isUnrecognizedActionError(e)).toBe(false);
});
