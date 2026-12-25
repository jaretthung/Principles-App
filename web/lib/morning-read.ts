import "server-only";
/**
 * The only module that knows where morning briefings come from: web/fixtures/morning-briefs.json (copied byte for
 * byte from the analyst's mca.morning sample) in fixtures mode, or the morning_briefs table as the signed-in reader.
 * Every read passes the gate in lib/auth.ts first, reads only the render columns, and only rows whose status is ok:
 * a withheld edition is never read, let alone shown.
 *
 * Reads, live (one round trip each):
 *   newestEdition()      date, status, render of the newest ok row (its edition, or that it can't be shown)
 *   getEdition(date)     date, status, render of that date's ok row (editionRead: the same, as the page reads it)
 *   editionForTutor(d)   the same read for the tutor, with the render beside it
 *   olderDate / newerDate  one date each, the next ok row either side
 *   teaser()             date, status, render->>version, render->opener and render->>written_by of the newest ok row,
 *                        once per request
 *
 * Before the table exists (until its migration is applied), a read is answered with one of two codes, depending on
 * the PostgREST version, both HTTP 404 (https://supabase.com/docs/guides/api/rest/postgrest-error-codes):
 *   PGRST205  newer PostgREST: "the table specified in the URI is not found" ("Schema cache errors")
 *   42P01     older PostgREST: Postgres's own undefined_table, passed through ("Database level errors")
 * Those two codes alone, matched on `error.code` and never on the message, are NOT_SET_UP: the pages say the briefing
 * isn't set up yet, and the home teaser is left out. The same answer can also come from a stale schema cache just
 * after the migration, or from a client pointed at the wrong schema; it is logged once per server instance and clears
 * when the cache reloads. Every other read error (permissions, network, anything else) still throws.
 */
import { cache } from "react";
import { requireReader } from "./auth";
import { dataSource } from "./briefs";
import { MORNING_VERSION, openerText, readRow, type Edition, type RowRead } from "./morning";

const RENDER_SELECT = "date,status,render";
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

interface Row { date: string; status: string; render: unknown }

/** The two codes for a table that isn't there (see above). Matched on the code, never the message. */
const TABLE_NOT_FOUND: ReadonlySet<unknown> = new Set(["PGRST205", "42P01"]);
/** The morning_briefs table isn't there yet. */
export const NOT_SET_UP = { state: "not_set_up" } as const;
export type NotSetUp = typeof NOT_SET_UP;
export const isNotSetUp = (x: unknown): x is NotSetUp => x === NOT_SET_UP;

let saidNotSetUp = false;
/** Whether a read failed only because the table isn't there; the server says so once per instance. */
function tableMissing(error: { code?: unknown } | null): boolean {
  if (!error || !TABLE_NOT_FOUND.has(error.code)) return false;
  if (!saidNotSetUp) {
    saidNotSetUp = true;
    console.warn(`morning briefing not set up: morning_briefs not found (${String(error.code)})`);
  }
  return true;
}

async function fixtureRows(): Promise<Row[]> {
  const mod = await import("@/fixtures/morning-briefs.json");
  const editions = (mod.default as unknown as { editions: unknown[] }).editions;
  return editions.map((e) => {
    const r = e as { date?: unknown; status?: unknown };
    return { date: String(r.date), status: String(r.status), render: e };
  }).filter((r) => r.status === "ok").sort((a, b) => b.date.localeCompare(a.date));
}

async function db() {
  const { createClient } = await import("./supabase/server");
  return createClient();
}

/** A row as the page may use it; a doubtful one is logged on the server and never shown. */
function logged(row: Row | null | undefined): RowRead {
  const read = readRow(row);
  if (read.state === "doubted") console.warn(`morning briefing ${read.date} withheld: ${read.why}`);
  return read;
}

/**
 * The newest ok row: its edition, or that the reader won't show it (a doubted render: /morning says so, never "no
 * briefing yet"), or none at all.
 */
export async function newestEdition(): Promise<RowRead | NotSetUp> {
  const row = await okRow(null);
  return isNotSetUp(row) ? row : logged(row);
}

/** The newest ok row (date null) or that date's, as stored. */
async function okRow(date: string | null): Promise<Row | null | NotSetUp> {
  await requireReader();
  if (date !== null && !ISO_DATE.test(date)) return null;
  if (dataSource() === "supabase") {
    const q = (await db()).from("morning_briefs").select(RENDER_SELECT);
    if (date === null) {
      const { data, error } = await q.eq("status", "ok").order("date", { ascending: false }).limit(1);
      if (tableMissing(error)) return NOT_SET_UP;
      if (error) throw new Error(`Could not load the newest morning briefing: ${error.message}`);
      return (data as Row[] | null)?.[0] ?? null;
    }
    const { data, error } = await q.eq("date", date).eq("status", "ok").maybeSingle();
    if (tableMissing(error)) return NOT_SET_UP;
    if (error) throw new Error(`Could not load the morning briefing for ${date}: ${error.message}`);
    return (data as Row | null) ?? null;
  }
  const rows = await fixtureRows();
  return (date === null ? rows[0] : rows.find((r) => r.date === date)) ?? null;
}

