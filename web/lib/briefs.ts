import "server-only";
/**
 * The only module that knows where briefs come from.
 *
 * MCA_DATA_SOURCE=fixtures reads web/fixtures/briefs.json, made from the
 * analyst's synthetic market, so the app runs with no database and no secrets.
 * MCA_DATA_SOURCE=supabase reads the `briefs` table as the signed-in reader.
 * lib/config.ts decides which, and fails closed; every read here passes the
 * gate in lib/auth.ts first. Swapping one source for the other changes nothing
 * outside this file.
 */
import type { Brief, BriefSummary, Verdict } from "./types";
import { writtenByCode, type Rendered, type WrittenRow } from "./written";
import { spyOf } from "./day-list";
import { readConfig } from "./config";
import { requireReader } from "./auth";
import {
  CARD_REFS_SELECT, FEAR_GAUGE, FEAR_GAUGE_CARDS_SELECT, PAIR_CARDS_SELECT, STOCK_CARDS_SELECT, cardRefsFromRow, cardRefsOfPack, pairCardsFromRows,
  stockCardsFromRows, type CardRef, type PairCard, type StockCard,
} from "./card-refs";
import { RELEASE_DAYS_SELECT, releaseDaysFromRows, releaseRowOfPack, type ReleaseDay } from "./release-days";
import { EVENT_IDS_SELECT, eventIdsFromRow, eventIdsOfPack } from "./events";

export type DataSource = "fixtures" | "supabase";

export function dataSource(): DataSource {
  return readConfig().mode;
}

export function isSynthetic(): boolean {
  return dataSource() === "fixtures";
}

/** Whether code wrote this brief, and if so in the model's place, by the rule the day's own page uses (lib/written.ts). */
function byCode({ written_by, fallback_reason }: Partial<Pick<Rendered, "written_by" | "fallback_reason">>): BriefSummary["byCode"] {
  if (written_by !== "code") return null;
  return writtenByCode({ written_by, fallback_reason }) !== null ? "in_place" : "by_design";
}

function summarise(b: Brief): BriefSummary {
  const c = b.data_pack.chance;
  return {
    date: b.date, status: b.status, verdict: c.verdict, flags: c.flags,
    expected: c.expected, tests: c.tests,
    spy: spyOf(b.data_pack.glance), byCode: byCode(b.written?.rendered ?? {}),
  };
}

/**
 * MCA_PACK_SAMPLE=linked_day adds the one stored day whose cards and events meet both ways (web/fixtures/
 * pack-2026-11-24.real.json: a card's candidate is one of the day's events, and an event's chain names a fund with its
 * own card) as a stats-only day. Fixtures mode only, for tests/e2e/day-links.spec.ts.
 */
async function linkedDay(): Promise<{ date: string; pack_hash?: null; data_pack: Brief["data_pack"] }[]> {
  if (process.env.MCA_PACK_SAMPLE?.trim() !== "linked_day") return [];
  const pack = (await import("@/fixtures/pack-2026-11-24.real.json")).default as unknown as Brief["data_pack"];
  return [{ date: pack.date, data_pack: pack }];
}

async function fixtureBriefs(): Promise<Brief[]> {
  const mod = await import("@/fixtures/briefs.json");
  const rows = (mod.default as unknown as { briefs: Brief[] }).briefs;
  // A sample row on a day the fixture list lacks (MCA_WRITTEN_SAMPLE=causes: the code-written day with no cards)
  // joins the list as a stats-only day; fixtureBrief swaps in its pack and brief.
  const extra = [...(await sampleRows()), ...(await linkedDay())].filter((r) => !rows.some((b) => b.date === r.date))
    .map((r): Brief => ({ date: r.date, status: "stats_only", pack_hash: r.pack_hash ?? null, data_pack: r.data_pack }));
  return [...rows, ...extra].sort((a, b) => b.date.localeCompare(a.date));
}

