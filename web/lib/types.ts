import type { CardTiming } from "./retime";
import type { WrittenRow } from "./written";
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
  /** Prior days at least as extreme, ties counted whole (analyst 4b8a79c). Absent in older packs. */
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
  /** The name to print ("SPY and TLT", "market breadth"). `subject` is an id. Absent in older packs. */
  display?: string;
  /** The instrument, or null (or absent) for a pair or the whole market. */
  ticker?: string | null;
  lead: CheckResult;
  members: string[];
  member_checks: { subject: string; check: string; tail: number }[];
  grouped_because: string;
  /** Sessions the card's VIX change covers, with the analyst's words for it; present only when more than one. */
  spans?: number | null;
  spans_reason?: string;
  spans_caveat?: string;
  /** When in the day the move came, from the day's five-minute prices (analyst stats/timing.py). Absent in older packs. */
  timing?: CardTiming | null;
  /** What the flagged number measures, e.g. "distance from 200-day average" (analyst 2ddbe01). */
  flag_measures?: string;
  split?: Split | null;
  similar_trigger?: SimilarTrigger | null;
  /** Same-day coincidences, code-only (analyst/schema/cause_candidates.md). Absent in older packs. */
  cause_candidates?: CardCandidates | null;
  /** Two years of closes, with the card's own past cases marked (analyst/schema/past_cases.md). */
  chart?: CardChart | null;
  /** Single past cases like today's move, each with its path (analyst/schema/past_cases.md). */
  past_cases?: PastCases | null;
}

export interface CardChart {
  dates: string[];
  closes: number[];
  /** Dates of the card's own past cases that fall on the chart. */
  markers: string[];
  /** The whole stored history, weekly, with every earlier similar-move day marked. */
  history?: PriceHistory | null;
}

/** A day the instrument moved about as far, the same way. `case` ("TICKER:YYYY-MM-DD") when it is a shown past case. */
export interface HistoryMarker {
  date: string;
  /** The week's date on the line, where the marker sits. */
  point: string;
  z: number;
  case: string | null;
}

export interface PriceHistory {
  freq: string;
  units: string;
  dates: string[];
  closes: number[];
  markers: HistoryMarker[];
}

/** A price path around a day: cumulative % from the prior close at each session offset. */
export interface CaseWindow {
  offsets: number[];
  pct: (number | null)[];
  swings: (number | null)[];
  benchmark_pct?: (number | null)[] | null;
  complete: boolean;
  sessions_after: number;
}

/** EPS against Finnhub's estimate on a past case's earnings day, from the stored calendar row. */
export interface CaseEarnings {
  eps_actual: number | null;
  eps_estimate: number | null;
  direction: "beat" | "missed" | "inline" | null | string;
  /** Printed as given ("beat Finnhub's estimate"); the page never decides beat or miss. */
  label: string | null;
  threshold?: string | null;
  source?: string | null;
  source_url?: string | null;
  estimate_note?: string | null;
  eps_note?: string | null;
  /** Why there is no direction, or null. */
  missing?: string | null;
  reaction?: {
    session: string | null;
    return: number | null;
    net_return: number | null;
    benchmark: string | null;
    note: string | null;
  } | null;
}

/** The day's event on a past case; on an earnings day, its EPS against the estimate. */
export interface CaseEvent {
  event_key: string;
  name: string;
  date: string;
  /** "HH:MM", or "bmo" / "amc" for a report before the open / after the close. */
  time_et?: string | null;
  earnings?: CaseEarnings | null;
}

export interface BenchmarkGapRow {
  date: string;
  offset: number;
  fund_return: number | null;
  index_return: number | null;
  gap: number | null;
  against?: string | null;
}

export interface PastCase {
  label: string;
  ticker: string;
  relation: "own" | "industry_peer" | "sector_peer" | "fund_stand_in" | string;
  group: string | null;
  date: string;
  move: {
    return: number;
    z: number;
    benchmark: string | null;
    benchmark_return: number | null;
    net_return: number | null;
    /** Only on a benchmark-gap case day: the index's return, and the move net of it. */
    index_return?: number | null;
    net_of_index?: number | null;
  };
  market_day: boolean;
  spy_z?: number | null;
  /** "unusually calm before this day, so the size in swings overstates it", or null. */
  swing_note?: string | null;
  benchmark_check?: {
    fund: string;
    state: "gap" | "ok" | "unchecked" | string;
    days_compared?: number | null;
    tolerance?: number | null;
    gaps?: BenchmarkGapRow[];
    lines?: string[];
  } | null;
  /** The benchmark traded away from its holdings on a day in the window: show benchmark_check.lines. */
  benchmark_gap?: boolean | null;
  /** Null on a day over about two years old means "not known", not "no event". */
  event: CaseEvent | null;
  outcome: {
    pending: boolean;
    swings_1: number | null;
    swings_5: number | null;
    swings_20: number | null;
    follow: boolean;
    give_back: boolean;
  };
  window: CaseWindow;
  /** Filled from the research table later; null until then. */
  cause: unknown;
  cause_status: string;
}

