/**
 * The industries & commodities board (analyst/schema/library_and_sectors.md,
 * C.2; migration 20261202001400): returns, measured co-movement and signal
 * ratios for every sector, industry and commodity fund. Every sensitivity is
 * co-movement, never cause, and the page says so wherever one is shown.
 *
 * Pure: the read is in lib/boards-read.ts.
 */
import { asExtremeCell, asExtremeNote, delta, mediumDate, num, printedSign, share } from "./format";
import { isIsoDate, isTicker } from "./entities";

export const RETURN_KEYS = ["d1", "d5", "d20", "ytd"] as const;
export type ReturnKey = (typeof RETURN_KEYS)[number];
export const DRIVERS = ["y10", "oil", "dollar", "credit"] as const;
export type Driver = (typeof DRIVERS)[number];
export const WINDOWS = ["w250", "w60"] as const;
export type Window = (typeof WINDOWS)[number];
export const GROUPS = ["sector", "industry", "commodity"] as const;
/** The horizons the board scores (industries/2 on): year to date has no score. */
export const SCORED_KEYS = ["d1", "d5", "d20"] as const;
export type ScoredKey = (typeof SCORED_KEYS)[number];
export const isScored = (k: ReturnKey): k is ScoredKey => (SCORED_KEYS as readonly string[]).includes(k);

export interface Sens {
  beta: number | null;
  r2: number | null;
  n: number;
  too_few?: boolean;
  /** industries/3: true when |beta| < 2 se (the analyst decides it, on unrounded values); null whenever beta is. */
  beta_within_2se?: boolean | null;
  /**
   * industries/4: the fund's move, in %, for a rise of the board's typical daily move of the driver over the window
   * (driver_moves.<driver>.typical.<window>). On /3 it meant a different typical move: read only from a /4 board.
   */
  per_typical?: number | null;
}
/** industries/4: a driver's typical daily move over one window, in its reader unit; too_few below min_n sessions. */
export interface DriverTypical { value: number | null; n: number | null; min_n: number | null; too_few: boolean }
/** industries/4: a driver's latest daily change and its typical move, in the reader's unit (`unit`). */
export interface DriverMove {
  label: string;
  unit: string;
  change: number | null;
  observed: string | null;
  stale: boolean | null;
  typical: Partial<Record<Window, DriverTypical | null>>;
  /** The id of the Markets today row that shows this driver (the day page's strip), when the board names one. */
  strip_id?: string | null;
  /** Sessions the change covers, with the analyst's words when it is over one (lib/spans.ts); absent: not recorded. */
  spans?: number | null;
  spans_reason?: string;
  spans_caveat?: string;
}
export interface Fund {
  ticker: string;
  name?: string | null;
  group: string;
  label: string;
  close?: number | null;
  ret: Partial<Record<ReturnKey, number | null>>;
  rel_spy: Partial<Record<ReturnKey, number | null>>;
  sens?: Partial<Record<Window, Partial<Record<Driver, Sens>>>> | null;
  basis_stale?: { since?: string | null; reason?: string | null } | null;
  missing?: { field: string; reason: string }[] | null;
  /** industries/2: the glance strip's yardstick on each horizon's change (units.score says what it is). */
  score?: Partial<Record<ScoredKey, Score | null>> | null;
  /** industries/2: the close on each of the board's sessions_60, null where none. */
  closes_60?: (number | null)[] | null;
}
/** One horizon's score as stored: the change's percentile of size around its median, and its history. */
export interface Score {
  z?: number | null;
  percentile: number | null;
  n_history: number;
  n_as_extreme?: number | null;
  history_since?: string | null;
}
export interface Ratio {
  id: string;
  label: string;
  level: number | null;
  chg_20d: number | null;
  pctile_1y: number | null;
  n: number | null;
  /** The ratio's level on each of sessions_250, null where an input has no close. */
  levels_1y?: (number | null)[] | null;
  /** A common market reading of the ratio, and what else moves it: printed verbatim, never the page's own. */
  read_as?: string | null;
  also_moves_with?: string | null;
}
export interface IndustryBoard {
  asof: string;
  pack_hash: string;
  version: string;
  label: string;
  funds: Fund[];
  ratios: Ratio[];
  units: Record<string, string>;
  /** From industries/2, also a driver with nothing usable tonight (its `drivers_today` entry is then all null). */
  missing?: BoardMissing[] | null;
  /** industries/2: the sessions each window was fitted on, oldest first; their count is the window's n. */
  sessions_60?: string[] | null;
  sessions_250?: string[] | null;
  /** industries/2: below this r², a sensitivity is drawn grey (for industries/2 boards; /3 greys on the flag). */
  r2_negligible_below?: number | null;
  /** industries/4: each driver's latest change and typical move (the driver view reads these). */
  driver_moves?: Partial<Record<Driver, DriverMove | null>> | null;
  /** industries/4: what a typical move is and how a fund's figure follows from it, printed verbatim. */
  typical_text?: string | null;
  /** The heading of the ratios' common readings, printed verbatim. */
  read_as_note?: string | null;
  /** What a count's percentile is, printed verbatim as the legend of its mark. */
  score_text?: string | null;
}
export type BoardMissing = { ticker: string; reason: string } | { ratio: string; reason: string } | { driver: string; reason: string };

