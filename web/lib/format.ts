/**
 * The one place numbers become text.
 *
 * Every number on screen comes from the data pack and passes through here, so
 * the same value always reads the same way. Phase 2 reuses this: the model will
 * cite data-pack keys, and these functions render the numbers it cites.
 *
 * Rules:
 *  - Signed quantities always carry a sign, and negatives use the true minus
 *    sign (U+2212), which screen readers announce more reliably than a hyphen.
 *  - Missing values (null, NaN, infinity) render as "n/a".
 *  - Rarity is stated from integer counts of days, never by inverting a
 *    rounded percentage, and never claims more days than were counted.
 */

export const MINUS = "−";
export const NA = "n/a";

type Maybe = number | null | undefined;

const finite = (x: Maybe): x is number => typeof x === "number" && Number.isFinite(x);

const grouped = (digits: number) =>
  new Intl.NumberFormat("en-US", { minimumFractionDigits: digits, maximumFractionDigits: digits });

/** Format a magnitude with grouping, then attach a sign. Never prints negative zero. */
function signed(x: number, digits: number, sign: boolean): string {
  const rounded = Number(x.toFixed(digits));
  const body = grouped(digits).format(Math.abs(rounded));
  if (rounded < 0) return MINUS + body;
  return sign ? `+${body}` : body;
}

/** A plain number, e.g. VIX "24.7" or a count "2,520". Negative values use the true minus. */
export function num(x: Maybe, digits = 1): string {
  return finite(x) ? signed(x, digits, false) : NA;
}

/** A return or other fraction as a percentage: 0.0128 -> "+1.28%". */
export function pct(x: Maybe, opts: { digits?: number; sign?: boolean } = {}): string {
  const { digits = 2, sign = true } = opts;
  return finite(x) ? `${signed(x * 100, digits, sign)}%` : NA;
}

/** A level that is already in percent, e.g. a 10-year yield of 4.25 -> "4.25%". */
export function level(x: Maybe, digits = 2): string {
  return finite(x) ? `${signed(x, digits, false)}%` : NA;
}

/** A change in basis points: 3.2 -> "+3 bp". */
export function bp(x: Maybe): string {
  return finite(x) ? `${signed(x, 0, true)} bp` : NA;
}

/** A robust z-score: 6.66 -> "+6.7". */
export function z(x: Maybe): string {
  return finite(x) ? signed(x, 1, true) : NA;
}

/** A correlation: -0.4575 -> "−0.46". */
export function corr(x: Maybe): string {
  return finite(x) ? signed(x, 2, true) : NA;
}

/** A multiple: 3.9 -> "3.9×". */
export function ratio(x: Maybe, digits = 1): string {
  return finite(x) ? `${signed(x, digits, false)}×` : NA;
}

/**
 * Share of past days a value beats, floored to 0.1% so a near-maximum reads
 * "99.9%", never a rounded-up "100.0%". Only an exact 1 reads "100%".
 */
export function share(p: Maybe): string {
  if (!finite(p)) return NA;
  if (p >= 1) return "100%";
  return `${(Math.floor(p * 1000) / 10).toFixed(1)}%`;
}

/** Round to two significant figures, for "about 1 in N". */
function twoSig(n: number): number {
  if (n < 100) return Math.round(n);
  const mag = 10 ** (Math.floor(Math.log10(n)) - 1);
  return Math.round(n / mag) * mag;
}

export interface RarityInput {
  percentile: Maybe;
  n_history: number;
  n_as_extreme?: number;
  history_since?: string | null;
}

export interface Rarity {
  kind: "largest" | "count" | "unknown";
  /** Prior days at least as extreme. */
  atLeast?: number;
  /** "about 1 in N", N never above n_history. Absent when the move is common. */
  oneIn?: number;
  text: string;
}

/**
 * How rare a move's size was, counted in days.
 *
 * Prefers the analyst's stored integer `n_as_extreme`. Until that field lands
 * it reconstructs the count from the stored (unrounded) percentile: the
 * analyst counts ties as half, so anything below exactly 1 means at least one
 * past day was as large, and the count is never allowed to fall to zero.
 */
export function rarity(r: RarityInput): Rarity {
  const n = r.n_history;
  if (!n || (!finite(r.percentile) && r.n_as_extreme === undefined)) {
    return { kind: "unknown", text: "Rarity not available" };
  }
  let k: number;
  if (typeof r.n_as_extreme === "number") {
    k = r.n_as_extreme;
  } else {
    const p = r.percentile as number;
    k = p >= 1 ? 0 : Math.max(1, Math.round((1 - p) * n));
  }
  const days = num(n, 0);
  const since = r.history_since ? ` (since ${r.history_since.slice(0, 4)})` : "";
  if (k === 0) {
    return { kind: "largest", atLeast: 0, text: `The largest of the ${days} days on record${since}` };
  }
  const base = `As large on ${num(k, 0)} of the past ${days} days`;
  // "1 of N" already is the ratio; past a tenth of days a ratio adds nothing.
  if (k === 1 || k / n > 0.1) return { kind: "count", atLeast: k, text: base };
  const oneIn = Math.min(n, twoSig(n / k));
  return { kind: "count", atLeast: k, oneIn, text: `${base} (about 1 in ${num(oneIn, 0)})` };
}

/** The day's flags against the chance baseline, in words. */
export function flagsVsChance(flags: number, expected: number): string {
  if (!(expected > 0)) return "";
  const r = flags / expected;
  if (r < 0.8) return "fewer than chance alone produces";
  if (r < 1.5) return "about what chance alone produces";
  const times = r >= 10 ? String(Math.round(r)) : String(Number(r.toFixed(1)));
  return `about ${times} times what chance alone produces`;
}

/** "Tuesday, July 16, 2024" from "2024-07-16", read as a calendar date (no time zone shift). */
export function longDate(iso: string): string {
  return new Date(`${iso}T12:00:00Z`).toLocaleDateString("en-US", {
    weekday: "long", year: "numeric", month: "long", day: "numeric", timeZone: "UTC",
  });
}

/** "Tue, Jul 16" for the day list. */
export function shortDate(iso: string): string {
  return new Date(`${iso}T12:00:00Z`).toLocaleDateString("en-US", {
    weekday: "short", month: "short", day: "numeric", timeZone: "UTC",
  });
}

/** "July 2024" for grouping the day list. */
export function monthLabel(iso: string): string {
  return new Date(`${iso}T12:00:00Z`).toLocaleDateString("en-US", {
    month: "long", year: "numeric", timeZone: "UTC",
  });
}

/** Short form of flagsVsChance for the day list: "12×", "2.5×", "about the same", "fewer". */
export function vsChanceShort(flags: number, expected: number): string {
  if (!(expected > 0)) return NA;
  const r = flags / expected;
  if (r < 0.8) return "fewer";
  if (r < 1.5) return "about the same";
  return r >= 10 ? `${Math.round(r)}×` : `${Number(r.toFixed(1))}×`;
}

/** A signed change in the quantity's own units, e.g. VIX +2.2. */
export function delta(x: Maybe, digits = 1): string {
  return finite(x) ? signed(x, digits, true) : NA;
}