export interface PastCases {
  label: string;
  rule: string;
  units: { chart?: string; outcome?: string; window?: string };
  items: PastCase[];
  today: CaseWindow;
  note: string | null;
  /** The step failed that night: stored with no items and none of the fields above but the label. Never shown. */
  error?: string | null;
}

/** One same-day candidate: an event or a peer's move. Never an explanation. */
export interface CandidateItem {
  kind: "own_event" | "peer_event" | "peer_move" | "release" | string;
  /** "Same-day candidate, not confirmed": shown word for word on every item. */
  label: string;
  event_key?: string;
  name?: string;
  ticker?: string | null;
  date?: string;
  time_et?: string | null;
  /** Ready to show: "before the open on 2023-12-19". */
  when?: string;
  peer_by?: string | null;
  group?: string | null;
  return?: number | null;
  z?: number | null;
  percentile?: number | null;
  n_as_extreme?: number | null;
  n_history?: number | null;
}

export interface CardCandidates {
  items: CandidateItem[];
  more: number;
  peers_by: string | null;
  peer_group: string | null;
  peers: number;
  /** Funds only: the peers stand in for holdings that are not stored. Half a sentence; the page says it whole. */
  peer_note?: string;
  /** The step failed that night: stored with no items and no peers. Never shown. */
  error?: string | null;
}

/** One day's return split into market + sector + leftover (analyst stats/decompose.py). The parts add to the return. */
/** Whether a piece of evidence explains the flagged number, or only gives context for today (analyst 2ddbe01). */
export type EvidenceRelation = "explains_flag" | "context";

export interface Split {
  about?: string;
  relation?: EvidenceRelation;
  ticker: string;
  return: Num;
  market: Num;
  sector: Num;
  leftover: Num;
  beta_market?: Num;
  sector_fund?: string | null;
  beta_sector?: Num;
}

/** What followed, by horizon in trading days ("1", "5", "20", "60"), beside every ordinary day. */
export type Outcomes = Record<string, { analogs: Outcome; ordinary: Outcome }>;

/** Every past day matching a plain rule (an event study), e.g. "days when HD rose at least 3.0 typical daily moves". */
export interface SimilarTrigger {
  about?: string;
  relation?: EvidenceRelation;
  rule: string;
  /** The most recent matching days, at most 40 (analyst pipeline.SHOWN_CASES). */
  dates: string[];
  outcomes: Outcomes;
  /** Every match, the same set the outcomes summarise (analyst b7af310). */
  n_matches?: number;
  /** The oldest match. */
  first_date?: string;
  /** Each listed day's return after each horizon; null where the window had not ended by the day. */
  cases?: { date: string; returns: Record<string, Num> }[];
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
  history_since?: string | null;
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
  /** Sessions the 30-year's change covers; present only when more than 1, or when y30_as_of is not the pack's date
   *  (analyst yields unit). The 2- and 10-year carry theirs on display.glance rows. */
  y30_spans?: number;
  /** High-yield spread (BAMLH0A0HYM2), percent, as stored on hy_oas_as_of; absent once more than 3 equity sessions
   *  old (analyst hy_oas unit). Older packs lack both. */
  hy_oas?: number;
  /** The day the high-yield spread was last stored; present whenever one is. */
  hy_oas_as_of?: string;
  /** Where the run day's curve came from (analyst 7ce60b5); null when no source had it. Older packs lack it. */
  curve_source?: "treasury" | "treasury_xml" | "treasury_daily_xml" | "fred" | string | null;
  /** Set only when the day was saved with yields from an earlier day, e.g. a bond-market holiday. */
  curve_note?: string | null;
}