export const RETURN_HEAD: Record<ReturnKey, string> = { d1: "1 day", d5: "5 days", d20: "20 days", ytd: "Year to date" };
export const WINDOW_TEXT: Record<Window, string> = { w250: "Past year (250 sessions)", w60: "Past 60 sessions" };
/** industries/1 only (it stores no rule): the driver explains under 5% of the fund's daily moves. Faint, never hidden. */
export const LOW_R2 = 0.05;

/**
 * How a board says which sensitivities to draw grey: decided by its version field alone, never by the page.
 *  - flag: industries/3 and /4 (same field, same meaning), each sensitivity's own beta_within_2se;
 *  - r2: industries/2, the board's r2_negligible_below;
 *  - legacy: industries/1, which stores no rule: faint under LOW_R2, as before;
 *  - unknown: any other version, or a rule the board does not carry: no greying claim at all.
 */
export type GreyRule = { kind: "flag" } | { kind: "r2"; below: number } | { kind: "legacy" } | { kind: "unknown"; version: string };

export function greyRule(b: IndustryBoard): GreyRule {
  if (b.version === "industries/3" || b.version === "industries/4") return { kind: "flag" };
  if (b.version === "industries/2" && typeof b.r2_negligible_below === "number" && Number.isFinite(b.r2_negligible_below)) {
    return { kind: "r2", below: b.r2_negligible_below };
  }
  if (b.version === "industries/1") return { kind: "legacy" };
  console.warn(`[industries] no grey rule for board version ${JSON.stringify(b.version)}; its sensitivities are drawn unmarked`);
  return { kind: "unknown", version: String(b.version) };
}

/**
 * One sensitivity's state under the board's rule:
 *  - clear: coloured by sign; grey: under the board's rule (two standard errors on industries/3 and /4, the r² threshold
 *    on industries/2);
 *  - few: too few days, said with its n; na: no figure and no reason given, reported through `missing` so the
 *    page can log them once per render;
 *  - plain: no greying claim (an unknown rule); faint and plain are industries/1's two states.
 */
export type SensState = "clear" | "grey" | "few" | "na" | "plain" | "faint";

export function sensState(s: Sens | undefined, rule: GreyRule, missing: (why: string) => void = () => {}): SensState {
  if (s?.too_few) return "few";
  if (!s || typeof s.beta !== "number" || !Number.isFinite(s.beta)) {
    missing("no sensitivity");
    return "na";
  }
  switch (rule.kind) {
    case "flag":
      if (s.beta_within_2se === true) return "grey";
      if (s.beta_within_2se === false) return "clear";
      missing(`beta_within_2se is ${JSON.stringify(s.beta_within_2se ?? null)} beside a beta`);
      return "na";
    case "r2":
      if (typeof s.r2 !== "number") {
        missing("no r² beside a beta");
        return "na";
      }
      return s.r2 < rule.below ? "grey" : "clear";
    case "legacy":
      return typeof s.r2 === "number" && s.r2 < LOW_R2 ? "faint" : "plain";
    default:
      return "plain";
  }
}

/** The number of sessions a window was fitted on, from the board's own list; null when the board has none. */
export function windowN(b: IndustryBoard, w: Window): number | null {
  const list = w === "w250" ? b.sessions_250 : b.sessions_60;
  return Array.isArray(list) && list.length > 0 ? list.length : null;
}

/** The window's name for its toggle, with its n from the board when the board gives one. */
export function windowText(b: IndustryBoard, w: Window): string {
  const n = windowN(b, w);
  if (n === null) return WINDOW_TEXT[w];
  return w === "w250" ? `Past year (${num(n, 0)} sessions)` : `Past ${num(n, 0)} sessions`;
}

/** An r² threshold as a percent of the fund's daily moves: 0.02 is "2". */
export const r2Percent = (x: number) => String(Number((x * 100).toFixed(1)));

/** Own return, against the S&P 500, or how unusual each move is for its fund (industries/2 on). */
export type View = "abs" | "rel" | "unusual";
/**
 * `fund`: the ticker a link from another page asked for (lib/entities.ts), and `from`, the day that link sat on. The
 * row is marked, and both are kept across every toggle, so the mark and its date line stay as the reader changes views.
 * `column`, `against`: the one column to show where a table has no room for all of them, Returns' and the sensitivities',
 * each on its own. Absent, or not one the table has, is that table's default (shownColumn, shownAgainst).
 */
