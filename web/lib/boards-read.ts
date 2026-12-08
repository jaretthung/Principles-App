import "server-only";
/**
 * The library and industries boards (migration 20261202001400), read as the
 * signed-in reader: each table's read policy covers it, so no other key is
 * ever used, and only the listed columns are selected.
 *
 * A board counts only while its pack_hash is that day's current
 * briefs.pack_hash: the newest row that matches is shown, any other never.
 * A read that fails, a missing table, or no matching row is "unavailable",
 * said on that page alone; the reason goes to the server log.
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
import { packHashesFor } from "./briefs";
import { releaseLinksView, type ReleaseLinksView } from "./release-links";
import {
  BOARD_COLUMNS, LIBRARY_VERSION_COLUMNS, libraryBoardProblem, pickBoard, versionOk, type BoardRow, type LibraryBoard, type LibraryVersion,
} from "./library";
import { industryBoardProblem, type IndustryBoard } from "./industries";

export const BOARD_SELECT = BOARD_COLUMNS.join(",");
export const LIBRARY_VERSION_SELECT = LIBRARY_VERSION_COLUMNS.join(",");
/** How many recent rows are matched against the briefs: a redone day's older rows sit among them. */
const RECENT = 10;

export type Read<T> = { state: "ok"; value: T } | { state: "unavailable" };

type Fixture = { library_versions: LibraryVersion[]; library_board: unknown[]; industry_board: unknown[] };

/** The links sample's board, or null: fixtures mode only, so it never reaches a live read. */
const librarySample = () => {
  const s = process.env.MCA_LIBRARY_SAMPLE?.trim() ?? "";
  return s === "links" || s === "links_error" || s === "links_sides" ? s : null;
};

/**
 * The fixtures' industry board: industries.json (industries/3), or with MCA_INDUSTRIES_SAMPLE=v4 the build session's
 * industries/4 board, industries-v4.json. Fixtures mode only, so it never reaches a live read.
 */
const industriesFixture = () =>
  process.env.MCA_INDUSTRIES_SAMPLE?.trim() === "v4" ? import("@/fixtures/industries-v4.json") : import("@/fixtures/industries.json");

/**
 * The fixtures' library: library.json (with MCA_LIBRARY_SAMPLE, the links sample's board), or on the events day's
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

async function boardRows(table: "library_board" | "industry_board"): Promise<unknown[]> {
  if (!live()) return (await fixture())[table];
  const { createClient } = await import("./supabase/server");
  const db = await createClient();
  const { data, error } = await db.from(table).select(BOARD_SELECT).order("date", { ascending: false }).limit(RECENT);
  if (error) throw new Error(`${error.code ?? ""} ${error.message}`.trim());
  return Array.isArray(data) ? data : [];
}

/**
 * The board to show, or null. A matching board the page can't read (a field it
 * indexes into missing or the wrong shape) throws, so the caller treats it as
 * unavailable and logs why; it is never drawn half-way.
 */
async function latestBoard<B extends { pack_hash?: string }>(
  table: "library_board" | "industry_board", problem: (b: unknown) => string | null,
): Promise<BoardRow<B> | null> {
  const rows = await boardRows(table);
  const dates = rows.map((r) => (r && typeof r === "object" ? String((r as { date?: unknown }).date ?? "").slice(0, 10) : ""));
  const hashes = new Map(await packHashesFor(dates.filter(Boolean)));
  // The links sample is tied to no brief: its own hash stands for its day's (fixtures only).
  if (!live() && table === "library_board" && librarySample()) {
    for (const r of rows as BoardRow<B>[]) hashes.set(r.date, r.pack_hash);
  }
  const row = pickBoard<B>(rows, hashes);
  const wrong = row ? problem(row.board) : null;
  if (row && wrong) throw new Error(`malformed board for ${row.date}: ${wrong}`);
  return row;
}

async function guarded<T>(what: string, read: () => Promise<T | null>): Promise<Read<T>> {
  try {
    const value = await read();
    if (value === null) {
      console.warn(`[${what}] no board matches a current pack; shown as unavailable`);
      return { state: "unavailable" };
    }
    return { state: "ok", value };
  } catch (e) {
    console.error(`[${what}] read failed, shown as unavailable: ${e instanceof Error ? e.message : String(e)}`);
    return { state: "unavailable" };
  }
}

export interface Library { versions: LibraryVersion[]; board: BoardRow<LibraryBoard> | null }

/**
 * Every current library version, and tonight's board. Either shows without
 * the other (frozen histories don't depend on the board, and before any is
 * frozen the board lists every claim as not scored yet); with neither, the
 * page is unavailable.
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
    try {
      board = await latestBoard<LibraryBoard>("library_board", libraryBoardProblem);
    } catch (e) {
      console.error(`[library_board] read failed, shown without tonight's board: ${e instanceof Error ? e.message : String(e)}`);
    }
    // Before any history is frozen the board alone is worth showing; with neither, the page is unavailable.
    if (versions.length === 0 && !board) return null;
    return { versions, board };
  });
}

/** Tonight's industries board, or unavailable. */
export async function readIndustries(): Promise<Read<BoardRow<IndustryBoard>>> {
  await requireReader();
  return guarded("industry_board", () => latestBoard<IndustryBoard>("industry_board", industryBoardProblem));
}

/**
 * The tickers on tonight's industries board, which a page may link to their rows (lib/entities.ts); none unread.
 * Once per request at most (React cache), and only where a panel shows fund names (components/DayView.tsx).
 */
export const industryTickers = cache(async (): Promise<ReadonlySet<string>> => {
  const r = await readIndustries();
  return new Set(r.state === "ok" ? r.value.board.funds.map((f) => f.ticker) : []);
});

/**
 * Which principles the day's releases tested (lib/release-links.ts), from tonight's library board. Read only for a
 * day with a release on it, and once: the day view's one library read. A read that fails says "not available tonight" on
 * the latest day (`latest`: the day has no newer brief, from the page's own neighbours), and nothing on others.
 */
export async function readReleaseLinks(date: string, latest: boolean): Promise<ReleaseLinksView> {
  const lib = await readLibrary();
  if (lib.state !== "ok") return releaseLinksView(date, null, [], true, latest);
  return releaseLinksView(date, lib.value.board, lib.value.versions, false, latest);
}