export interface DataQualityRow {
  ticker: string;
  return: Num;
  reason: string;
  /** One key per reason the row joins (analyst stats/quality.py REASON_PHRASES), or ["other"]. Rows stored before
   *  2026-12-05 lack it. */
  reason_keys?: string[];
}

export interface SectorRow {
  sector: string;
  ticker: string;
  return: Num;
  vs_spy: Num;
  z: Num;
  percentile: Num;
  n_history?: number;
  n_as_extreme?: number;
  history_since?: string | null;
}

/** An S&P 500 member ranked by contribution = index weight x return. */
export interface IndexDriver {
  ticker: string;
  weight: Num;
  return: Num;
  contribution: Num;
  sector?: string | null;
}

export interface Mover {
  ticker: string;
  return: Num;
  z: Num;
  percentile: Num;
  n_history?: number;
  n_as_extreme?: number;
  history_since?: string | null;
  sector?: string | null;
}

export interface Comovement {
  /** Groups trading as one over the past 60 days. */
  packs_60d?: string[][];
  /** Pairs whose 60-day correlation changed most over the past week. */
  changes_week?: { a: string; b: string; corr_now: Num; corr_before: Num; change: Num }[];
  /** corr(leader yesterday, follower today), kept only past a multiple-testing bar. */
  lead_lag_250d?: { leader: string; follower: string; corr: Num; n: number }[];
}

/** A calendar event (FRED release, FOMC statement). Fields beyond these pass through. */
export interface CalendarEvent {
  /** The event's row, which its reactions name as `event_id`. */
  id?: number | string | null;
  event_key?: string | null;
  name?: string | null;
  date?: string | null;
  time_et?: string | null;
  actual?: number | string | null;
  expected?: number | string | null;
  unit?: string | null;
  source?: string | null;
  source_url?: string | null;
}

export interface Reaction {
  event_id?: number | string | null;
  event_key?: string | null;
  /** The event's own day, which can be the one before the pack's. */
  date?: string | null;
  ticker: string;
  /** "pre", "during", "post" or "unknown" (analyst stats/events.py). */
  timing?: string | null;
  r_30m: Num;
  r_close: Num;
  r_next_day: Num;
}

export interface Analogs {
  method?: string;
  days: { date: string; distance: Num; features_used?: number }[];
  outcomes_spy?: Outcomes | null;
}

export interface Edge {
  ticker: string;
  edge: string;
  close?: Num;
}

export type BenchmarkState = "ok" | "gap" | "unchecked";

/** One day a fund's return parted from its index's by more than the tolerance. gap = fund - index. */
export interface BenchmarkGap {
  date: string;
  fund_return: Num;
  index_return: Num;
  gap: Num;
}

export interface BenchmarkComparison {
  fund: string;
  /** "members" (the index rebuilt from its members) or a FRED series id. */
  against: string;
  index: string;
  state: BenchmarkState;
  state_today?: BenchmarkState;
  days_compared: number;
  last_compared: string | null;
  gaps: BenchmarkGap[];
  /** Against "members": the share of the index's weight that was rebuilt, per day. */
  weight_covered?: Record<string, number> | null;
}

/** Does SPY (and QQQ, DIA) track its index? analyst stats/benchmark.py. */
export interface Benchmark {
  /** Over the window from..to (about five trading days). */
  state: BenchmarkState;
  /** Today only. */
  state_today?: BenchmarkState;
  from?: string;
  to?: string;
  tolerance?: number;
  note?: string | null;
  comparisons?: BenchmarkComparison[];
}

// ---------- Events today: event_explainers (analyst/schema/event_explainers.md, explainers/1) ----------

/** A move: % for a price, bp for a yield; `swings` is the move over its usual daily swing. */
export interface ExplainerMove {
  move: number | null;
  units: string;
  swings?: number | null;
}

/** One row of the day's moves, shown once for the day, never under an event. */
export interface DayMoveRow extends ExplainerMove {
  instrument: string;
  instrument_name?: string | null;
  kind: "price" | "yield" | string;
}

export interface ExplainerGlossary {
  key: string;
  name: string;
  what: string;
  who: string;
  when: string;
  why: string;
  /** One to four things markets look at first. */
  watch: string[];
  /** Markets rarely move much on this release: a fact about its importance. */
  usually_small: boolean;
}