export interface Query {
  view: View; sort: ReturnKey | null; window: Window; driver: Driver; fund: string | null; from: string | null;
  column?: ReturnKey; against?: Driver;
}

/** Returns' columns in this view: year to date has no score, so "How unusual" has no column for it. */
export const returnKeys = (view: View): readonly ReturnKey[] => (view === "unusual" ? SCORED_KEYS : RETURN_KEYS);
/** The column Returns shows where it has room for one: the one asked for, else the one it is sorted by, else the first. */
export function shownColumn(q: Query): ReturnKey {
  const keys = returnKeys(q.view);
  return [q.column, q.sort].find((k): k is ReturnKey => !!k && keys.includes(k)) ?? keys[0]!;
}
export const shownAgainst = (q: Query): Driver => q.against ?? DRIVERS[0];

/** The marked row's date line: the board's date, and whether the reader came from another day (equality only). */
export const targetText = (date: string, from: string | null) =>
  `After the close on ${mediumDate(date)}${from && from !== date ? ": the latest board, not the day you came from" : ""}`;

const isDriver = (s: unknown): s is Driver => (DRIVERS as readonly unknown[]).includes(s);

/** The page's toggles from the URL; anything unknown is the default. */
export function readQuery(sp: { view?: string; sort?: string; window?: string; driver?: string; fund?: string; from?: string; column?: string; against?: string }): Query {
  const fund = typeof sp.fund === "string" && isTicker(sp.fund) ? sp.fund : null;
  return {
    fund,
    // The day a link came from: a fund's link, or a Markets today row's link to a driver.
    from: (fund || isDriver(sp.driver)) && typeof sp.from === "string" && isIsoDate(sp.from) ? sp.from : null,
    driver: isDriver(sp.driver) ? sp.driver : "y10",
    view: sp.view === "rel" || sp.view === "unusual" ? sp.view : "abs",
    sort: (RETURN_KEYS as readonly string[]).includes(sp.sort ?? "") ? (sp.sort as ReturnKey) : null,
    window: sp.window === "60" ? "w60" : "w250",
    column: RETURN_KEYS.find((k) => k === sp.column),
    against: isDriver(sp.against) ? sp.against : undefined,
  };
}

/** The URL for a change of one toggle, keeping the others. Defaults are left out. */
export function queryHref(q: Query, change: Partial<Query>, hash = ""): string {
  const n = { ...q, ...change };
  const p = new URLSearchParams();
  if (n.view !== "abs") p.set("view", n.view);
  if (n.sort) p.set("sort", n.sort);
  if (n.window === "w60") p.set("window", "60");
  if (n.driver !== "y10") p.set("driver", n.driver);
  if (n.fund) p.set("fund", n.fund);
  if (n.fund && n.from) p.set("from", n.from);
  // A column the new view does not have is dropped with it; one that would be shown anyway is not said.
  if (n.column && returnKeys(n.view).includes(n.column) && n.column !== shownColumn({ ...n, column: undefined })) p.set("column", n.column);
  if (n.against && n.against !== DRIVERS[0]) p.set("against", n.against);
  const s = p.toString();
  return `/industries${s ? `?${s}` : ""}${hash}`;
}

/**
 * Each group's funds, in the board's order or sorted by one column, missing last: a return largest first; in the
 * "How unusual" view the stored count of days as extreme, fewest first (ties keep the board's order). Only counts
 * over the column's shared history are ranked there: a fund on an old price basis, or one whose history is another
 * length, sorts with the missing, in the board's order.
 */
export function grouped(funds: Fund[], q: Query): { group: string; funds: Fund[] }[] {
  const order = [...GROUPS, ...[...new Set(funds.map((f) => f.group))].filter((g) => !(GROUPS as readonly string[]).includes(g))];
  const k = q.sort;
  const shared = q.view === "unusual" && k && isScored(k) ? columnHistory(funds, k).n : undefined;
  const valueOf = (f: Fund) => {
    if (q.view !== "unusual") return (q.view === "rel" ? f.rel_spy : f.ret)[k!];
    const s = isScored(k!) && !f.basis_stale ? f.score?.[k as ScoredKey] : null;
    return s && s.n_history === shared && typeof s.n_as_extreme === "number" ? -s.n_as_extreme : null;
  };
  return order
    .map((g) => {
      const list = funds.filter((f) => f.group === g);
      if (q.sort) {
        list.sort((a, b) => {
          const x = valueOf(a), y = valueOf(b);
          const fx = typeof x === "number" && Number.isFinite(x), fy = typeof y === "number" && Number.isFinite(y);
          if (fx && fy) return y - x;
          return fx ? -1 : fy ? 1 : 0;
        });
      }
      return { group: g, funds: list };
    })
    .filter((x) => x.funds.length > 0);
}

