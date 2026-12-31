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
 *    A value that prints as zero carries none: a sign claims a direction.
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

/** A value as it prints at this precision: the one rounding rule the text and every direction mark share. */
const roundedAt = (x: number, digits: number) => Number(x.toFixed(digits));

/**
 * Which way a figure points as printed at this precision: −1, 0 or 1. A colour, an arrow or an up/down mark beside
 * a figure keys on this, never on the raw value, so a figure that prints as zero ("0.00") gets the neutral mark, and
 * the mark and the text can never disagree at a half-way value. Missing values are 0.
 */
export function printedSign(x: Maybe, digits: number): -1 | 0 | 1 {
  if (!finite(x)) return 0;
  const r = roundedAt(x, digits);
  return r < 0 ? -1 : r > 0 ? 1 : 0;
}

/** printedSign for a fraction pct() prints as a percentage at this precision (2 places by default). */
export const pctSign = (x: Maybe, digits = 2): -1 | 0 | 1 => printedSign(finite(x) ? x * 100 : x, digits);

/**
 * Format a magnitude with grouping, then attach a sign. Never prints negative zero, and never signs a zero: a sign
 * claims a direction, so a value that prints as zero at this precision prints unsigned, from either side.
 */
function signed(x: number, digits: number, sign: boolean): string {
  const rounded = roundedAt(x, digits);
  const body = grouped(digits).format(Math.abs(rounded));
  if (rounded < 0) return MINUS + body;
  return sign && rounded !== 0 ? `+${body}` : body;
}

/**
 * A number with at most `digits` decimals, trailing zeros dropped: "0.4", "178.3", "203,510". Unsigned unless it
 * prints negative, with the same rounding as every other figure here: −0.001 at two places is "0", never "−0".
 */
export function upTo(x: Maybe, digits: number): string {
  if (!finite(x)) return NA;
  const rounded = roundedAt(x, digits);
  const body = Math.abs(rounded).toLocaleString("en-US", { maximumFractionDigits: digits });
  return rounded < 0 ? MINUS + body : body;
}

