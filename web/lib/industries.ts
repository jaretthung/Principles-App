/**
 * The industries & commodities board (analyst/schema/library_and_sectors.md,
 * C.2; migration 20261202001400): returns, measured co-movement and signal
 * ratios for every sector, industry and commodity fund. Every sensitivity is
 * co-movement, never cause, and the page says so wherever one is shown.
 *
 * Pure: the read is in lib/boards-read.ts.
 */
import { delta, mediumDate, num } from "./format";

export const RETURN_KEYS = ["d1", "d5", "d20", "ytd"] as const;
export type ReturnKey = (typeof RETURN_KEYS)[number];
export const DRIVERS = ["y10", "oil", "dollar", "credit"] as const;
export type Driver = (typeof DRIVERS)[number];
export const WINDOWS = ["w250", "w60"] as const;
export type Window = (typeof WINDOWS)[number];
export const GROUPS = ["sector", "industry", "commodity"] as const;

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
 *  - flag: industries/3, each sensitivity's own beta_within_2se;
 *  - r2: industries/2, the board's r2_negligible_below;
 *  - legacy: industries/1, which stores no rule: faint under LOW_R2, as before;
 *  - unknown: any other version, or a rule the board does not carry: no greying claim at all.
 */
export type GreyRule = { kind: "flag" } | { kind: "r2"; below: number } | { kind: "legacy" } | { kind: "unknown"; version: string };

export function greyRule(b: IndustryBoard): GreyRule {
  if (b.version === "industries/3") return { kind: "flag" };
  if (b.version === "industries/2" && typeof b.r2_negligible_below === "number" && Number.isFinite(b.r2_negligible_below)) {
    return { kind: "r2", below: b.r2_negligible_below };
  }
  if (b.version === "industries/1") return { kind: "legacy" };
  console.warn(`[industries] no grey rule for board version ${JSON.stringify(b.version)}; its sensitivities are drawn unmarked`);
  return { kind: "unknown", version: String(b.version) };
}

/**
 * One sensitivity's state under the board's rule:
 *  - clear: coloured by sign; grey: under the board's rule (two standard errors on industries/3, the r² threshold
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

export type View = "abs" | "rel";
export interface Query { view: View; sort: ReturnKey | null; window: Window }

/** The page's toggles from the URL; anything unknown is the default. */
export function readQuery(sp: { view?: string; sort?: string; window?: string }): Query {
  return {
    view: sp.view === "rel" ? "rel" : "abs",
    sort: (RETURN_KEYS as readonly string[]).includes(sp.sort ?? "") ? (sp.sort as ReturnKey) : null,
    window: sp.window === "60" ? "w60" : "w250",
  };
}

/** The URL for a change of one toggle, keeping the others. Defaults are left out. */
export function queryHref(q: Query, change: Partial<Query>, hash = ""): string {
  const n = { ...q, ...change };
  const p = new URLSearchParams();
  if (n.view === "rel") p.set("view", "rel");
  if (n.sort) p.set("sort", n.sort);
  if (n.window === "w60") p.set("window", "60");
  const s = p.toString();
  return `/industries${s ? `?${s}` : ""}${hash}`;
}

/** Each group's funds, in the board's order or sorted by one return (largest first, missing last). */
export function grouped(funds: Fund[], q: Query): { group: string; funds: Fund[] }[] {
  const order = [...GROUPS, ...[...new Set(funds.map((f) => f.group))].filter((g) => !(GROUPS as readonly string[]).includes(g))];
  const valueOf = (f: Fund) => (q.view === "rel" ? f.rel_spy : f.ret)[q.sort!];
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