export const GROUP_TEXT: Record<string, string> = { sector: "Sectors", industry: "Industries", commodity: "Commodities" };

/** The places a return or change on the board prints at; its colour keys on the figure as printed here. */
export const UNIT_DIGITS = 2;
/** The places a beta prints at ("+2.51"). */
export const BETA_DIGITS = 2;
/** The places a figure per typical move prints at, its stored three ("+0.070%"). */
export const PER_TYPICAL_DIGITS = 3;

/**
 * A cell's data-sign, which colours it blue or orange: the figure's sign as printed at `digits`, so a figure that
 * prints as zero ("0.00") carries no colour. Absent when it prints as zero or is missing.
 */
export const signAttr = (x: number | null | undefined, digits: number): -1 | 1 | undefined => printedSign(x, digits) || undefined;

/** A signed figure in the board's unit: "%" sits on the number, any other unit after a space; no unit, none printed. */
export const withUnit = (x: number | null | undefined, unit: string | null | undefined, digits = UNIT_DIGITS) => {
  if (typeof x !== "number" || !Number.isFinite(x)) return "n/a";
  const u = typeof unit === "string" ? unit.trim() : "";
  return `${delta(x, digits)}${u === "%" ? "%" : u ? ` ${u}` : ""}`;
};

/** A unit in words for a sentence: "%" is "percent", "pp" "percentage points"; any other unit as the board gives it. */
export const unitWords = (u: string | null | undefined) =>
  ({ "%": "percent", pp: "percentage points" } as Record<string, string>)[u?.trim() ?? ""] ?? (u?.trim() || "the board’s units");

/** A figure and its unit apart, so a narrow table can carry the unit in its header: ["+0.40", "%"], ["+1.20", " pp"]. */
export function unitParts(x: number | null | undefined, unit: string | null | undefined, digits = UNIT_DIGITS): [string, string] {
  if (typeof x !== "number" || !Number.isFinite(x)) return ["n/a", ""];
  const u = typeof unit === "string" ? unit.trim() : "";
  return [delta(x, digits), u === "%" ? "%" : u ? ` ${u}` : ""];
}

/** A return, or a return against the S&P 500, in the unit the board gives for it. */
export const retText = (x: number | null | undefined, view: View, units: Record<string, string | undefined>) =>
  withUnit(x, view === "rel" ? units.rel_spy : units.ret);

/** A beta, signed: "+2.51". */
export const betaText = (b: number | null | undefined) => (typeof b === "number" && Number.isFinite(b) ? delta(b, BETA_DIGITS) : "n/a");

/** One sensitivity cell in words, for a screen reader and for the cell's own title; with its state, when it has one. */
export function sensWords(s: Sens | undefined, unit: string, state?: SensState, rule?: GreyRule): string {
  if (state === "na") return "Not available.";
  if (!s) return "Not computed.";
  if (s.too_few || typeof s.beta !== "number") return `Too few days (n = ${num(s.n, 0)}).`;
  const base = `${betaText(s.beta)} ${unit}; r² ${num(s.r2, 2)}; ${num(s.n, 0)} days`;
  // industries/2's threshold is not a test against noise: its words say only where r² sits.
  if (rule?.kind === "r2" && (state === "clear" || state === "grey")) {
    return `${base}; r² ${state === "grey" ? "under" : "at or above"} the board’s threshold of ${r2Percent(rule.below)}%.`;
  }
  if (state === "clear") return `${base}; detectable over this window.`;
  if (state === "grey") return `${base}; within two standard errors of zero.`;
  return `${base}.`;
}

/** "69th" for a 0–100 percentile. */
export function ordinal(n: number): string {
  const r = Math.round(n);
  const s = r % 100 >= 11 && r % 100 <= 13 ? "th" : ({ 1: "st", 2: "nd", 3: "rd" } as Record<number, string>)[r % 10] ?? "th";
  return `${r}${s}`;
}

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const isStr = (x: unknown): x is string => typeof x === "string" && x.trim() !== "";

/**
 * What is wrong with an industries board, or null when the page can read it:
 * every field the page indexes into is checked, so a malformed board is
 * "unavailable", never a crash.
 */