/**
 * The sample written briefs (analyst/fixtures/rendered-briefs.json, copied
 * byte for byte). MCA_WRITTEN_SAMPLE, read in fixtures mode only, swaps in one
 * of the two briefs that must be withheld (rendered-briefs-invalid.json), by
 * its withheld_because: render_problems or validator_errors. The end-to-end
 * tests use it; any other value is ignored.
 */
const INVALID_SAMPLES = ["render_problems", "validator_errors"];
async function fixtureWritten(date: string): Promise<WrittenRow | null> {
  const which = process.env.MCA_WRITTEN_SAMPLE?.trim() ?? "";
  if (INVALID_SAMPLES.includes(which)) {
    const mod = await import("@/fixtures/rendered-briefs-invalid.json");
    const rows = (mod.default as unknown as { briefs: (WrittenRow & { withheld_because?: string })[] }).briefs;
    return rows.find((b) => b.date === date && b.withheld_because === which) ?? null;
  }
  const mod = await import("@/fixtures/rendered-briefs.json");
  return (mod.default as unknown as { briefs: WrittenRow[] }).briefs.find((b) => b.date === date) ?? null;
}

/**
 * Sample days whose rows carry their own pack, so MCA_WRITTEN_SAMPLE swaps in that pack, its stored hash and its
 * brief for each row's date. Fixtures mode only, for the end-to-end tests.
 *  - v5_ordinary, v5_guard: brief-draft/5 (web/fixtures/rendered-briefs-v5.json, the analyst's), a day with event
 *    explainers and the brief written over them; one row, by its case.
 *  - causes: briefs whose text names causes (web/fixtures/rendered-briefs-causes.json, the build session's), for
 *    practice mode; every row, each on its own date.
 */
type SampleRow = WrittenRow & { case?: string; data_pack: Brief["data_pack"] };
async function sampleRows(): Promise<SampleRow[]> {
  const which = process.env.MCA_WRITTEN_SAMPLE?.trim() ?? "";
  if (which === "v5_ordinary" || which === "v5_guard") {
    const mod = await import("@/fixtures/rendered-briefs-v5.json");
    const rows = (mod.default as unknown as { briefs: SampleRow[] }).briefs;
    return rows.filter((b) => b.case === (which === "v5_ordinary" ? "ordinary" : "guard"));
  }
  if (which === "causes") {
    const mod = await import("@/fixtures/rendered-briefs-causes.json");
    return (mod.default as unknown as { briefs: SampleRow[] }).briefs;
  }
  return [];
}
async function fixtureSample(date: string): Promise<SampleRow | null> {
  return (await sampleRows()).find((b) => b.date === date) ?? null;
}

/**
 * A day's pack in another state (web/fixtures, made by the build session):
 * MCA_PACK_SAMPLE=glance_stale_missing swaps in the latest fixture day rerun
 * with stale and missing Markets today rows; MCA_PACK_SAMPLE=no_display swaps
 * in the same day with no `display`, as every day stored before 2026-12-02 is.
 * Each carries its own pack_hash, so the day's written brief, rendered from
 * the other pack, is withheld (lib/written.ts). Fixtures mode only, for the
 * end-to-end tests; any other value is ignored. MCA_PACK_SAMPLE=events_day swaps in the build session's day of
 * releases (events-day-synthetic.json: surprises against the proxy, a consensus that reads the other way) with its
 * own written brief; events_day_links_error is the same day, its library board the one that could not look, and
 * events_day_links_sides the same day, its board's CPI and jobs sizes on the other side of four thresholds
 * (lib/boards-read.ts). vix_spans is the latest fixture day with no VIX close stored for the session before it, so
 * its VIX change covers two sessions.
 */
