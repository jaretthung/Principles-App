import { beforeEach, describe, expect, it, vi } from "vitest";
import lib from "@/fixtures/library.json";
import ind from "@/fixtures/industries.json";
import ind4 from "@/fixtures/industries-v4.json";

// The two board reads, with the database and the briefs' hashes replaced. A
// missing table or a failed read is "unavailable", and no board for the newest
// briefs is "no-match", on that page alone, with nothing thrown.
const mode = { value: "supabase" as "supabase" | "fixtures" };
vi.mock("@/lib/auth", () => ({ requireReader: vi.fn(async () => ({ kind: "owner" })) }));
vi.mock("@/lib/config", () => ({ readConfig: () => ({ mode: mode.value }) }));
const createClient = vi.fn();
vi.mock("@/lib/supabase/server", () => ({ createClient: () => createClient() }));
// The newest briefs' (date, pack_hash), newest first; set as a Map in date order, newest first.
const hashes = vi.fn();
const recent = vi.fn(async (n: number) => [...((await hashes()) as Map<string, string | null>)].slice(0, n));
vi.mock("@/lib/briefs", () => ({ recentPackHashes: (n: number) => recent(n) }));

const { readLibrary, readIndustries, eventsRow, boardPairs, pairFilter, BRIEF_DAYS, BOARD_SELECT, LIBRARY_VERSION_SELECT } =
  await import("@/lib/boards-read");

const libRow = lib.library_board[0] as unknown as { date: string; pack_hash: string };
const indRow = ind.industry_board[0] as unknown as { date: string; pack_hash: string };

type Result = { data: unknown; error: unknown };
/** A stand-in for supabase-js: each table answers with its own result; calls are recorded. */
function db(results: Record<string, Result>) {
  const calls: [string, ...unknown[]][] = [];
  const client = {
    from: (t: string) => {
      calls.push(["from", t]);
      const q = {
        select: (...a: unknown[]) => { calls.push(["select", ...a]); return q; },
        order: (...a: unknown[]) => { calls.push(["order", ...a]); return q; },
        limit: (...a: unknown[]) => { calls.push(["limit", ...a]); return q; },
        is: (...a: unknown[]) => { calls.push(["is", ...a]); return q; },
        or: (...a: unknown[]) => { calls.push(["or", ...a]); or = String(a[0]); return q; },
        then: (ok: (v: unknown) => unknown, bad?: (e: unknown) => unknown) =>
          Promise.resolve(answer(t, or)).then(ok, bad),
      };
      let or: string | null = null;
      return q;
    },
  };
  /** A board table answers as PostgREST would: only the or() pairs, newest first, one row (the read's limit). */
  const answer = (t: string, or: string | null): Result => {
    const r = results[t] ?? { data: null, error: { message: `mock-supabase: no route for GET /rest/v1/${t}` } };
    if (!t.endsWith("_board") || r.error || !Array.isArray(r.data)) return r;
    const pairs = [...(or ?? "").matchAll(/and\(date\.eq\.([^,]+),pack_hash\.eq\."([^"]+)"\)/g)].map((m) => [m[1], m[2]]);
    const rows = (r.data as { date: string; pack_hash: string }[]).filter((x) => pairs.some(([d, h]) => x.date === d && x.pack_hash === h));
    return { data: rows.sort((a, b) => b.date.localeCompare(a.date)).slice(0, 1), error: null };
  };
  return { calls, client };
}

/** A pack hash of the stored form that no fixture row carries: the day was redone. */
const REDONE = `sha256:${"0".repeat(64)}`;
const MISSING = { data: null, error: { code: "PGRST205", message: "Could not find the table in the schema cache" } };

let errors: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  mode.value = "supabase";
  createClient.mockReset();
  hashes.mockReset();
  hashes.mockResolvedValue(new Map([[libRow.date, libRow.pack_hash]]));
  errors = vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
});