export function industryBoardProblem(b: unknown): string | null {
  if (!isObj(b)) return "board is not an object";
  if (!isStr(b.asof) || Number.isNaN(Date.parse(b.asof))) return "asof missing";
  if (!isStr(b.label)) return "label missing";
  if (!isObj(b.units)) return "units is not an object";
  if (!Array.isArray(b.funds)) return "funds is not an array";
  if (!Array.isArray(b.ratios)) return "ratios is not an array";
  if (b.missing != null && !Array.isArray(b.missing)) return "missing is not an array";
  for (const [i, f] of (b.funds as unknown[]).entries()) {
    if (!isObj(f) || !isStr(f.ticker) || !isStr(f.group) || !isStr(f.label)) return `funds[${i}] has no ticker, group or label`;
    if (!isObj(f.ret) || !isObj(f.rel_spy)) return `funds[${i}] has no returns`;
    if (f.sens != null && !isObj(f.sens)) return `funds[${i}].sens is not an object`;
    if (f.missing != null && !Array.isArray(f.missing)) return `funds[${i}].missing is not an array`;
  }
  for (const [i, r] of (b.ratios as unknown[]).entries()) {
    if (!isObj(r) || !isStr(r.id) || !isStr(r.label)) return `ratios[${i}] has no id or label`;
  }
  // Checks only what the page uses. A newer board (industries/2) adds keys the page does not read yet: they are
  // ignored, never a reason to call the whole board unavailable.
  for (const [i, m] of ((b.missing as unknown[] | undefined) ?? []).entries()) {
    if (!isObj(m) || typeof m.reason !== "string" || !(isStr(m.ticker) || isStr(m.ratio) || isStr(m.driver))) return `missing[${i}] is malformed`;
  }
  return null;
}

/** Where a ratio sits in its past year; null below 200 sessions. */
export const pctileText = (r: Ratio) =>
  typeof r.pctile_1y === "number"
    ? `${ordinal(r.pctile_1y)} percentile of the past year${typeof r.n === "number" && r.n > 0 ? ` (${num(r.n, 0)} sessions)` : ""}`
    : "Less than a year of data, so no percentile.";

/** A fund's price basis is old after a failed re-fetch: say so beside its figures. */
export const basisText = (f: Fund) =>
  f.basis_stale
    ? `Prices on an old basis${f.basis_stale.since ? ` since ${mediumDate(f.basis_stale.since)}` : ""}${f.basis_stale.reason ? `: ${f.basis_stale.reason}` : ""}.`
    : null;

/** "Year to date: no close in the prior year." for a field the board left out. */
export function fieldText(field: string): string {
  const m = /^(ret|rel_spy)\.(d1|d5|d20|ytd)$/.exec(field);
  if (m) return `${m[1] === "rel_spy" ? "Against the S&P 500, " : ""}${RETURN_HEAD[m[2] as ReturnKey].toLowerCase()}`;
  return field;
}

/**
 * The board-level missing items the page lists: a fund or a ratio it would have shown. A driver's entry is left
 * out: it is about today's move of that driver, which the page does not show yet.
 */
export const listedMissing = (b: IndustryBoard) =>
  (b.missing ?? []).filter((m): m is Exclude<BoardMissing, { driver: string }> => "ticker" in m || "ratio" in m);

/** A board-level missing item in one line. */
export function missingText(m: { ticker?: string; ratio?: string; reason: string }): string {
  const what = m.ticker ?? m.ratio ?? "";
  return `${what}: not shown tonight, ${m.reason.replace(/\.$/, "")}.`;
}

/* ---------------------------------------------------------------- how unusual (industries/2 on) */

/** Whether the board stores a score for any fund: the "How unusual" view is offered only then. */
export const hasScores = (b: IndustryBoard) => b.funds.some((f) => SCORED_KEYS.some((k) => !!f.score?.[k]));

/**
 * The history a column's counts share: the n most rows have (as the glance strip does it) and its first day; whether
 * at least two counts that the sort will rank (not on an old price basis) share it (only then is the column ranked,
 * over those rows alone); and whether some such count is over a history of another length (not ranked: it sorts last).
 */
export function columnHistory(funds: Fund[], k: ScoredKey): { n?: number; since?: string; rankable: boolean; uneven: boolean } {
  const rows = funds.map((f) => f.score?.[k]).filter((s): s is Score => !!s && typeof s.n_history === "number" && s.n_history > 0);
  const counts = new Map<number, number>();
  for (const r of rows) counts.set(r.n_history, (counts.get(r.n_history) ?? 0) + 1);
  let n: number | undefined;
  for (const [x, c] of counts) if (n === undefined || c > (counts.get(n) ?? 0)) n = x;
  const since = rows.find((r) => r.n_history === n && r.history_since)?.history_since ?? undefined;
  // Only rows the sort will rank count toward "two share it": a fund on an old price basis is never ranked.
  const counted = funds.filter((f) => !f.basis_stale).map((f) => f.score?.[k])
    .filter((s): s is Score => !!s && typeof s.n_history === "number" && s.n_history > 0 && typeof s.n_as_extreme === "number");
  const shared = counted.filter((r) => r.n_history === n).length;
  return { n, since, rankable: shared > 1, uneven: shared < counted.length };
}