async function fixturePackSample(date: string): Promise<Brief | null> {
  const which = process.env.MCA_PACK_SAMPLE?.trim() ?? "";
  const mod = which === "glance_stale_missing" ? await import("@/fixtures/briefs-glance-stale-missing.json")
    : which === "no_display" ? await import("@/fixtures/briefs-no-display.json")
    : which === "vix_spans" ? await import("@/fixtures/briefs-vix-spans-synthetic.json")
    : which === "events_day" || which === "events_day_links_error" || which === "events_day_links_sides"
      ? await import("@/fixtures/events-day-synthetic.json")
    : null;
  if (!mod) return null;
  const row = (mod.default as unknown as { briefs: (Brief & Record<string, unknown>)[] }).briefs.find((b) => b.date === date);
  if (!row) return null;
  // A sample stored with its written brief (events_day) carries it as a brief-draft row does.
  return "rendered" in row ? { ...row, written: liveWritten(row) } : row;
}

/*
 * Live written briefs (migration 0400: `rendered`, `validator`, `pack_hash` on
 * `briefs`). The row is passed through as stored; lib/written.ts decides
 * whether it may be shown, and shows it only when rendered.pack_hash equals
 * the pack's stored hash.
 */
const LIVE_BRIEF_SELECT = "date,status,pack_hash,data_pack,rendered,validator";
export function liveWritten(row: Record<string, unknown>): WrittenRow | null {
  const rendered = row.rendered;
  if (!rendered || typeof rendered !== "object" || Array.isArray(rendered)) return null;
  const validator = row.validator && typeof row.validator === "object" && !Array.isArray(row.validator)
    ? (row.validator as WrittenRow["validator"]) : null;
  return {
    date: String(row.date),
    pack_hash: typeof row.pack_hash === "string" ? row.pack_hash : null,
    rendered: rendered as WrittenRow["rendered"],
    validator,
  };
}

// PostgREST JSON-path select: the list never pulls whole data packs, only the
// counts and the glance (for SPY's row).
const SUMMARY_SELECT = [
  "date", "status",
  "verdict:data_pack->chance->>verdict",
  "flags:data_pack->chance->flags",
  "expected:data_pack->chance->expected",
  "tests:data_pack->chance->tests",
  "glance:data_pack->glance",
  // Who wrote the brief: two short fields of the written brief, never its text.
  "written_by:rendered->>written_by",
  "fallback_reason:rendered->>fallback_reason",
].join(",");

/** The list's row as PostgREST returns it. */
type SummaryRow = Omit<BriefSummary, "spy" | "byCode"> & { glance?: unknown } & Partial<Pick<Rendered, "written_by" | "fallback_reason">>;

/** The days the list reads at most: it is paged by month before this is raised. */
export const LIST_LIMIT = 250;

async function liveSummaries(verdict?: Verdict): Promise<BriefSummary[]> {
  const { createClient } = await import("./supabase/server");
  const db = await createClient();
  let q = db.from("briefs").select(SUMMARY_SELECT).order("date", { ascending: false }).limit(LIST_LIMIT);
  if (verdict) q = q.eq("data_pack->chance->>verdict", verdict);
  const { data, error } = await q;
  if (error) throw new Error(`Could not load the day list: ${error.message}`);
  return (data as unknown as SummaryRow[]).map((r) => ({
    date: r.date, status: r.status, verdict: r.verdict,
    flags: Number(r.flags), expected: Number(r.expected), tests: Number(r.tests),
    spy: spyOf(r.glance), byCode: byCode(r),
  }));
}

/** Trading days, newest first, optionally filtered by verdict. */
export async function listBriefs(verdict?: Verdict): Promise<BriefSummary[]> {
  await requireReader();
  if (dataSource() === "supabase") return liveSummaries(verdict);
  const all = (await Promise.all((await fixtureBriefs()).map((b) => fixtureBrief(b)))).map(summarise);
  return verdict ? all.filter((b) => b.verdict === verdict) : all;
}

/**
 * The day list's dates and nothing else of it, newest first: what a page needs to link to days without showing them.
 * Live, the database opens no stored day for it.
 */
