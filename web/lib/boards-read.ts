import "server-only";
/**
 * The library and industries boards (migration 20261202001400), read as the
 * signed-in reader: each table's read policy covers it, so no other key is
 * ever used, and only the listed columns are selected.
 *
 * A board counts only while its pack_hash is that day's current
 * briefs.pack_hash, for one of the newest BRIEF_DAYS briefs: the newest row
 * that matches is shown, any other never. The briefs are read first, then at
 * most one board row, for those (date, pack_hash) pairs only, once per table
 * per request (React cache). A read that fails or a missing table is
 * "unavailable"; no brief at all is "no-days"; briefs but no matching row is
 * "no-match"; each is said on that page
 * alone, and the reason goes to the server log.
 *
 * MCA_DATA_SOURCE=fixtures reads fixtures/library.json and
 * fixtures/industries.json (synthetic, stored as the tables store them).
 * With MCA_LIBRARY_SAMPLE (fixtures only) the library board is the build
 * session's links board, library-links-synthetic.json ("links"), its twin
 * that could not look, library-links-error-synthetic.json ("links_error"), or
 * the same day where today's figure and the stored history fall on different
 * sides of the CPI claims' threshold, library-links-sides-synthetic.json ("links_sides"):
 * made-up cards and releases on a day with no brief, shown as the current
 * board, with library.json's versions.
 */
import { cache } from "react";
import { requireReader } from "./auth";
import { readConfig } from "./config";
import { recentPackHashes } from "./briefs";
import { releaseLinksView, type ReleaseLinksView } from "./release-links";
import {
  BOARD_COLUMNS, LIBRARY_VERSION_COLUMNS, libraryBoardProblem, pickBoard, versionOk, type BoardRow, type LibraryBoard, type LibraryVersion,
} from "./library";
import { industryBoardProblem, stripDrivers, type Driver, type IndustryBoard } from "./industries";

export const BOARD_SELECT = BOARD_COLUMNS.join(",");
export const LIBRARY_VERSION_SELECT = LIBRARY_VERSION_COLUMNS.join(",");
/**
 * How many of the newest briefs a board may match. A board older than two weeks of briefs is the no-match state,
 * never posed as the latest: the page says there is no up-to-date board for any of the last BRIEF_DAYS days.
 */
export const BRIEF_DAYS = 10;

/** Why the read worked and shows no board: no brief is stored at all, or none of the newest BRIEF_DAYS matches one. */
export type NoBoard = "no-days" | "no-match";
export type Read<T> = { state: "ok"; value: T } | { state: "unavailable" } | { state: NoBoard };
const isNoBoard = (v: unknown): v is NoBoard => v === "no-days" || v === "no-match";

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const PACK_HASH = /^sha256:[0-9a-f]{64}$/;

/**
 * The (date, pack_hash) pairs a board may match, newest first: only a date and a hash of the stored forms, so nothing
 * from a row can change the board filter's meaning. A brief with no hash, or any other value, drops that pair.
 */
export function boardPairs(briefs: readonly (readonly [unknown, unknown])[]): [string, string][] {
  return briefs.filter((p): p is [string, string] => typeof p[0] === "string" && DATE.test(p[0])
    && typeof p[1] === "string" && PACK_HASH.test(p[1])).map(([d, h]) => [d, h]);
}

/** The PostgREST filter for those pairs (the hash quoted: its colon is a reserved character). */
export const pairFilter = (pairs: readonly (readonly [string, string])[]): string =>
  pairs.map(([d, h]) => `and(date.eq.${d},pack_hash.eq."${h}")`).join(",");

type Fixture = { library_versions: LibraryVersion[]; library_board: unknown[]; industry_board: unknown[] };

/** The library sample (a links board, or the notes case), or null: fixtures mode only, so it never reaches a live read. */
const librarySample = () => {
  const s = process.env.MCA_LIBRARY_SAMPLE?.trim() ?? "";
  return s === "links" || s === "links_error" || s === "links_sides" || s === "notes" ? s : null;
};

