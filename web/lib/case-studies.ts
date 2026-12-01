import "server-only";
/**
 * Researched causes for past cases (analyst/schema/past_cases.md, "Reading the
 * research"), read from `case_studies` as the signed-in reader: the table's
 * read policy (migration 0700) covers it, so no other key is ever used.
 *
 * Only CASE_STUDY_COLUMNS are selected, never the model, usage or cost.
 * superseded_at and superseded_reason need migration 20261201001000. If the
 * read fails for any reason, every case shows "not researched yet" and none of
 * the research: a failure never shows a cause it could not check.
 *
 * MCA_DATA_SOURCE=fixtures reads fixtures/case-studies.json (synthetic rows,
 * stored as the table stores them), through the same column list.
 */
import { requireReader } from "./auth";
import { readConfig } from "./config";
import { CASE_STUDY_COLUMNS, caseKey, type CaseStudy } from "./past-cases";

type CaseRef = { ticker: string; date: string };

export const CASE_STUDY_SELECT = CASE_STUDY_COLUMNS.join(",");

/**
 * A stored row as the page selects it: the listed columns, `ok` as the
 * table's generated `validator_ok` is, (validator -> 'ok') = true: true or
 * false, null with no validator. Used for the fixture rows, stored as the
 * table stores them.
 */
export function selectRow(row: Record<string, unknown>): CaseStudy {
  const v = row.validator;
  const out: Record<string, unknown> = {};
  for (const col of CASE_STUDY_COLUMNS) {
    if (col === "ok:validator_ok") {
      out.ok = typeof row.validator_ok === "boolean" ? row.validator_ok
        : v && typeof v === "object" && !Array.isArray(v) ? (v as { ok?: unknown }).ok === true : null;
    } else out[col] = row[col] ?? null;
  }
  return out as unknown as CaseStudy;
}

/** By case key, only the pairs asked for. */
function byCase(rows: CaseStudy[], cases: CaseRef[]): Map<string, CaseStudy> {
  const wanted = new Set(cases.map(caseKey));
  const out = new Map<string, CaseStudy>();
  for (const r of rows) {
    const key = caseKey({ ticker: String(r.ticker), date: String(r.day).slice(0, 10) });
    if (wanted.has(key)) out.set(key, r);
  }
  return out;
}

async function fixtureRows(): Promise<CaseStudy[]> {
  const mod = await import("@/fixtures/case-studies.json");
  return (mod.default as unknown as { rows: Record<string, unknown>[] }).rows.map(selectRow);
}

/** The research for these past cases, by caseKey. Empty when there is none, or when the read failed. */
export async function readCaseStudies(cases: CaseRef[]): Promise<Map<string, CaseStudy>> {
  await requireReader();
  if (cases.length === 0) return new Map();
  if (readConfig().mode !== "supabase") return byCase(await fixtureRows(), cases);

  const { createClient } = await import("./supabase/server");
  const db = await createClient();
  // One read for the card's cases: every pair of their tickers and days, then only the pairs asked for.
  const { data, error } = await db
    .from("case_studies")
    .select(CASE_STUDY_SELECT)
    .in("ticker", [...new Set(cases.map((c) => c.ticker))])
    .in("day", [...new Set(cases.map((c) => c.date))]);
  if (error) {
    // For the owner, in the server log. The reader sees "not researched yet".
    console.error(`[case_studies] read failed, shown as not researched: ${error.code ?? ""} ${error.message}`);
    return new Map();
  }
  return byCase((data ?? []) as unknown as CaseStudy[], cases);
}