/** Dollars and cents: "$1.10", "−$0.20". A figure that prints as zero is "$0.00", never "−$0.00". */
export function dollars(x: Maybe, digits = 2): string {
  if (!finite(x)) return NA;
  const s = signed(x, digits, false);
  return s.startsWith(MINUS) ? `${MINUS}$${s.slice(MINUS.length)}` : `$${s}`;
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

/**
 * A move with a direction verb: "rose 4.01%", "fell 4.01%". The verb carries
 * the direction, so the number is the magnitude; "fell −4.01%" would read as a
 * double negative. A move that rounds to zero "was unchanged". Missing: "moved n/a".
 */
export function movedBy(x: Maybe, opts: { digits?: number; up?: string; down?: string } = {}): string {
  const { digits = 2, up = "rose", down = "fell" } = opts;
  if (!finite(x)) return `moved ${NA}`;
  const dir = pctSign(x, digits);
  if (dir === 0) return "was unchanged";
  return `${dir > 0 ? up : down} ${pct(Math.abs(x), { digits, sign: false })}`;
}

/** A level that is already in percent, e.g. a 10-year yield of 4.25 -> "4.25%". */
export function level(x: Maybe, digits = 2): string {
  return finite(x) ? `${signed(x, digits, false)}%` : NA;
}

/** A change in basis points: 3.2 -> "+3 bp". */
export function bp(x: Maybe, digits = 0): string {
  return finite(x) ? `${signed(x, digits, true)} bp` : NA;
}

/** A fraction shown in basis points: an index contribution of -0.00801 -> "−80.1 bp". */
export function bpOfFraction(x: Maybe, digits = 1): string {
  return finite(x) ? bp(x * 1e4, digits) : NA;
}

/** The two ends of a range of returns, after "between": "−3.75% and +6.41%". */
export function pctRange(lo: Maybe, hi: Maybe): string {
  return finite(lo) && finite(hi) ? `${pct(lo)} and ${pct(hi)}` : NA;
}

/**
 * How often a group of days rose. Small groups read as a count ("rose on 8 of
 * 17"), because a percentage of 17 days overstates precision; large groups
 * read as a share ("rose on 52% of days").
 */
export function roseOn(shareUp: Maybe, n: number): string {
  if (!finite(shareUp) || !(n > 0)) return NA;
  if (n < 100) return `rose on ${num(Math.round(shareUp * n), 0)} of ${num(n, 0)}`;
  return `rose on ${pct(shareUp, { digits: 0, sign: false })} of days`;
}

/**
 * The table form of rarity: prior days at least as extreme. A bare count when
 * the row's history matches the table's (the footnote states it), otherwise
 * "k of n". Falls back to the floored share when the count is absent.
 */
export function asExtremeCell(
  r: { percentile: Maybe; n_history?: number; n_as_extreme?: number },
  tableN?: number,
): string {
  if (typeof r.n_as_extreme === "number" && r.n_history) {
    const k = num(r.n_as_extreme, 0);
    return r.n_history === tableN ? k : `${k} of ${num(r.n_history, 0)}`;
  }
  return finite(r.percentile) ? `bigger than ${share(r.percentile)}` : NA;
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
  /**
   * What the counted days were, when not every trading day: "days on which the
   * pair had a clear relationship". Defaults to "days".
   */
  daysNoun?: string;
  /** The sentence stands under a badge that gives the ratio already ("About 1 in 840 days"), so it leaves it out. */
  badged?: boolean;
}

export interface Rarity {
  kind: "record" | "count" | "share" | "unknown";
  /** Prior days at least as extreme (stored by the analyst). */
  atLeast?: number;
  /** "about 1 in N", N never above n_history. Absent when the move is common. */
  oneIn?: number;
  text: string;
}

/**
 * How rare a measurement was, counted in days. "As extreme", not "as large",
 * because some checks flag unusually low values (the analyst's report agrees).
 *
 * Uses the analyst's stored integer `n_as_extreme` (prior days at least as
 * extreme, ties counted whole). Packs written before that field existed fall
 * back to the stored percentile, shown as a share and floored, so nothing is
 * worked back from a percentage and nothing is called the record unless it is.
 */
export function rarity(r: RarityInput): Rarity {
  const n = r.n_history;
  const noun = r.daysNoun ?? "days";
  const days = n ? num(n, 0) : "";
  const since = r.history_since ? ` (since ${r.history_since.slice(0, 4)})` : "";
  if (n && typeof r.n_as_extreme === "number") {
    const k = r.n_as_extreme;
    if (k === 0) {
      return { kind: "record", atLeast: 0, text: `The most extreme of the ${days} ${noun === "days" ? "days on record" : noun}${since}` };
    }
    const base = `As extreme on ${num(k, 0)} of the past ${days} ${noun}`;
    // "1 of N" already is the ratio; past a tenth of days a ratio adds nothing.
    if (k === 1 || k / n > 0.1) return { kind: "count", atLeast: k, text: `${base}${since}` };
    const oneIn = Math.min(n, twoSig(n / k));
    const sinceYear = r.history_since ? `, since ${r.history_since.slice(0, 4)}` : "";
    const span = r.badged ? since : ` (about 1 in ${num(oneIn, 0)}${sinceYear})`;
    return { kind: "count", atLeast: k, oneIn, text: `${base}${span}` };
  }
  if (n && finite(r.percentile)) {
    if (r.percentile >= 1) {
      return { kind: "record", text: `The most extreme of the ${days} ${noun === "days" ? "days on record" : noun}${since}` };
    }
    return { kind: "share", text: `Bigger than ${share(r.percentile)} of the past ${days} ${noun}${since}` };
  }
  return { kind: "unknown", text: "Rarity not available" };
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

/** The history most rows of a rarity table share, so cells can be bare counts. */
export function commonHistory(rows: { n_history?: number; history_since?: string | null }[]): { n?: number; since?: string } {
  const counts = new Map<number, number>();
  for (const r of rows) if (r.n_history) counts.set(r.n_history, (counts.get(r.n_history) ?? 0) + 1);
  let n: number | undefined;
  for (const [k, c] of counts) if (n === undefined || c > (counts.get(n) ?? 0)) n = k;
  const since = rows.find((r) => r.n_history === n && r.history_since)?.history_since ?? undefined;
  return { n, since: since ?? undefined };
}

/** The footnote under a rarity table, matching asExtremeCell. */
export function asExtremeNote(n?: number, since?: string): string {
  if (!n) return "“Bigger than” is the share of past days with a smaller move, up or down.";
  const from = since ? ` (since ${since.slice(0, 4)})` : "";
  return `Days as extreme: of the past ${num(n, 0)} trading days${from}, how many moved at least as far, up or down. 0 means none did.`;
}

/** "Oct 29, 2024" for lists of past days. */
export function mediumDate(iso: string): string {
  return new Date(`${iso.slice(0, 10)}T12:00:00Z`).toLocaleDateString("en-US", {
    month: "short", day: "numeric", year: "numeric", timeZone: "UTC",
  });
}

/** "Dec 13" for a date inside a short window, where the year is plain. */
export function monthDay(iso: string): string {
  return new Date(`${iso.slice(0, 10)}T12:00:00Z`).toLocaleDateString("en-US", {
    month: "short", day: "numeric", timeZone: "UTC",
  });
}

/** A day named on another day's page: "Nov 23", with its year where that is not the page's: "Dec 31, 2025". */
export function dayBeside(iso: string, page: string): string {
  return iso.slice(0, 4) === page.slice(0, 4) ? monthDay(iso) : mediumDate(iso);
}

/**
 * When something came out, on another day's page: with its day where that is before the page's ("after the close on
 * Nov 23"), or "after the close" would read as this day's. A later day is left unsaid.
 */
export function whenBeside(when: string | null, date: string | null | undefined, page: string): string {
  const day = /^\d{4}-\d{2}-\d{2}/.exec(date ?? "")?.[0];
  if (!day || day >= page.slice(0, 10)) return when ?? "time not given";
  return when ? `${when} on ${dayBeside(day, page)}` : `${dayBeside(day, page)}, time not given`;
}

/** "a", "a and b", "a, b and c". */
export function andList(items: string[]): string {
  if (items.length <= 1) return items.join("");
  return `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`;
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

/** A signed change in the quantity's own units, e.g. VIX +2.2; a change that prints as zero is "0.0", unsigned. */
export function delta(x: Maybe, digits = 1): string {
  return finite(x) ? signed(x, digits, true) : NA;
}