/**
 * The query the page draws: the "How unusual" view only on a board that stores scores (else Own return), and its
 * sort only on a scored column where at least two counts share one history.
 */
export function shownQuery(q: Query, b: IndustryBoard): Query {
  if (q.view !== "unusual") return q;
  if (!hasScores(b)) return { ...q, view: "abs" };
  const ok = q.sort !== null && isScored(q.sort) && columnHistory(b.funds, q.sort).rankable;
  return ok ? q : { ...q, sort: null };
}

/** A count's cell, as the glance strip writes it: a bare count when its history is the column's, else "k of n". */
export const unusualCell = (s: Score | null | undefined, n: number | undefined) =>
  s ? asExtremeCell({ percentile: s.percentile, n_history: s.n_history, n_as_extreme: s.n_as_extreme ?? undefined }, n) : "n/a";

/** The same count in a sentence, for a screen reader: "1,449 of the past 2,520 trading days (since 2015) moved at least as far". */
export function unusualWords(s: Score | null | undefined): string {
  const since = s?.history_since ? ` (since ${s.history_since.slice(0, 4)})` : "";
  if (s && s.n_history && typeof s.n_as_extreme === "number") {
    return `${num(s.n_as_extreme, 0)} of the past ${num(s.n_history, 0)} trading days${since} moved at least as far, up or down`;
  }
  // No stored count: the strip's own fallback, the stored share, floored.
  if (s && s.n_history && typeof s.percentile === "number" && Number.isFinite(s.percentile)) {
    return `bigger than ${share(s.percentile)} of the past ${num(s.n_history, 0)} trading days${since}, up or down`;
  }
  return "how unusual: not available";
}

/**
 * Where a count's mark sits on its 0–100 line: the stored percentile alone (0 to 1), never a share worked out from the
 * count. None without one, or with one out of range (logged).
 */
export function rarityAt(s: Score | null | undefined, odd: (why: string) => void = () => {}): number | null {
  const p = s?.percentile;
  if (typeof p !== "number" || !Number.isFinite(p)) return null;
  if (p < 0 || p > 1) { odd(`percentile ${p} outside 0 to 1`); return null; }
  return p;
}

/**
 * The mark in words, floored so a near-top percentile never reads as the top: "42nd percentile". Rounded to the
 * stored precision first: in floating point 0.29 × 100 is 28.999…, which a bare floor would print as 28th.
 */
export const rarityWords = (p: number) => `${ordinal(p >= 1 ? 100 : Math.floor(Math.round(p * 1e6) / 1e4))} percentile`;

/** The d5/d20 caveat in units.score, in a reader's words. */
export const OVERLAP_TEXT = "5- and 20-day changes overlap from one day to the next, so their history holds fewer separate moves than its count.";
export const UNRANKED_TEXT = "The funds’ histories differ in length, so the counts cannot be ranked.";
export const OTHER_LENGTH_TEXT = "Funds whose history is a different length are listed last: their counts cannot be ranked against the others.";

/**
 * The "How unusual" view's note on what a count is: one note when the shown columns share one history (as on every
 * board so far), else one per history, each naming the columns it covers.
 */
export function unusualNotes(hist: ReadonlyMap<ScoredKey, { n?: number; since?: string }>): string[] {
  const groups = new Map<string, { n?: number; since?: string; keys: ScoredKey[] }>();
  for (const k of SCORED_KEYS) {
    const h = hist.get(k) ?? {};
    const id = `${h.n ?? ""}|${h.since ?? ""}`;
    const g = groups.get(id) ?? { n: h.n, since: h.since, keys: [] };
    g.keys.push(k);
    groups.set(id, g);
  }
  const all = [...groups.values()];
  if (all.length === 1) return [asExtremeNote(all[0]!.n, all[0]!.since)];
  return all.map((g) => {
    const names = g.keys.map((k) => RETURN_HEAD[k]);
    const which = names.length > 1 ? `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}` : names[0]!;
    const note = asExtremeNote(g.n, g.since);
    return note.startsWith("Days as extreme:") ? note.replace("Days as extreme:", `Days as extreme, ${which}:`) : `${which}: ${note}`;
  });
}

/* ---------------------------------------------------------------- 60-session line (industries/2 on) */

/** "Sep 11" (with the year when the two ends fall in different years). */
const dayText = (iso: string, withYear: boolean) =>
  new Date(`${iso.slice(0, 10)}T12:00:00Z`).toLocaleDateString("en-US", { month: "short", day: "numeric", ...(withYear ? { year: "numeric" } : {}), timeZone: "UTC" });