describe("library read, live", () => {
  it("reads current versions and the newest boards with only the listed columns", async () => {
    const d = db({ library_versions: { data: lib.library_versions, error: null }, library_board: { data: lib.library_board, error: null } });
    createClient.mockResolvedValue(d.client);
    const r = await readLibrary();
    expect(r.state).toBe("ok");
    if (r.state !== "ok") return;
    expect(r.value.versions).toHaveLength(lib.library_versions.length);
    expect(r.value.board?.date).toBe(libRow.date);
    expect(d.calls).toContainEqual(["select", LIBRARY_VERSION_SELECT]);
    expect(d.calls).toContainEqual(["is", "superseded_by", null]);
    expect(d.calls).toContainEqual(["select", BOARD_SELECT]);
    expect(BOARD_SELECT).toBe("date,pack_hash,version,board,computed_at");
    expect(LIBRARY_VERSION_SELECT).not.toMatch(/engine_version|created_at/);
    // The detail's expected side reads test_spec.expect, nothing else of the spec.
    expect(LIBRARY_VERSION_SELECT.split(",")).toContain("test_spec");
  });

  it("asks for a claim's older versions only for a safe id", async () => {
    const d = db({ library_versions: { data: lib.library_versions, error: null }, library_board: { data: [], error: null } });
    createClient.mockResolvedValue(d.client);
    await readLibrary("claims_up_2y_down");
    expect(d.calls).toContainEqual(["or", "superseded_by.is.null,id.eq.claims_up_2y_down"]);
    const e = db({ library_versions: { data: lib.library_versions, error: null }, library_board: { data: [], error: null } });
    createClient.mockResolvedValue(e.client);
    await readLibrary("x),id.neq.(y");
    expect(e.calls.some((c) => c[0] === "or" && String(c[1]).includes("superseded_by"))).toBe(false);
  });

  it("a board for a pack that isn't current: the versions show without it", async () => {
    hashes.mockResolvedValue(new Map([[libRow.date, REDONE]]));
    createClient.mockResolvedValue(db({ library_versions: { data: lib.library_versions, error: null }, library_board: { data: lib.library_board, error: null } }).client);
    const r = await readLibrary();
    expect(r.state === "ok" && r.value.board).toBeNull();
  });

  it("the board table missing: the versions still show", async () => {
    createClient.mockResolvedValue(db({ library_versions: { data: lib.library_versions, error: null }, library_board: MISSING }).client);
    const r = await readLibrary();
    expect(r.state).toBe("ok");
    expect(r.state === "ok" && r.value.board).toBeNull();
    expect(String(errors.mock.calls[0]![0])).toContain("[library_board] read failed");
  });

  it("a malformed board is left out, logged, and the versions still show; a malformed version is left out", async () => {
    const bad = [{ ...lib.library_board[0], board: { ...(lib.library_board[0] as { board: object }).board, entries: "x" } }];
    const versions = [...lib.library_versions, { id: "broken", version: 1 }];
    createClient.mockResolvedValue(db({ library_versions: { data: versions, error: null }, library_board: { data: bad, error: null } }).client);
    const r = await readLibrary();
    expect(r.state).toBe("ok");
    if (r.state !== "ok") return;
    expect(r.value.board).toBeNull();
    expect(r.value.versions).toHaveLength(lib.library_versions.length);
    const logged = errors.mock.calls.map((c: unknown[]) => String(c[0])).join("\n");
    expect(logged).toContain("malformed board for 2024-12-03: entries is not an array");
    expect(logged).toContain("[library_versions] 1 malformed row(s) left out");
  });

  it("both tables missing, or a client that throws, is unavailable", async () => {
    createClient.mockResolvedValue(db({}).client);
    await expect(readLibrary()).resolves.toEqual({ state: "unavailable" });
    createClient.mockResolvedValue(db({ library_versions: MISSING }).client);
    await expect(readLibrary()).resolves.toEqual({ state: "unavailable" });
    createClient.mockRejectedValue(new Error("fetch failed"));
    await expect(readLibrary()).resolves.toEqual({ state: "unavailable" });
  });

  it("no versions and no matching board is the no-match state; a board before any history is frozen still shows", async () => {
    createClient.mockResolvedValue(db({ library_versions: { data: [], error: null }, library_board: { data: [], error: null } }).client);
    await expect(readLibrary()).resolves.toEqual({ state: "no-match" });
    createClient.mockResolvedValue(db({ library_versions: { data: [], error: null }, library_board: { data: lib.library_board, error: null } }).client);
    const r = await readLibrary();
    expect(r.state === "ok" && r.value.board?.date).toBe(libRow.date);
  });
});