/** A release's series, as first printed that day. */
export interface OutcomeRow {
  series: string;
  name: string;
  units: string;
  units_words?: string | null;
  stat?: string | null;
  first_print: number | null;
  previous: number | null;
  previous_now?: number | null;
  revision?: number | null;
  observed?: string | null;
  released?: string | null;
}

export interface ExplainerOutcome {
  headline?: string | null;
  /** Releases. */
  rows?: OutcomeRow[];
  /** Earnings. */
  eps_actual?: number | null;
  eps_estimate?: number | null;
  eps_note?: string | null;
  revenue_actual?: number | null;
  revenue_estimate?: number | null;
  revenue_note?: string | null;
  missing?: unknown;
  note?: string | null;
}

export interface ExplainerExpectations {
  basis: "proxy" | "provider_estimate" | "none" | "consensus" | string;
  value?: number | null;
  units?: string | null;
  units_words?: string | null;
  proxy_rule?: string | null;
  note?: string | null;
  surprise?: number | null;
  size?: number | null;
  source?: string | null;
  source_url?: string | null;
}

export interface ExplainerDirection {
  word: string | null;
  /** The words to print, as given: the page never decides beat or miss. */
  label: string | null;
  reading?: string | null;
  threshold?: string | null;
}

export interface ChainStep {
  text: string;
  /** Null: a step in words only, with no other fields. */
  instrument?: string | null;
  instrument_name?: string | null;
  kind?: "price" | "yield" | string;
  sign?: number;
  expected?: string | null;
  observed?: ExplainerMove | null;
  verdict?: "fits" | "against" | "flat" | "not_judged" | string;
  verdict_reason?: string | null;
  /** True: the instrument's price today is held back until confirmed; the step shows no move and is not judged. */
  held_back?: boolean;
}

export interface ExplainerChain {
  if: string;
  note?: string | null;
  caveat?: string | null;
  steps: ChainStep[];
  instruments?: string[];
  pending?: unknown;
}

export interface EventExplainer {
  id: string;
  event_key: string;
  kind: "release" | "fomc" | "earnings" | string;
  name: string;
  date?: string | null;
  time_et?: string | null;
  when?: string | null;
  timing?: string | null;
  state: "reacted" | "pending" | string;
  session?: string | null;
  window?: string | null;
  status: "pass" | "withheld" | string;
  withheld_reason?: string | null;
  glossary?: ExplainerGlossary | null;
  outcome?: ExplainerOutcome | null;
  expectations?: ExplainerExpectations | null;
  direction?: ExplainerDirection | null;
  chain?: ExplainerChain | null;
  positioning?: (ExplainerMove & { sessions: number; note?: string | null }) | null;
  shared_with?: string[];
  /** The size guard: null on an ordinary day; `text` is printed once at the top of the chain. `index` names the index
   * whose move it measures; `unchecked` marks a guard that could not be run because a price was held back. */
  guard?: { fired?: boolean; text?: string | null; index?: string | null; unchecked?: boolean } | null;
  /** A company's results: the company's ticker. */
  ticker?: string | null;
}

export interface EventExplainers {
  version: string;
  label: string;
  rule?: string | null;
  /** Show with every verdict. */
  caveat: string;
  flat_swings?: number;
  day_moves?: {
    label: string; window?: string | null; rows: DayMoveRow[];
    /** Instruments left out of `rows` because their price is held back until confirmed: tickers, or named. */
    held_back?: (string | { instrument?: string | null; instrument_name?: string | null })[] | null;
  } | null;
  items: EventExplainer[];
  /** The size guard's settings for the day: `index` is the index whose move it measures. */
  guard?: { index?: string | null } | null;
  more_earnings?: number;
  note?: string | null;
  error?: string | null;
}

export interface DataPack {
  date: string;
  chance: Chance;
  glance: GlanceRow[];
  macro_glance: MacroGlance;
  cards: Card[];
  data_quality: DataQualityRow[];
  /** Context. Optional so a pack missing a section still renders; the page shows the section as empty. */
  sector_table?: SectorRow[];
  index_drivers?: IndexDriver[];
  movers_by_rarity?: Mover[];
  comovement?: Comovement | null;
  events_today?: CalendarEvent[];
  /** All of the trading day before's events, those before its close too. */
  events_prior?: CalendarEvent[];
  events_next?: CalendarEvent[];
  reactions?: Reaction[];
  /** Absent before the first pack built with stage 1. */
  event_explainers?: EventExplainers | null;
  features?: Record<string, Num>;
  analogs?: Analogs | null;
  edges?: Edge[];
  benchmark?: Benchmark | null;
  news?: NewsCoverage | null;
  completeness?: Completeness | null;
  /** The pack's session: next_close is the close a call written after this day's close starts at. */
  session?: { prior_date?: string; prior_close?: string; open?: string; close?: string; next_date?: string; next_close?: string; half_day?: boolean } | null;
  [key: string]: unknown;
}