export async function listBriefDates(): Promise<string[]> {
  await requireReader();
  if (dataSource() === "supabase") {
    const { createClient } = await import("./supabase/server");
    const db = await createClient();
    return datesOf(await db.from("briefs").select("date").order("date", { ascending: false }).limit(LIST_LIMIT));
  }
  return (await fixtureBriefs()).map((b) => b.date);
}

/**
 * The newest trading day with a brief, or null when there is none: where `/`
 * and the "Latest day" link go. Live, it reads one date and nothing else.
 */
export async function newestBriefDate(): Promise<string | null> {
  await requireReader();
  if (dataSource() === "supabase") {
    const { createClient } = await import("./supabase/server");
    const db = await createClient();
    const { data, error } = await db.from("briefs").select("date").order("date", { ascending: false }).limit(1);
    if (error) throw new Error(`Could not load the newest day: ${error.message}`);
    const d = (data as { date?: unknown }[] | null)?.[0]?.date;
    return typeof d === "string" ? d : null;
  }
  return (await fixtureBriefs())[0]?.date ?? null;
}

/**
 * Whether `date` has a brief, and its event explainers' ids (the first EVENT_ID_SLOTS): live, one read of one row,
 * the date and those ids only (EVENT_IDS_SELECT), never the pack.
 */
export async function briefEventIds(date: string): Promise<{ exists: boolean; ids: string[] }> {
  await requireReader();
  if (dataSource() === "supabase") {
    const { createClient } = await import("./supabase/server");
    const db = await createClient();
    const { data, error } = await db.from("briefs").select(EVENT_IDS_SELECT).eq("date", date).limit(1);
    if (error) throw new Error(`Could not check for ${date}: ${error.message}`);
    const row = (data as unknown as Record<string, unknown>[] | null)?.[0];
    return row ? { exists: true, ids: eventIdsFromRow(row) } : { exists: false, ids: [] };
  }
  const brief = (await fixtureBriefs()).find((b) => b.date === date);
  return brief ? { exists: true, ids: eventIdsOfPack(brief.data_pack) } : { exists: false, ids: [] };
}

/** The id and the ticker of `date`'s cards: live, one read of one row, only those (CARD_REFS_SELECT), never the pack. */
export async function briefCardRefs(date: string): Promise<CardRef[]> {
  await requireReader();
  if (dataSource() === "supabase") {
    const { createClient } = await import("./supabase/server");
    const db = await createClient();
    const { data, error } = await db.from("briefs").select(CARD_REFS_SELECT).eq("date", date).limit(1);
    if (error) throw new Error(`Could not read ${date}'s card ids: ${error.message}`);
    const row = (data as unknown as Record<string, unknown>[] | null)?.[0];
    return row ? cardRefsFromRow(row) : [];
  }
  return cardRefsOfPack((await fixtureBriefs()).find((b) => b.date === date)?.data_pack);
}

/**
 * The cards one ticker had, newest day first, on at most `days` days, `except` left out. Live, the database picks the
 * days whose cards hold the ticker and returns each card's id, ticker and check: never a title, a cause or a size. The
 * ticker comes from the names file, never from what a reader typed. The fear gauge is looked for by its subject
 * (FEAR_GAUGE, lib/card-refs.ts).
 */
export async function briefCardsOf(ticker: string, days: number, except?: string): Promise<StockCard[]> {
  await requireReader();
  if (dataSource() === "supabase") {
    const { createClient } = await import("./supabase/server");
    const db = await createClient();
    // As text: the client writes an array as a Postgres array, and this column is JSON.
    const gauge = ticker === FEAR_GAUGE;
    let q = db.from("briefs").select(gauge ? FEAR_GAUGE_CARDS_SELECT : STOCK_CARDS_SELECT)
      .contains("data_pack->cards", JSON.stringify([gauge ? { subject: ticker } : { ticker }]));
    if (except) q = q.neq("date", except);
    const { data, error } = await q.order("date", { ascending: false }).limit(days);
    if (error) throw new Error(`Could not read ${ticker}'s cards: ${error.message}`);
    return stockCardsFromRows((data ?? []) as unknown as Record<string, unknown>[], ticker);
  }
  const rows = await fixtureCardRows(except);
  return stockCardsFromRows(rows.filter((r) => stockCardsFromRows([r], ticker).length > 0).slice(0, days), ticker);
}

