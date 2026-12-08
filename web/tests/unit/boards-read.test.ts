import { beforeEach, describe, expect, it, vi } from "vitest";
import lib from "@/fixtures/library.json";
import ind from "@/fixtures/industries.json";
import ind4 from "@/fixtures/industries-v4.json";

// The two board reads, with the database and the briefs' hashes replaced. A
// missing table, a failed read or no board for a current pack is
// "unavailable" on that page alone, with nothing thrown.
const mode = { value: "supabase" as "supabase" | "fixtures" };
vi.mock("@/lib/auth", () => ({ requireReader: vi.fn(async () => ({ kind: "owner" })) }));
vi.mock("@/lib/config", () => ({ readConfig: () => ({ mode: mode.value }) }));
const createClient = vi.fn();
vi.mock("@/lib/supabase/server", () => ({ createClient: () => createClient() }));
const hashes = vi.fn();
vi.mock("@/lib/briefs", () => ({ packHashesFor: (d: string[]) => hashes(d) }));

const { readLibrary, readIndustries, eventsRow, BOARD_SELECT, LIBRARY_VERSION_SELECT } = await import("@/lib/boards-read");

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
        or: (...a: unknown[]) => { calls.push(["or", ...a]); return q; },
        then: (ok: (v: unknown) => unknown, bad?: (e: unknown) => unknown) =>
          Promise.resolve(results[t] ?? { data: null, error: { message: `mock-supabase: no route for GET /rest/v1/${t}` } }).then(ok, bad),
      };
      return q;
    },
  };
  return { calls, client };
}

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
    expect(e.calls.some((c) => c[0] === "or")).toBe(false);
  });

  it("a board for a pack that isn't current: the versions show without it", async () => {
    hashes.mockResolvedValue(new Map([[libRow.date, "sha256:redone"]]));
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

  it("no versions and no board is unavailable; a board before any history is frozen still shows", async () => {
    createClient.mockResolvedValue(db({ library_versions: { data: [], error: null }, library_board: { data: [], error: null } }).client);
    await expect(readLibrary()).resolves.toEqual({ state: "unavailable" });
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

  it("a mismatched hash, a missing table, or a throw is unavailable", async () => {
    hashes.mockResolvedValue(new Map([[indRow.date, "sha256:redone"]]));
    createClient.mockResolvedValue(db({ industry_board: { data: ind.industry_board, error: null } }).client);
    await expect(readIndustries()).resolves.toEqual({ state: "unavailable" });
    createClient.mockResolvedValue(db({ industry_board: MISSING }).client);
    await expect(readIndustries()).resolves.toEqual({ state: "unavailable" });
    createClient.mockResolvedValue({ from: () => { throw new Error("boom"); } });
    await expect(readIndustries()).resolves.toEqual({ state: "unavailable" });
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
