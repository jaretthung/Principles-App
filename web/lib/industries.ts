/**
 * The industries & commodities board (analyst/schema/library_and_sectors.md,
 * C.2; migration 20261202001400): returns, measured co-movement and signal
 * ratios for every sector, industry and commodity fund. Every sensitivity is
 * co-movement, never cause, and the page says so wherever one is shown.
 *
 * Pure: the read is in lib/boards-read.ts.
 */
import { asExtremeCell, asExtremeNote, delta, mediumDate, num, share } from "./format";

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
export interface Ratio { id: string; label: string; level: number | null; chg_20d: number | null; pctile_1y: number | null; n: number | null }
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
export interface Query { view: View; sort: ReturnKey | null; window: Window }

/** The page's toggles from the URL; anything unknown is the default. */
export function readQuery(sp: { view?: string; sort?: string; window?: string }): Query {
  return {
    view: sp.view === "rel" || sp.view === "unusual" ? sp.view : "abs",
    sort: (RETURN_KEYS as readonly string[]).includes(sp.sort ?? "") ? (sp.sort as ReturnKey) : null,
    window: sp.window === "60" ? "w60" : "w250",
  };
}

/** The URL for a change of one toggle, keeping the others. Defaults are left out. */
export function queryHref(q: Query, change: Partial<Query>, hash = ""): string {
  const n = { ...q, ...change };
  const p = new URLSearchParams();
  if (n.view !== "abs") p.set("view", n.view);
  if (n.sort) p.set("sort", n.sort);
  if (n.window === "w60") p.set("window", "60");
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

/** A signed figure in the board's unit: "%" sits on the number, any other unit after a space; no unit, none printed. */
export const withUnit = (x: number | null | undefined, unit: string | null | undefined, digits = 2) => {
  if (typeof x !== "number" || !Number.isFinite(x)) return "n/a";
  const u = typeof unit === "string" ? unit.trim() : "";
  return `${delta(x, digits)}${u === "%" ? "%" : u ? ` ${u}` : ""}`;
};

/** A unit in words for a sentence: "%" is "percent", "pp" "percentage points"; any other unit as the board gives it. */
export const unitWords = (u: string | null | undefined) =>
  ({ "%": "percent", pp: "percentage points" } as Record<string, string>)[u?.trim() ?? ""] ?? (u?.trim() || "the board’s units");

/** A figure and its unit apart, so a narrow table can carry the unit in its header: ["+0.40", "%"], ["+1.20", " pp"]. */
export function unitParts(x: number | null | undefined, unit: string | null | undefined, digits = 2): [string, string] {
  if (typeof x !== "number" || !Number.isFinite(x)) return ["n/a", ""];
  const u = typeof unit === "string" ? unit.trim() : "";
  return [delta(x, digits), u === "%" ? "%" : u ? ` ${u}` : ""];
}

/** A return, or a return against the S&P 500, in the unit the board gives for it. */
export const retText = (x: number | null | undefined, view: View, units: Record<string, string | undefined>) =>
  withUnit(x, view === "rel" ? units.rel_spy : units.ret);

/** A beta, signed: "+2.51". */
export const betaText = (b: number | null | undefined) => (typeof b === "number" && Number.isFinite(b) ? delta(b, 2) : "n/a");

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
 * at least two counts share it (only then is the column ranked, over those rows alone); and whether some count is
 * over a history of another length (that row is not ranked: it sorts last).
 */
export function columnHistory(funds: Fund[], k: ScoredKey): { n?: number; since?: string; rankable: boolean; uneven: boolean } {
  const rows = funds.map((f) => f.score?.[k]).filter((s): s is Score => !!s && typeof s.n_history === "number" && s.n_history > 0);
  const counts = new Map<number, number>();
  for (const r of rows) counts.set(r.n_history, (counts.get(r.n_history) ?? 0) + 1);
  let n: number | undefined;
  for (const [x, c] of counts) if (n === undefined || c > (counts.get(n) ?? 0)) n = x;
  const since = rows.find((r) => r.n_history === n && r.history_since)?.history_since ?? undefined;
  const counted = rows.filter((r) => typeof r.n_as_extreme === "number");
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