/**
 * The fixtures' industry board: industries.json (industries/3), or with MCA_INDUSTRIES_SAMPLE=v4 the build session's
 * industries/4 board, industries-v4.json. Fixtures mode only, so it never reaches a live read.
 */
const industriesFixture = () =>
  process.env.MCA_INDUSTRIES_SAMPLE?.trim() === "v4" ? import("@/fixtures/industries-v4.json") : import("@/fixtures/industries.json");

/**
 * The fixtures' library: library.json (with MCA_LIBRARY_SAMPLE, the links sample's board; or for "notes" the build
 * session's library-notes-synthetic.json, its own versions and board: a stored note frozen before its reword beside the
 * board's current one, and a principle whose board entry carries none), or on the events day's
 * servers (MCA_PACK_SAMPLE, lib/briefs.ts) the build session's board for that day, events-day-library-synthetic.json,
 * with its own versions: its "links" row, or for events_day_links_error its "links_error" twin (release_links null,
 * as when the analyst could not look), or for events_day_links_sides its "links_sides" row (today's CPI and jobs sizes
 * on the other side of four fired principles' thresholds from the stored history).
 */
const EVENTS_ROWS: ReadonlyMap<string, string> = new Map([
  ["events_day", "links"], ["events_day_links_error", "links_error"], ["events_day_links_sides", "links_sides"],
]);
/** The library row for an MCA_PACK_SAMPLE value: only the listed samples, never a property every object has. */
export const eventsRow = (sample: string): string | undefined => EVENTS_ROWS.get(sample);

async function fixture(): Promise<Fixture> {
  const links = librarySample();
  if (links === "notes") {
    const [lib, ind] = await Promise.all([import("@/fixtures/library-notes-synthetic.json"), industriesFixture()]);
    const l = lib.default as unknown as { library_versions: LibraryVersion[]; library_board: unknown[] };
    return {
      library_versions: l.library_versions,
      library_board: l.library_board,
      industry_board: (ind.default as unknown as { industry_board: unknown[] }).industry_board,
    };
  }
  if (links) {
    const [lib, ind, board] = await Promise.all([
      import("@/fixtures/library.json"),
      industriesFixture(),
      links === "links" ? import("@/fixtures/library-links-synthetic.json")
        : links === "links_sides" ? import("@/fixtures/library-links-sides-synthetic.json")
        : import("@/fixtures/library-links-error-synthetic.json"),
    ]);
    const b = board.default.library_board as unknown as LibraryBoard;
    return {
      library_versions: lib.default.library_versions as unknown as LibraryVersion[],
      library_board: [{ date: b.asof, pack_hash: b.pack_hash, version: b.version, board: b }],
      industry_board: (ind.default as unknown as { industry_board: unknown[] }).industry_board,
    };
  }
  const sample = process.env.MCA_PACK_SAMPLE?.trim() ?? "";
  const row = eventsRow(sample);
  const [lib, ind] = await Promise.all([
    row ? import("@/fixtures/events-day-library-synthetic.json") : import("@/fixtures/library.json"),
    industriesFixture(),
  ]);
  const l = lib.default as unknown as { library_versions: LibraryVersion[]; library_board: { case?: string }[] };
  const i = ind.default as unknown as { industry_board: unknown[] };
  const board = row ? l.library_board.filter((r) => r.case === row) : l.library_board;
  return { library_versions: l.library_versions, library_board: board, industry_board: i.industry_board };
}

const live = () => readConfig().mode === "supabase";

/** The newest briefs' pairs, and whether any brief is stored, once per request: both tables match against the same read. */
const recentBriefs = cache(async () => {
  const briefs = await recentPackHashes(BRIEF_DAYS);
  return { any: briefs.length > 0, pairs: boardPairs(briefs) };
});