/** One date's ok row, read as the page reads it: its edition, doubted (never shown), or none. */
export async function editionRead(date: string): Promise<RowRead | NotSetUp> {
  const row = await okRow(date);
  return isNotSetUp(row) ? row : logged(row);
}

/**
 * For the tutor's get_morning: the read as the page reads it, and the stored render beside it, from which the tool
 * takes only the agenda's stored expected figures (lib/tutor/day-tools.ts agendaExpected).
 */
export async function editionForTutor(date: string | null): Promise<{ read: RowRead | NotSetUp; render: unknown }> {
  const row = await okRow(date);
  if (isNotSetUp(row)) return { read: row, render: null };
  return { read: logged(row), render: row?.render ?? null };
}

/** One date's briefing, or null when there is none a reader may see. */
export async function getEdition(date: string): Promise<Edition | null | NotSetUp> {
  const read = await editionRead(date);
  if (isNotSetUp(read)) return read;
  return read.state === "ok" ? read.edition : null;
}

/** The date of the next briefing before (`older`) or after `date`, or null (also when the table isn't there). */
async function beside(date: string, side: "older" | "newer"): Promise<string | null> {
  await requireReader();
  if (dataSource() === "supabase") {
    const q = (await db()).from("morning_briefs").select("date").eq("status", "ok");
    const { data, error } = await (side === "older" ? q.lt("date", date) : q.gt("date", date))
      .order("date", { ascending: side !== "older" }).limit(1);
    if (tableMissing(error)) return null;
    if (error) throw new Error(`Could not load the briefing ${side === "older" ? "before" : "after"} ${date}: ${error.message}`);
    const d = (data as { date?: unknown }[] | null)?.[0]?.date;
    return typeof d === "string" ? d.slice(0, 10) : null;
  }
  const dates = (await fixtureRows()).map((r) => r.date);
  return (side === "older" ? dates.find((d) => d < date) : [...dates].reverse().find((d) => d > date)) ?? null;
}
export const olderDate = (date: string) => beside(date, "older");
export const newerDate = (date: string) => beside(date, "newer");

/**
 * `opener`: the opener's first paragraph as plain text, its citations left out (the teaser lists no sources).
 * `codeOnly`: an edition written by code, in a version this page knows: markets and the calendar, no story.
 */
export interface Teaser { date: string; opener: string | null; codeOnly: boolean }

/**
 * The home page's line about the newest briefing: its date, and its opener when it is in a version this page knows.
 * Null when there is none, or when it can't be read: the teaser is never worth an error on the front door.
 */
export const teaser = cache(async (): Promise<Teaser | null> => {
  try {
    await requireReader();
    let row: { date?: unknown; status?: unknown; version?: unknown; opener?: unknown; written_by?: unknown } | undefined;
    if (dataSource() === "supabase") {
      const { data, error } = await (await db()).from("morning_briefs")
        .select("date,status,version:render->>version,opener:render->opener,written_by:render->>written_by")
        .eq("status", "ok").order("date", { ascending: false }).limit(1);
      if (tableMissing(error)) return null;
      if (error) throw new Error(error.message);
      row = (data as typeof row[] | null)?.[0];
    } else {
      const r = (await fixtureRows())[0];
      const render = r?.render as { version?: unknown; opener?: unknown; written_by?: unknown } | undefined;
      row = r && { date: r.date, status: r.status, version: render?.version, opener: render?.opener, written_by: render?.written_by };
    }
    if (!row || row.status !== "ok" || typeof row.date !== "string") return null;
    const date = row.date.slice(0, 10);
    const opener = row.version === MORNING_VERSION ? openerText(row.opener) : null;
    // A known edition whose opener didn't render, or one in a version this page doesn't know: the teaser shows its
    // line without the opener, and the server says why.
    if (!opener && row.opener !== null && row.opener !== undefined) {
      console.warn(`morning teaser ${date}: opener not shown (${row.version === MORNING_VERSION ? "a segment did not render" : `version ${String(row.version)}`})`);
    }
    return { date, opener, codeOnly: row.version === MORNING_VERSION && row.written_by === "code" };
  } catch (e) {
    console.warn(`morning teaser not shown: ${(e as Error).message}`);
    return null;
  }
});
