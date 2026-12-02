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
 */
import { requireReader } from "./auth";
import { readConfig } from "./config";
import { packHashesFor } from "./briefs";
import { BOARD_COLUMNS, LIBRARY_VERSION_COLUMNS, pickBoard, type BoardRow, type LibraryBoard, type LibraryVersion } from "./library";
import type { IndustryBoard } from "./industries";

export const BOARD_SELECT = BOARD_COLUMNS.join(",");
export const LIBRARY_VERSION_SELECT = LIBRARY_VERSION_COLUMNS.join(",");
/** How many recent rows are matched against the briefs: a redone day's older rows sit among them. */
const RECENT = 10;

export type Read<T> = { state: "ok"; value: T } | { state: "unavailable" };

type Fixture = { library_versions: LibraryVersion[]; library_board: unknown[]; industry_board: unknown[] };
async function fixture(): Promise<Fixture> {
  const [lib, ind] = await Promise.all([import("@/fixtures/library.json"), import("@/fixtures/industries.json")]);
  const l = lib.default as unknown as { library_versions: LibraryVersion[]; library_board: unknown[] };
  const i = ind.default as unknown as { industry_board: unknown[] };
  return { library_versions: l.library_versions, library_board: l.library_board, industry_board: i.industry_board };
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

async function latestBoard<B extends { pack_hash?: string }>(table: "library_board" | "industry_board"): Promise<BoardRow<B> | null> {
  const rows = await boardRows(table);
  const dates = rows.map((r) => (r && typeof r === "object" ? String((r as { date?: unknown }).date ?? "").slice(0, 10) : ""));
  const hashes = await packHashesFor(dates.filter(Boolean));
  return pickBoard<B>(rows, hashes);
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
 * Every current library version, and tonight's board. The versions show even
 * without a board (their frozen history doesn't depend on it); with neither,
 * the page is unavailable.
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
    })();
    let board: BoardRow<LibraryBoard> | null = null;
    try {
      board = await latestBoard<LibraryBoard>("library_board");
    } catch (e) {
      console.error(`[library_board] read failed, shown without tonight's board: ${e instanceof Error ? e.message : String(e)}`);
    }
    if (versions.length === 0) return null;
    return { versions, board };
  });
}

/** Tonight's industries board, or unavailable. */
export async function readIndustries(): Promise<Read<BoardRow<IndustryBoard>>> {
  await requireReader();
  return guarded("industry_board", () => latestBoard<IndustryBoard>("industry_board"));
}