/** The column's dates, from the board's stored first and last of sessions_60: "Sep 11 – Dec 3". */
export function sessionsRange(b: IndustryBoard): string | null {
  const s = b.sessions_60;
  if (!Array.isArray(s) || s.length < 2) return null;
  const [a, z] = [s[0]!, s[s.length - 1]!];
  const years = a.slice(0, 4) !== z.slice(0, 4);
  return `${dayText(a, years)} – ${dayText(z, years)}`;
}

/** Whether the board carries the closes to draw: sessions_60 and at least one fund's closes_60. */
export const hasCloses = (b: IndustryBoard) =>
  Array.isArray(b.sessions_60) && b.sessions_60.length >= 2 && b.funds.some((f) => Array.isArray(f.closes_60));

/**
 * A price line on its own scale: the fund's lowest close at the bottom of the box and its highest at the top, no zero
 * line (a price is never near it), a missing close breaking the line, a flat run drawn across the middle. The last
 * drawn point is returned for its dot.
 */
export function pricePath(closes: (number | null)[], w: number, h: number): { d: string; last: { x: number; y: number } | null } {
  const ok = (v: number | null): v is number => typeof v === "number" && Number.isFinite(v);
  const vals = closes.filter(ok);
  if (vals.length < 2) return { d: "", last: null };
  const lo = Math.min(...vals), hi = Math.max(...vals);
  const x = (i: number) => Number(((i / (closes.length - 1)) * w).toFixed(1));
  const y = (v: number) => Number((hi === lo ? h / 2 : h - ((v - lo) / (hi - lo)) * h).toFixed(1));
  let d = "", pen = false, last: { x: number; y: number } | null = null;
  closes.forEach((v, i) => {
    if (!ok(v)) { pen = false; return; }
    d += `${pen ? "L" : "M"}${x(i)} ${y(v)}`;
    pen = true;
    last = { x: x(i), y: y(v) };
  });
  return { d, last };
}

/**
 * The line in words, from two stored closes and their stored sessions: "Closes over the past 60 sessions: from 117.19
 * on Sep 11, 2024 to 121.40 on Dec 3, 2024." A fund whose first close comes later says its own first date. Null when
 * the closes don't line up with the sessions or fewer than two exist.
 */
export function closesWords(f: Fund, b: IndustryBoard): string | null {
  const s = b.sessions_60, c = f.closes_60;
  if (!Array.isArray(s) || !Array.isArray(c) || c.length !== s.length) return null;
  const idx = c.flatMap((v, i) => (typeof v === "number" && Number.isFinite(v) ? [i] : []));
  if (idx.length < 2) return null;
  const [i, j] = [idx[0]!, idx[idx.length - 1]!];
  return `Closes over the past ${num(s.length, 0)} sessions: from ${num(c[i], 2)} on ${mediumDate(s[i]!)} to ${num(c[j], 2)} on ${mediumDate(s[j]!)}.`;
}

/* ---------------------------------------------------------------- by driver (industries/4) */

/**
 * The driver view reads industries/4's per_typical against its board-level typical moves. On /3, per_typical was for
 * each cell's own fitted days, so a /3 board (or any other version) gets no driver view.
 */
export const hasDriverView = (b: IndustryBoard) => b.version === "industries/4" && isObj(b.driver_moves);

/**
 * Which driver each Markets today row shows, by the row id the board stores as the driver's strip_id: only on a board
 * with the By driver view, and only for a driver that names one (no strip_id, no link). Never matched by name.
 */
export function stripDrivers(b: IndustryBoard): ReadonlyMap<string, Driver> {
  const out = new Map<string, Driver>();
  if (!hasDriverView(b)) return out;
  for (const d of DRIVERS) {
    const id = b.driver_moves?.[d]?.strip_id;
    if (typeof id === "string" && id.trim() !== "" && !out.has(id)) out.set(id, d);
  }
  return out;
}

/**
 * A driver's amount at the precision the board stores it: bp to one place ("+1.0 bp", so a 0.4 bp move is not "+0 bp"),
 * % and any other unit to two; % attached, any other unit after a space. The change and the typical move share it.
 */
export function driverAmount(x: number | null | undefined, unit: string, signed = true): string {
  if (typeof x !== "number" || !Number.isFinite(x)) return "n/a";
  const u = unit.trim();
  const digits = u === "bp" ? 1 : 2;
  const fig = signed ? delta(x, digits) : num(x, digits);
  return u === "%" ? `${fig}%` : `${fig} ${u}`;
}

/** "Dec 2", with the year only when it differs from the board's. */
function dayOf(iso: string, asof: string): string {
  return iso.slice(0, 4) === asof.slice(0, 4) ? sessionDay(iso) : mediumDate(iso);
}

/**
 * The driver's latest change, as stored: today's; a stale one with its date ("from Dec 2"), never "earlier"; none,
 * with the board's own reason for that driver when it gives one.
 */