describe("industries read, live", () => {
  it("shows the newest board for a current pack", async () => {
    hashes.mockResolvedValue(new Map([[indRow.date, indRow.pack_hash]]));
    createClient.mockResolvedValue(db({ industry_board: { data: ind.industry_board, error: null } }).client);
    const r = await readIndustries();
    expect(r.state === "ok" && r.value.board.funds.length).toBe(34);
  });

  it("a malformed board is unavailable, the cause only in the server log", async () => {
    hashes.mockResolvedValue(new Map([[indRow.date, indRow.pack_hash]]));
    const board = (ind.industry_board[0] as { board: Record<string, unknown> }).board;
    for (const broken of [{ label: "" }, { funds: null }, { ratios: "x" }, { funds: [{ ticker: "XLK" }] }]) {
      const row = { ...ind.industry_board[0], board: { ...board, ...broken } };
      createClient.mockResolvedValue(db({ industry_board: { data: [row], error: null } }).client);
      await expect(readIndustries()).resolves.toEqual({ state: "unavailable" });
    }
    expect(String(errors.mock.calls[0]![0])).toContain("malformed board for 2024-12-03: label missing");
  });

  it("a mismatched hash is no-match; a missing table, or a throw, is unavailable", async () => {
    hashes.mockResolvedValue(new Map([[indRow.date, REDONE]]));
    createClient.mockResolvedValue(db({ industry_board: { data: ind.industry_board, error: null } }).client);
    await expect(readIndustries()).resolves.toEqual({ state: "no-match" });
    createClient.mockResolvedValue(db({ industry_board: MISSING }).client);
    await expect(readIndustries()).resolves.toEqual({ state: "unavailable" });
    createClient.mockResolvedValue({ from: () => { throw new Error("boom"); } });
    await expect(readIndustries()).resolves.toEqual({ state: "unavailable" });
  });
});