/** Which news-coverage topics had data for the day (analyst shape change 4). Key the display on `check`. */
export interface NewsCoverage {
  check?: "ran" | "partial" | "did_not_run" | string;
  topics?: number;
  with_data_today?: number;
  missing_today?: string[];
  note?: string | null;
  /** Topics GKG has no theme for: not measured at all (analyst/schema/news_gkg.md). */
  not_covered?: string[];
  /** GDELT's terms ask for a citation and a link wherever its numbers are shown. */
  citation?: { text?: string | null; url?: string | null } | null;
  /**
   * Null, or set when today's shares were read while the UTC day was still
   * open (the nightly run, about 22:15Z): from fewer than all hourly files,
   * and never stored; the next run stores the whole day. Older packs lack it.
   */
  provisional?: { files_read?: number | null; files_expected?: number | null; stored?: boolean | null } | null;
}

/**
 * Whether every fetch for the day succeeded (analyst shape change 5): true,
 * false with one reason per failure, or null on a pack the daily run did not
 * save (the reason says so).
 */
export interface Completeness {
  complete: boolean | null;
  reasons?: string[];
  /** Optional sources with no key: not a failure. */
  not_configured?: string[];
  /** A complete day with a few small stocks that had no close (analyst 7ce60b5). Older packs lack it. */
  held_back?: {
    names?: string[];
    reason?: string | null;
    rule?: string | null;
    breadth?: { stocks?: number; members?: number } | null;
  } | null;
  /** Closes a second call filled in: {ticker: how}. Provenance only. */
  recovered?: Record<string, string> | null;
  /** The previous day's held-back closes, fetched and inserted by this run: {names: {ticker: that day}, reason}. */
  late_closes?: { names?: Record<string, string> | null; reason?: string | null } | null;
  /**
   * How the day's moves were worked out. Optional: absent on every pack saved before it, and nothing inserts a
   * default. The page shows only `substituted`, one quiet line per entry (lib/provenance.ts substitutedText); the
   * checks, the storm and the pending and completed lists are the run's own business and are not shown. Any
   * field may be missing or of another type.
   */
  basis?: CompletenessBasis | null;
}

export interface CompletenessBasis {
  d1_check?: unknown;
  r_check?: unknown;
  unlisted_off?: unknown;
  storm?: unknown;
  /** Sorted by ticker, then ex_date. */
  substituted?: SubstitutedName[] | null;
  pending?: unknown;
  completed?: unknown;
}

/**
 * A name whose move on the day came from the provider's end-of-day prices while its price history is adjusted for a
 * dividend or split. The page reads ticker, ex_date and shape only.
 */
export interface SubstitutedName {
  ticker?: string;
  ex_date?: string;
  /** "one_day": the name has no figures over more than one day for this day. */
  shape?: "uniform" | "tail" | "one_day" | string;
  /** Not read: a list of days for "tail" and "one_day", {from, to, rows} for "uniform". */
  dates?: unknown;
  /** Not read. */
  d1_adj_used?: unknown;
  found_in?: unknown;
  k?: unknown;
}

/** One row of the `briefs` table. */
export interface Brief {
  date: string;
  status: BriefStatus;
  /** "sha256:…" of the pack, computed once when it was saved (analyst brief.pack_hash). */
  pack_hash?: string | null;
  data_pack: DataPack;
  /** The written brief (Phase 2), when one exists. Shown only if lib/written.ts passes it. */
  written?: WrittenRow | null;
}

/** What the day list needs, without the whole data pack. */
export interface BriefSummary {
  date: string;
  status: BriefStatus;
  verdict: Verdict;
  flags: number;
  expected: number;
  tests: number;
  /** SPY's row of the day's glance (lib/day-list.ts); null when the pack has none. */
  spy: GlanceRow | null;
  /** Code wrote the day's brief: in the model's place, or by design (a day with no cards). Null when the model did, or none is stored. */
  byCode: "in_place" | "by_design" | null;
}