/** Fixtures mode: each day's cards as the rows of the light reads above and below. */
async function fixtureCardRows(except?: string): Promise<Record<string, unknown>[]> {
  const all = await Promise.all((await fixtureBriefs()).filter((b) => b.date !== except).map((b) => fixtureBrief(b)));
  return all.map((b) => Object.fromEntries([["date", b.date], ...b.data_pack.cards.flatMap((c, i) => [[`c${i}`, c.id], [`t${i}`, c.ticker], [`k${i}`, c.check], [`s${i}`, c.subject]])]));
}

/**
 * The cards about a pair with this name on either side, newest day first, on at most `days` days. Live, the database
 * picks the days by the two sides a pair's card stores (analyst/src/mca/stats/checks.py, check_broken_pairs) and returns
 * each card's id and subject alone. Asked only for a name of a watched pair (lib/pairs.ts), which is never what a reader typed.
 */
export async function briefPairsOf(ticker: string, days: number): Promise<PairCard[]> {
  await requireReader();
  if (dataSource() === "supabase") {
    const { createClient } = await import("./supabase/server");
    const db = await createClient();
    // Inside an "or" a value stands in double quotes, those within it escaped: JSON's own way of writing a text.
    const side = (k: "a" | "b") => `data_pack->cards.cs.${JSON.stringify(JSON.stringify([{ lead: { detail: { [k]: ticker } } }]))}`;
    const { data, error } = await db.from("briefs").select(PAIR_CARDS_SELECT).or(`${side("a")},${side("b")}`).order("date", { ascending: false }).limit(days);
    if (error) throw new Error(`Could not read ${ticker}'s cards about pairs: ${error.message}`);
    return pairCardsFromRows((data ?? []) as unknown as Record<string, unknown>[], ticker);
  }
  const rows = await fixtureCardRows();
  return pairCardsFromRows(rows.filter((r) => pairCardsFromRows([r], ticker).length > 0).slice(0, days), ticker);
}

/**
 * One release, or one company's results, by its stored key, newest day first, on at most `days` days, `except` left
 * out. Live, the database picks the days whose events hold the key and returns each event's key, id, status and printed
 * figures: never its chain, a move or a verdict. The key comes from the open day's own pack, never from the address.
 */
export async function briefReleasesOf(key: string, days: number, except: string): Promise<ReleaseDay[]> {
  await requireReader();
  if (dataSource() === "supabase") {
    const { createClient } = await import("./supabase/server");
    const db = await createClient();
    // As text, as in briefCardsOf.
    const { data, error } = await db.from("briefs").select(RELEASE_DAYS_SELECT)
      .contains("data_pack->event_explainers->items", JSON.stringify([{ event_key: key }])).neq("date", except)
      .order("date", { ascending: false }).limit(days);
    if (error) throw new Error(`Could not read the days of ${key}: ${error.message}`);
    return releaseDaysFromRows((data ?? []) as unknown as Record<string, unknown>[], key);
  }
  const all = await Promise.all((await fixtureBriefs()).filter((b) => b.date !== except).map((b) => fixtureBrief(b)));
  return releaseDaysFromRows(all.map((b) => releaseRowOfPack(b.date, b.data_pack)), key);
}

/** One day's brief, or null if there is none for that date. */
export async function getBrief(date: string): Promise<Brief | null> {
  await requireReader();
  if (dataSource() === "supabase") {
    const { createClient } = await import("./supabase/server");
    const db = await createClient();
    const { data, error } = await db.from("briefs").select(LIVE_BRIEF_SELECT).eq("date", date).maybeSingle();
    if (error) throw new Error(`Could not load ${date}: ${error.message}`);
    if (!data) return null;
    const row = data as unknown as Brief & Record<string, unknown>;
    return {
      date: row.date, status: row.status, data_pack: row.data_pack,
      pack_hash: typeof row.pack_hash === "string" ? row.pack_hash : null,
      written: liveWritten(row),
    };
  }
  const brief = (await fixtureBriefs()).find((b) => b.date === date);
  return brief ? fixtureBrief(brief) : null;
}