describe("board reads match the newest briefs, then read one board row", () => {
  const hex = (n: number) => `sha256:${n.toString(16).padStart(64, "0")}`;
  /** The i-th newest trading day (calendar days will do here). */
  const day = (i: number) => new Date(Date.UTC(2024, 11, 3) - i * 86_400_000).toISOString().slice(0, 10);
  const libBoard = (lib.library_board[0] as unknown as { board: Record<string, unknown> }).board;
  /** A library row for `date`, stored against `hash`, its board naming `named` (the same unless given). */
  const row = (date: string, hash: string, named = hash) => ({ ...lib.library_board[0], date, pack_hash: hash, board: { ...libBoard, pack_hash: named } });
  /** n briefs, newest first, day i carrying hex(i + 1). */
  const briefs = (n: number) => new Map(Array.from({ length: n }, (_, i) => [day(i), hex(i + 1)] as [string, string]));
  const boardReads = (calls: [string, ...unknown[]][], t = "library_board") => calls.filter((c) => c[0] === "from" && c[1] === t).length;
  const library = (rows: unknown[]) => db({ library_versions: { data: lib.library_versions, error: null }, library_board: { data: rows, error: null } });

  it(`reads the newest ${BRIEF_DAYS} briefs, then one board row, filtered to exactly those pairs`, async () => {
    expect(BRIEF_DAYS).toBe(10);
    hashes.mockResolvedValue(briefs(15));
    const d = library([row(day(0), hex(1))]);
    createClient.mockResolvedValue(d.client);
    const r = await readLibrary();
    expect(r.state === "ok" && r.value.board?.date).toBe(day(0));
    expect(recent).toHaveBeenCalledWith(BRIEF_DAYS);
    expect(boardReads(d.calls)).toBe(1);
    const ten = [...briefs(10)];
    expect(d.calls).toContainEqual(["or", pairFilter(ten)]);
    expect(d.calls).toContainEqual(["limit", 1]);
    expect(d.calls).toContainEqual(["order", "date", { ascending: false }]);
    expect(String(d.calls.find((c) => c[0] === "or" && String(c[1]).includes("pack_hash"))![1])).not.toContain(day(10));
  });

  it("a redone newest day: its old board is never asked for, and the newest matching day shows", async () => {
    hashes.mockResolvedValue(new Map([[day(0), hex(100)], [day(1), hex(2)]]));
    const d = library([row(day(0), hex(1)), row(day(1), hex(2))]);
    createClient.mockResolvedValue(d.client);
    const r = await readLibrary();
    expect(r.state === "ok" && r.value.board?.date).toBe(day(1));
    expect(boardReads(d.calls)).toBe(1);
    expect(d.calls.some((c) => c[0] === "or" && String(c[1]).includes(hex(1)))).toBe(false);
  });

  it("more than ten stale rows newer than the match: the match still shows", async () => {
    hashes.mockResolvedValue(briefs(10));
    const stale = Array.from({ length: 12 }, (_, i) => row(day(i % 7), hex(1000 + i)));
    const d = library([...stale, row(day(7), hex(8))]);
    createClient.mockResolvedValue(d.client);
    const r = await readLibrary();
    expect(r.state === "ok" && r.value.board?.date).toBe(day(7));
    expect(boardReads(d.calls)).toBe(1);
  });

  it(`a board only for a brief older than the newest ${BRIEF_DAYS}: no-match, never shown as the latest`, async () => {
    hashes.mockResolvedValue(briefs(15));
    createClient.mockResolvedValue(library([row(day(10), hex(11))]).client);
    const l = await readLibrary();
    expect(l.state === "ok" && l.value.board).toBeNull();
    expect(l.state === "ok" && l.value.noBoard).toBe("no-match");
    const ind0 = ind.industry_board[0] as unknown as { board: Record<string, unknown> };
    const old = { ...ind0, date: day(10), pack_hash: hex(11), board: { ...ind0.board, pack_hash: hex(11) } };
    createClient.mockResolvedValue(db({ industry_board: { data: [old], error: null } }).client);
    await expect(readIndustries()).resolves.toEqual({ state: "no-match" });
  });

  it("a failed board read is unavailable, not no-match: the library shows without it and says so differently", async () => {
    hashes.mockResolvedValue(briefs(10));
    createClient.mockResolvedValue(db({ library_versions: { data: lib.library_versions, error: null }, library_board: MISSING }).client);
    const l = await readLibrary();
    expect(l.state === "ok" && l.value.noBoard).toBeNull();
    hashes.mockRejectedValue(new Error("briefs read failed"));
    createClient.mockResolvedValue(db({ industry_board: { data: ind.industry_board, error: null } }).client);
    await expect(readIndustries()).resolves.toEqual({ state: "unavailable" });
  });

  it("a matching row whose board names another pack is passed over: a second read leaves that day out", async () => {
    hashes.mockResolvedValue(briefs(10));
    const d = library([row(day(0), hex(1), hex(999)), row(day(1), hex(2))]);
    createClient.mockResolvedValue(d.client);
    const r = await readLibrary();
    expect(r.state === "ok" && r.value.board?.date).toBe(day(1));
    const ors = d.calls.filter((c) => c[0] === "or" && String(c[1]).includes("pack_hash")).map((c) => String(c[1]));
    expect(ors).toEqual([pairFilter([...briefs(10)]), pairFilter([...briefs(10)].slice(1))]);
  });

  it(`passing over is capped at ${BRIEF_DAYS} reads, then no-match`, async () => {
    hashes.mockResolvedValue(briefs(15));
    const d = library(Array.from({ length: 15 }, (_, i) => row(day(i), hex(i + 1), hex(999))));
    createClient.mockResolvedValue(d.client);
    const r = await readLibrary();
    expect(r.state === "ok" && r.value.noBoard).toBe("no-match");
    expect(boardReads(d.calls)).toBe(BRIEF_DAYS);
  });

  it("the filter is built only from a date and a hash of the stored forms; anything else drops that pair", () => {
    const good = hex(1);
    expect(boardPairs([
      ["2024-12-03", good],
      ["2024-12-02),id.neq.(x", good],
      ["2024-12-01", "sha256:ABC"],
      ["2024-11-30", `${good},date.gt.2000-01-01`],
      ["2024-11-29", `sha256:${"g".repeat(64)}`],
      ["2024-11-28", null],
      [20241127, good],
      ["2024-11-26", good.slice(7)],
      ["2024-11-25T00:00:00", good],
    ])).toEqual([["2024-12-03", good]]);
    expect(pairFilter([["2024-12-03", good], ["2024-12-02", hex(2)]]))
      .toBe(`and(date.eq.2024-12-03,pack_hash.eq."${good}"),and(date.eq.2024-12-02,pack_hash.eq."${hex(2)}")`);
    expect(pairFilter([])).toBe("");
  });

  it("no brief stored at all: no-days, and no board is read", async () => {
    hashes.mockResolvedValue(new Map());
    const d = library([row(day(0), hex(1))]);
    createClient.mockResolvedValue(d.client);
    const l = await readLibrary();
    expect(l.state === "ok" && l.value.noBoard).toBe("no-days");
    expect(boardReads(d.calls)).toBe(0);
    createClient.mockResolvedValue(db({ industry_board: { data: ind.industry_board, error: null } }).client);
    await expect(readIndustries()).resolves.toEqual({ state: "no-days" });
  });

  it("no versions and no matching board: the no-board state, logged as that, not as a failed read", async () => {
    const warns = vi.spyOn(console, "warn").mockImplementation(() => {});
    warns.mockClear();
    errors.mockClear();
    hashes.mockResolvedValue(briefs(10));
    createClient.mockResolvedValue(db({ library_versions: { data: [], error: null }, library_board: { data: [], error: null } }).client);
    await expect(readLibrary()).resolves.toEqual({ state: "no-match" });
    expect(warns.mock.calls.map((c) => String(c[0]))).toContain("[library] no board matches the last 10 days' briefs");
    expect(errors.mock.calls.map((c: unknown[]) => String(c[0])).join("\n")).not.toContain("read failed");
    // With the board read failing as well, it is a failed read.
    createClient.mockResolvedValue(db({ library_versions: { data: [], error: null }, library_board: MISSING }).client);
    await expect(readLibrary()).resolves.toEqual({ state: "unavailable" });
    expect(errors.mock.calls.map((c: unknown[]) => String(c[0])).join("\n")).toContain("[library] read failed");
  });

  it("briefs stored, none with a hash: no-match (the days exist), and no board is read", async () => {
    hashes.mockResolvedValue(new Map([[day(0), null]]));
    const d = library([row(day(0), hex(1))]);
    createClient.mockResolvedValue(d.client);
    const r = await readLibrary();
    expect(r.state === "ok" && r.value.noBoard).toBe("no-match");
    expect(boardReads(d.calls)).toBe(0);
  });
});