/** The newest board row for one of `pairs`, if any: at most one row is read. */
async function newestBoardRow(table: BoardTable, pairs: readonly [string, string][]): Promise<unknown[]> {
  if (!live()) {
    const rows = (await fixture())[table] as { date?: unknown; pack_hash?: unknown }[];
    const ok = rows.filter((r) => r && pairs.some(([d, h]) => String(r.date ?? "").slice(0, 10) === d && r.pack_hash === h));
    return ok.sort((a, b) => String(b.date).localeCompare(String(a.date))).slice(0, 1);
  }
  const { createClient } = await import("./supabase/server");
  const db = await createClient();
  const { data, error } = await db.from(table).select(BOARD_SELECT).or(pairFilter(pairs)).order("date", { ascending: false }).limit(1);
  if (error) throw new Error(`${error.code ?? ""} ${error.message}`.trim());
  return Array.isArray(data) ? data : [];
}

type BoardTable = "library_board" | "industry_board";

/**
 * The board to show, or why none is: "no-days" (no brief stored) or "no-match". A matching row whose board names another pack, or that isn't a
 * board row at all, is passed over for the next newest pair (at most BRIEF_DAYS reads). A matching board the page
 * can't read (a field it indexes into missing or the wrong shape) throws, so the caller treats it as unavailable and
 * logs why; it is never drawn half-way.
 */
async function latestBoard<B extends { pack_hash?: string }>(
  table: BoardTable, problem: (b: unknown) => string | null,
): Promise<BoardRow<B> | NoBoard> {
  const recent = await recentBriefs();
  let pairs = recent.pairs;
  // The links sample is tied to no brief: its own hash stands for its day (fixtures only, so no filter is built from
  // it; its made-up hash is not of the stored form).
  if (!live() && table === "library_board" && librarySample()) {
    const own = (await fixture()).library_board.map((r): [string, string] => [(r as BoardRow<B>).date, (r as BoardRow<B>).pack_hash]);
    pairs = [...own, ...pairs.filter(([d]) => !own.some(([o]) => o === d))];
  } else if (!recent.any) {
    return "no-days";
  }
  for (let i = 0; i < BRIEF_DAYS && pairs.length > 0; i++) {
    const rows = await newestBoardRow(table, pairs);
    if (rows.length === 0) return "no-match";
    const row = pickBoard<B>(rows, new Map(pairs));
    if (row) {
      const wrong = problem(row.board);
      if (wrong) throw new Error(`malformed board for ${row.date}: ${wrong}`);
      return row;
    }
    const r = rows[0] as { date?: unknown };
    const date = String(r?.date ?? "").slice(0, 10);
    console.warn(`[${table}] the board for ${date || "a row with no date"} does not match its brief's pack; trying an older day`);
    const left = pairs.filter(([d]) => d !== date);
    if (left.length === pairs.length) return "no-match";
    pairs = left;
  }
  return "no-match";
}

/** Each table's board once per request, whichever page, panel or link asks (React cache). */
const currentBoard = cache((table: BoardTable) =>
  table === "library_board" ? latestBoard<LibraryBoard>(table, libraryBoardProblem) : latestBoard<IndustryBoard>(table, industryBoardProblem));
const libraryBoard = () => currentBoard("library_board") as Promise<BoardRow<LibraryBoard> | NoBoard>;
const industryBoard = () => currentBoard("industry_board") as Promise<BoardRow<IndustryBoard> | NoBoard>;

const noBoardLog = (why: NoBoard) => why === "no-days" ? "no brief is stored yet" : `no board matches the last ${BRIEF_DAYS} days' briefs`;

async function guarded<T>(what: string, read: () => Promise<T | NoBoard>): Promise<Read<T>> {
  try {
    const value = await read();
    if (isNoBoard(value)) {
      console.warn(`[${what}] ${noBoardLog(value)}`);
      return { state: value };
    }
    return { state: "ok", value };
  } catch (e) {
    console.error(`[${what}] read failed, shown as unavailable: ${e instanceof Error ? e.message : String(e)}`);
    return { state: "unavailable" };
  }
}

/** `noBoard`: why the board read worked and shows none; null with a null board means the read failed. */
export interface Library { versions: LibraryVersion[]; board: BoardRow<LibraryBoard> | null; noBoard: NoBoard | null }

