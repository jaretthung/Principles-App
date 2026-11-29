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
import type { WrittenRow } from "./written";
import { readConfig } from "./config";
import { requireReader } from "./auth";

export type DataSource = "fixtures" | "supabase";

export function dataSource(): DataSource {
  return readConfig().mode;
}

export function isSynthetic(): boolean {
  return dataSource() === "fixtures";
}

function summarise(b: Brief): BriefSummary {
  const c = b.data_pack.chance;
  return {
    date: b.date, status: b.status, verdict: c.verdict, flags: c.flags,
    expected: c.expected, tests: c.tests,
  };
}

async function fixtureBriefs(): Promise<Brief[]> {
  const mod = await import("@/fixtures/briefs.json");
  const rows = (mod.default as unknown as { briefs: Brief[] }).briefs;
  return [...rows].sort((a, b) => b.date.localeCompare(a.date));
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

/*
 * ---- SWITCH: live written briefs ----------------------------------------
 * The `briefs` table has no rendered-brief column yet (its migration is
 * written later and not applied), so live days have no written brief and the
 * live query must not select one. When the columns exist:
 *   1. add them to LIVE_BRIEF_SELECT: "date,status,pack_hash,data_pack,rendered,validator";
 *   2. return them from liveWritten() as a WrittenRow, and pass pack_hash on
 *      the Brief, since the brief is shown only when rendered.pack_hash
 *      equals it.
 * lib/written.ts still decides whether it may be shown.
 */
const LIVE_BRIEF_SELECT = "date,status,data_pack";
function liveWritten(_row: Record<string, unknown>): WrittenRow | null {
  return null;
}
/* ---- end SWITCH --------------------------------------------------------- */

// PostgREST JSON-path select: the list never pulls whole data packs.
const SUMMARY_SELECT = [
  "date", "status",
  "verdict:data_pack->chance->>verdict",
  "flags:data_pack->chance->flags",
  "expected:data_pack->chance->expected",
  "tests:data_pack->chance->tests",
].join(",");

async function liveSummaries(verdict?: Verdict): Promise<BriefSummary[]> {
  const { createClient } = await import("./supabase/server");
  const db = await createClient();
  let q = db.from("briefs").select(SUMMARY_SELECT).order("date", { ascending: false }).limit(250);
  if (verdict) q = q.eq("data_pack->chance->>verdict", verdict);
  const { data, error } = await q;
  if (error) throw new Error(`Could not load the day list: ${error.message}`);
  return (data as unknown as BriefSummary[]).map((r) => ({
    ...r, flags: Number(r.flags), expected: Number(r.expected), tests: Number(r.tests),
  }));
}

/** Trading days, newest first, optionally filtered by verdict. */
export async function listBriefs(verdict?: Verdict): Promise<BriefSummary[]> {
  await requireReader();
  if (dataSource() === "supabase") return liveSummaries(verdict);
  const all = (await fixtureBriefs()).map(summarise);
  return verdict ? all.filter((b) => b.verdict === verdict) : all;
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
    return { date: row.date, status: row.status, data_pack: row.data_pack, written: liveWritten(row) };
  }
  const brief = (await fixtureBriefs()).find((b) => b.date === date);
  return brief ? { ...brief, written: await fixtureWritten(date) } : null;
}

/** The trading days either side of `date` that have briefs. */
export async function neighbours(date: string): Promise<{ newer: string | null; older: string | null }> {
  const dates = (await listBriefs()).map((b) => b.date); // newest first
  const i = dates.indexOf(date);
  if (i === -1) return { newer: null, older: null };
  return { newer: dates[i - 1] ?? null, older: dates[i + 1] ?? null };
}