describe("board reads, fixtures", () => {
  it("read the synthetic rows through the same match, never the database", async () => {
    mode.value = "fixtures";
    hashes.mockResolvedValue(new Map([[libRow.date, libRow.pack_hash], [indRow.date, indRow.pack_hash]]));
    const l = await readLibrary();
    expect(l.state === "ok" && l.value.board?.date).toBe(libRow.date);
    const i = await readIndustries();
    expect(i.state).toBe("ok");
    expect(createClient).not.toHaveBeenCalled();
  });

  it("MCA_INDUSTRIES_SAMPLE=v4 serves the industries/4 board in fixtures mode; unset, the /3 board", async () => {
    mode.value = "fixtures";
    const row4 = ind4.industry_board[0] as unknown as { date: string; pack_hash: string };
    hashes.mockResolvedValue(new Map([[indRow.date, indRow.pack_hash], [row4.date, row4.pack_hash]]));
    vi.stubEnv("MCA_INDUSTRIES_SAMPLE", "v4");
    try {
      const i = await readIndustries();
      expect(i.state === "ok" && i.value.board.version).toBe("industries/4");
    } finally {
      vi.unstubAllEnvs();
    }
    const i = await readIndustries();
    expect(i.state === "ok" && i.value.board.version).toBe("industries/3");
    expect(createClient).not.toHaveBeenCalled();
  });

  it("MCA_LIBRARY_SAMPLE: the links board, tied to no brief and with a made-up hash, stands for its own day", async () => {
    mode.value = "fixtures";
    hashes.mockResolvedValue(new Map([[libRow.date, libRow.pack_hash]]));
    vi.stubEnv("MCA_LIBRARY_SAMPLE", "links");
    try {
      const l = await readLibrary();
      expect(l.state === "ok" && l.value.board?.date).toBe("2025-06-30");
    } finally {
      vi.unstubAllEnvs();
    }
    expect(createClient).not.toHaveBeenCalled();
  });

  it("MCA_PACK_SAMPLE picks a library row only for the listed samples, never for a name every object has", async () => {
    expect(eventsRow("events_day")).toBe("links");
    expect(eventsRow("events_day_links_error")).toBe("links_error");
    expect(eventsRow("events_day_links_sides")).toBe("links_sides");
    for (const s of ["constructor", "toString", "__proto__", "hasOwnProperty", "valueOf", ""]) expect(eventsRow(s), s).toBeUndefined();
    // So the switch set to one of them is the plain fixtures' library, as unset is.
    mode.value = "fixtures";
    hashes.mockResolvedValue(new Map([[libRow.date, libRow.pack_hash], [indRow.date, indRow.pack_hash]]));
    vi.stubEnv("MCA_PACK_SAMPLE", "constructor");
    try {
      const l = await readLibrary();
      expect(l.state === "ok" && l.value.board?.date).toBe(libRow.date);
    } finally {
      vi.unstubAllEnvs();
    }
  });
});
