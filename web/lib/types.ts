/**
 * The shape of `briefs.data_pack`, as written by analyst/src/mca/pipeline.py.
 * Only the fields the reading view uses are typed; the rest pass through.
 * Any number may be null: the analyst turns NaN and infinity into null.
 */

export type Num = number | null;

export type Verdict = "quiet" | "busy" | "unusual";
export type BriefStatus = "stats_only" | "drafted" | "validated" | "rejected";

export interface CheckCount {
  tests: number;
  flags: number;
  expected: number;
}

export interface Chance extends CheckCount {
  verdict: Verdict;
  headline: string;
  by_check: Record<string, CheckCount>;
}

export interface CheckResult {
  check: string;
  subject: string;
  value: Num;
  z: Num;
  percentile: Num;
  n_history: number;
  /** Prior days at least as extreme, ties counted whole. Requested from the analyst; absent until it lands. */
  n_as_extreme?: number;
  direction: number;
  alpha: number;
  flagged: boolean;
  tail: number;
  detail: Record<string, unknown>;
}

export interface Card {
  /** Stable slug id from the analyst (bc4233e), e.g. "broken-pair-spy-tlt". Absent in older packs. */
  id?: string;
  check: string;
  label: string;
  subject: string;
  lead: CheckResult;
  members: string[];
  member_checks: { subject: string; check: string; tail: number }[];
  grouped_because: string;
  split?: {
    ticker: string;
    return: Num;
    market: Num;
    sector: Num;
    leftover: Num;
    sector_fund?: string | null;
  };
  similar_trigger?: {
    rule: string;
    dates: string[];
    outcomes: Record<string, { analogs: Outcome; ordinary: Outcome }>;
  };
}

export interface Outcome {
  n: number;
  median: Num;
  p10: Num;
  p90: Num;
  share_up: Num;
}

export interface GlanceRow {
  ticker: string;
  return: Num;
  z: Num;
  percentile: Num;
  n_history?: number;
  n_as_extreme?: number;
}

export interface MacroGlance {
  vix?: number;
  vix_change?: number;
  y2?: number;
  y2_change_bp?: number;
  y2_as_of?: string;
  y10?: number;
  y10_change_bp?: number;
  y10_as_of?: string;
  y30?: number;
  y30_change_bp?: number;
  y30_as_of?: string;
}

export interface DataQualityRow {
  ticker: string;
  return: Num;
  reason: string;
}

export interface DataPack {
  date: string;
  chance: Chance;
  glance: GlanceRow[];
  macro_glance: MacroGlance;
  cards: Card[];
  data_quality: DataQualityRow[];
  [key: string]: unknown;
}

/** One row of the `briefs` table. */
export interface Brief {
  date: string;
  status: BriefStatus;
  data_pack: DataPack;
}

/** What the day list needs, without the whole data pack. */
export interface BriefSummary {
  date: string;
  status: BriefStatus;
  verdict: Verdict;
  flags: number;
  expected: number;
  tests: number;
}