export function driverTodayText(b: IndustryBoard, d: Driver): string {
  const m = b.driver_moves?.[d];
  if (!m || typeof m.change !== "number" || !Number.isFinite(m.change)) {
    const why = (b.missing ?? []).find((x): x is { driver: string; reason: string } => "driver" in x && x.driver === d)?.reason;
    return `Its latest daily change: not available${why ? `, ${why.replace(/\.$/, "")}` : ""}.`;
  }
  const amount = driverAmount(m.change, m.unit);
  if (m.stale && m.observed) return `Its latest daily change, from ${dayOf(m.observed, b.asof)}: ${amount}.`;
  if (m.stale) {
    // Stale with no date: never the board's date, which would be wrong; dateless, and logged.
    console.warn(`[industries] driver ${d}: stale with no observed date`);
    return `Its latest daily change: ${amount}.`;
  }
  return `Its daily change on ${dayOf(b.asof, b.asof)}: ${amount}.`;
}

/** The typical daily move the funds' figures are for, over the window; or why there is none. */
export function driverTypicalText(b: IndustryBoard, d: Driver, w: Window): string {
  const m = b.driver_moves?.[d];
  const t = m?.typical?.[w];
  const over = w === "w250" ? "the past year" : "this window";
  if (!m || !t) return `A typical day’s move over ${over}: not available.`;
  if (t.too_few || typeof t.value !== "number") {
    return typeof t.n === "number" && typeof t.min_n === "number"
      ? `A typical day’s move over ${over}: too few sessions (${num(t.n, 0)} sessions, ${num(t.min_n, 0)} needed).`
      : `A typical day’s move over ${over}: not available.`;
  }
  return `A typical day’s move over ${over}${typeof t.n === "number" ? ` (${num(t.n, 0)} sessions)` : ""}: ${driverAmount(t.value, m.unit, false)}.`;
}

export interface DriverRow { fund: Fund; sens: Sens | undefined; state: SensState }
export interface DriverGroups { rise: DriverRow[]; fall: DriverRow[]; none: DriverRow[] }

/**
 * The funds for one driver and window, in three groups decided by the board's flag and the stored sign of
 * per_typical alone: tended to rise with it (largest first), tended to fall with it (most negative first), and no
 * detectable link (grey in the board's order, then too few, then not available). A coloured figure whose per_typical
 * is exactly 0 or missing has no side: it goes with no detectable link, reported through `odd`.
 */
export function driverGroups(b: IndustryBoard, d: Driver, w: Window, odd: (why: string) => void = () => {}): DriverGroups {
  const rule = greyRule(b);
  const rows: DriverRow[] = b.funds.map((f) => {
    const s = f.sens?.[w]?.[d];
    return { fund: f, sens: s, state: sensState(s, rule, (why) => odd(`${f.ticker}: ${why}`)) };
  });
  const p = (r: DriverRow) => r.sens?.per_typical;
  const rise: DriverRow[] = [], fall: DriverRow[] = [], none: DriverRow[] = [];
  for (const r of rows) {
    const x = p(r);
    if (r.state === "clear" && typeof x === "number" && Number.isFinite(x) && x !== 0) (x > 0 ? rise : fall).push(r);
    else {
      if (r.state === "clear") odd(`${r.fund.ticker}: a figure that stands out with per_typical ${JSON.stringify(x ?? null)}`);
      none.push(r);
    }
  }
  rise.sort((a, c) => p(c)! - p(a)!);
  fall.sort((a, c) => p(a)! - p(c)!);
  const rank = (r: DriverRow) => (r.state === "few" ? 1 : r.state === "na" ? 2 : 0);
  none.sort((a, c) => rank(a) - rank(c));
  return { rise, fall, none };
}

/** "Dec 2": a session's month and day. */
export function sessionDay(iso: string): string {
  return new Date(`${iso.slice(0, 10)}T12:00:00Z`).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
}

/* ---------------------------------------------------------------- ratios over the year */

/**
 * A ratio's year of levels in words, from its first and last stored levels on sessions_250: "From 0.6527 on Dec 5,
 * 2023 to 0.6812 on Dec 3, 2024." Null when the levels don't line up with the sessions or fewer than two exist.
 */
export function levelsWords(r: Ratio, b: IndustryBoard): string | null {
  const s = b.sessions_250, l = r.levels_1y;
  if (!Array.isArray(s) || !Array.isArray(l) || l.length !== s.length) return null;
  const idx = l.flatMap((v, i) => (typeof v === "number" && Number.isFinite(v) ? [i] : []));
  if (idx.length < 2) return null;
  const [i, j] = [idx[0]!, idx[idx.length - 1]!];
  return `From ${num(l[i], 4)} on ${mediumDate(s[i]!)} to ${num(l[j], 4)} on ${mediumDate(s[j]!)}.`;
}