/** A fixture day with its written brief, as the live read returns it. */
async function fixtureBrief(brief: Brief): Promise<Brief> {
  const v5 = await fixtureSample(brief.date);
  if (v5) {
    const { data_pack, ...written } = v5;
    return { ...brief, data_pack, pack_hash: v5.pack_hash ?? null, written };
  }
  const sample = await fixturePackSample(brief.date);
  if (sample) {
    return {
      ...brief, data_pack: sample.data_pack, pack_hash: sample.pack_hash ?? null,
      written: sample.written !== undefined ? sample.written : await fixtureWritten(brief.date),
    };
  }
  return { ...brief, written: await fixtureWritten(brief.date) };
}

/** The dates of a read of the date column alone. An answer that is no list of dates is a failure, never "no such day". */
function datesOf({ data, error }: { data: unknown; error: { message: string } | null }): string[] {
  if (error) throw new Error(`Could not load the day list: ${error.message}`);
  if (!Array.isArray(data) || !data.every((r) => typeof (r as { date?: unknown } | null)?.date === "string")) {
    throw new Error("Could not load the day list: the answer held no dates");
  }
  return (data as { date: string }[]).map((r) => r.date);
}

/**
 * The trading days either side of a stored `date`. Live, two reads side by side, each of one row and the date alone:
 * the day list opens every stored day for its counts, which a page about one day never shows. Either failing fails both.
 */
export async function neighbours(date: string): Promise<{ newer: string | null; older: string | null }> {
  await requireReader();
  if (dataSource() === "supabase") {
    const { createClient } = await import("./supabase/server");
    const db = await createClient();
    const [newer, older] = await Promise.all([
      db.from("briefs").select("date").gt("date", date).order("date", { ascending: true }).limit(1),
      db.from("briefs").select("date").lt("date", date).order("date", { ascending: false }).limit(1),
    ]);
    return { newer: datesOf(newer)[0] ?? null, older: datesOf(older)[0] ?? null };
  }
  const dates = (await fixtureBriefs()).map((b) => b.date); // newest first
  return { newer: dates.findLast((d) => d > date) ?? null, older: dates.find((d) => d < date) ?? null };
}

/**
 * The newest `n` briefs' (date, pack_hash), newest first, for matching later rows (boards) to the pack they were
 * computed from. Live, one read of two columns. Fixtures mode reads the fixture briefs as stored; a day whose pack
 * MCA_PACK_SAMPLE swaps in takes that pack's hash, so a board computed from the pack on screen matches it (as live,
 * where the brief row holds that pack).
 */
export async function recentPackHashes(n: number): Promise<[string, string | null][]> {
  await requireReader();
  if (dataSource() === "supabase") {
    const { createClient } = await import("./supabase/server");
    const db = await createClient();
    const { data, error } = await db.from("briefs").select("date,pack_hash").order("date", { ascending: false }).limit(n);
    if (error) throw new Error(`Could not load pack hashes: ${error.message}`);
    return (Array.isArray(data) ? (data as { date: unknown; pack_hash: unknown }[]) : [])
      .map((r): [string, string | null] => [String(r.date).slice(0, 10), typeof r.pack_hash === "string" ? r.pack_hash : null]);
  }
  return Promise.all((await fixtureBriefs()).slice(0, n).map(async (b): Promise<[string, string | null]> => {
    const sample = (await fixtureSample(b.date)) ?? (await fixturePackSample(b.date));
    return [b.date, (sample ? sample.pack_hash : b.pack_hash) ?? null];
  }));
}
