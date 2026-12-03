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

export interface Sens { beta: number | null; r2: number | null; n: number; too_few?: boolean }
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
}
export type BoardMissing = { ticker: string; reason: string } | { ratio: string; reason: string } | { driver: string; reason: string };

export const RETURN_HEAD: Record<ReturnKey, string> = { d1: "1 day", d5: "5 days", d20: "20 days", ytd: "Year to date" };
export const WINDOW_TEXT: Record<Window, string> = { w250: "Past year (250 sessions)", w60: "Past 60 sessions" };
/** Low r²: the driver explains under 5% of the fund's daily moves. Shown faint, never hidden. */
export const LOW_R2 = 0.05;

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

/** A return, or a return against the S&P 500, in the unit the board gives for it. */
export const retText = (x: number | null | undefined, view: View, units: Record<string, string | undefined>) =>
  withUnit(x, view === "rel" ? units.rel_spy : units.ret);

/** A beta, signed: "+2.51". */
export const betaText = (b: number | null | undefined) => (typeof b === "number" && Number.isFinite(b) ? delta(b, 2) : "n/a");

/** One sensitivity cell in words, for a screen reader and for the cell's own title. */
export function sensWords(s: Sens | undefined, unit: string): string {
  if (!s) return "Not computed.";
  if (s.too_few || typeof s.beta !== "number") return `Too few days (n = ${num(s.n, 0)}).`;
  return `${betaText(s.beta)} ${unit}; r² ${num(s.r2, 2)}; ${num(s.n, 0)} days.`;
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
  typeof r.pctile_1y === "number" ? `${ordinal(r.pctile_1y)} percentile of the past year` : "Less than a year of data, so no percentile.";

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