/**
 * Every current library version, and tonight's board. Either shows without
 * the other (frozen histories don't depend on the board, and before any is
 * frozen the board lists every claim as not scored yet); with neither, it is
 * the board's no-board state if that read worked, else unavailable.
 */
export async function readLibrary(olderFor?: string): Promise<Read<Library>> {
  await requireReader();
  return guarded("library", async () => {
    const versions = await (async (): Promise<LibraryVersion[]> => {
      if (!live()) {
        const all = (await fixture()).library_versions;
        return all.filter((v) => v.superseded_by == null || v.id === olderFor);
      }
      const { createClient } = await import("./supabase/server");
      const db = await createClient();
      // Current versions; a claim's older ones only for the claim on screen.
      let q = db.from("library_versions").select(LIBRARY_VERSION_SELECT);
      q = olderFor && /^[a-z0-9_]+$/.test(olderFor)
        ? q.or(`superseded_by.is.null,id.eq.${olderFor}`)
        : q.is("superseded_by", null);
      const { data, error } = await q.order("id").order("version");
      if (error) throw new Error(`${error.code ?? ""} ${error.message}`.trim());
      return (data ?? []) as unknown as LibraryVersion[];
    })().then((all) => {
      // A row the page can't read is left out, said only in the server log.
      const ok = (Array.isArray(all) ? all : []).filter(versionOk);
      if (ok.length < (Array.isArray(all) ? all.length : 0)) {
        console.error(`[library_versions] ${all.length - ok.length} malformed row(s) left out`);
      }
      return ok;
    });
    let board: BoardRow<LibraryBoard> | null = null;
    let noBoard: NoBoard | null = null;
    try {
      const read = await libraryBoard();
      if (isNoBoard(read)) noBoard = read;
      else board = read;
    } catch (e) {
      console.error(`[library_board] read failed, shown without tonight's board: ${e instanceof Error ? e.message : String(e)}`);
    }
    // Before any history is frozen the board alone is worth showing. With neither, it is the no-board state (logged
    // by guarded() as that), or a failed read when the board read failed.
    if (versions.length === 0 && !board) {
      if (noBoard) return noBoard;
      throw new Error("no current versions, and the board read failed");
    }
    if (noBoard) console.warn(`[library_board] ${noBoardLog(noBoard)}`);
    return { versions, board, noBoard };
  });
}

/** Tonight's industries board, or unavailable. */
export async function readIndustries(): Promise<Read<BoardRow<IndustryBoard>>> {
  await requireReader();
  return guarded("industry_board", industryBoard);
}

/**
 * The tickers on tonight's industries board, which a page may link to their rows (lib/entities.ts); none unread.
 * Read only where a panel shows fund names (components/DayView.tsx); the board itself is read once per request.
 */
export const industryTickers = cache(async (): Promise<ReadonlySet<string>> => {
  const r = await readIndustries();
  return new Set(r.state === "ok" ? r.value.board.funds.map((f) => f.ticker) : []);
});

/**
 * Which driver each Markets today row shows (lib/industries.ts stripDrivers), from tonight's industries board; none
 * when the board is unread, missing or has no By driver view. The same once-per-request read as the tickers above.
 */
export const industryDrivers = cache(async (): Promise<ReadonlyMap<string, Driver>> => {
  const r = await readIndustries();
  return r.state === "ok" ? stripDrivers(r.value.board) : new Map();
});

/**
 * Which principles the day's releases tested (lib/release-links.ts), from tonight's library board as readLibrary()
 * read it. The day view reads the library only for a day with a release on it, and once; it starts that read beside its
 * others and builds this view when it has the day list too. A read that fails says "not available tonight" on the latest
 * day (`latest`: the day has no newer brief, from the page's own neighbours), and nothing on others.
 */
export function releaseLinksFrom(date: string, lib: Read<Library>, latest: boolean): ReleaseLinksView {
  if (lib.state !== "ok") return releaseLinksView(date, null, [], true, latest);
  return releaseLinksView(date, lib.value.board, lib.value.versions, false, latest);
}
