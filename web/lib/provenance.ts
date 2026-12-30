import type { Completeness, MacroGlance } from "@/lib/types";
import { andList, mediumDate, num } from "@/lib/format";

/*
 * Where some of the day's numbers came from, and what was left out (analyst
 * 7ce60b5). Every field is optional: older packs have none of them and show
 * nothing. Each helper returns one plain sentence, or null.
 */

const str = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v.trim() : null);
const sentence = (s: string) => {
  const t = s[0]!.toUpperCase() + s.slice(1);
  return /[.!?]$/.test(t) ? t : `${t}.`;
};
const whole = (v: unknown): v is number => typeof v === "number" && Number.isInteger(v) && v >= 0;

/** The yields were carried from an earlier day: the run's own note, as one sentence. */
export function curveNoteText(macro: MacroGlance | null | undefined): string | null {
  const note = str(macro?.curve_note);
  return note ? sentence(note) : null;
}

const CURVE_SOURCES: Record<string, string> = {
  treasury: "the Treasury’s daily yield-curve file (CSV)",
  treasury_xml: "the Treasury’s yield-curve XML feed",
  treasury_daily_xml: "the Treasury’s daily yield file (yield.xml)",
  fred: "FRED’s constant-maturity Treasury series",
};

/** Where the run day's yield curve came from; null when the pack doesn't say or names a source we don't know. */
export function curveSourceText(macro: MacroGlance | null | undefined): string | null {
  if (!macro || !("curve_source" in macro)) return null;
  const s = macro.curve_source;
  if (s === null) return "No source had a Treasury yield curve for this day.";
  const name = typeof s === "string" ? CURVE_SOURCES[s] : undefined;
  return name ? `This day’s Treasury yields came from ${name}.` : null;
}

const record = (v: unknown): Record<string, unknown> => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {});

/**
 * Names for held-back tickers: the run's own held_back_names first, then the pack's optional
 * `display.names` (id to plain name), so `named` falls back to the ticker only when neither has one.
 */
export function heldBackNameMap(pack: { held_back_names?: unknown; display?: unknown }): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(record(record(pack.display).names))) if (str(v)) out[k] = v;
  for (const [k, v] of Object.entries(record(pack.held_back_names))) if (str(v)) out[k] = v;
  return out;
}

/** "Hilton (HLT)" when the run stored the company's name, else the ticker. */
export function named(t: string, names: Record<string, unknown> | null | undefined): string {
  const n = str(names?.[t]);
  return n && n !== t ? `${n} (${t})` : t;
}

/**
 * A complete day with a few small stocks that had no close: which, that the
 * brief leaves them out, and what breadth was counted on.
 */
export function heldBackText(c: Completeness | null | undefined, names?: Record<string, unknown> | null): string | null {
  const hb = c?.held_back;
  const tickers = Array.isArray(hb?.names) ? hb.names.filter((t): t is string => !!str(t)) : [];
  if (tickers.length === 0) return null;
  const they = tickers.length === 1 ? "it is" : "they are";
  let out = `No close from the provider for ${andList(tickers.map((t) => named(t, names)))}, so ${they} left out of this day’s brief.`;
  const n = countedOn(c);
  if (n) out += ` Breadth counted on ${num(n.stocks, 0)} of ${num(n.members, 0)} stocks.`;
  return out;
}

/** What breadth was counted on, on a day some stocks had no close; null when it was all of them, or the count is odd. */
export function countedOn(c: Completeness | null | undefined): { stocks: number; members: number } | null {
  const b = c?.held_back?.breadth;
  return b && whole(b.stocks) && whole(b.members) && b.members > 0 && b.stocks < b.members ? { stocks: b.stocks, members: b.members } : null;
}

/** Closes filled in by a second call: provenance only, one sentence per reason. */
export function recoveredText(c: Completeness | null | undefined, names?: Record<string, unknown> | null): string[] {
  const r = c?.recovered;
  if (!r || typeof r !== "object" || Array.isArray(r)) return [];
  const byReason = new Map<string, string[]>();
  for (const [t, why] of Object.entries(r)) {
    const reason = str(why);
    if (!str(t) || !reason) continue;
    byReason.set(reason, [...(byReason.get(reason) ?? []), t]);
  }
  return [...byReason].map(([reason, ts]) => `${andList(ts.sort().map((t) => named(t, names)))}: ${sentence(reason)}`);
}

const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;

/**
 * An earlier day's held-back closes that this run fetched and stored: one
 * sentence per name. The shape ({names: {ticker: day}, reason}) doesn't say
 * when they were added, so neither does the sentence.
 */
export function lateClosesText(c: Completeness | null | undefined): string[] {
  const names = c?.late_closes?.names;
  if (!names || typeof names !== "object" || Array.isArray(names)) return [];
  return Object.entries(names)
    .filter(([t, day]) => !!str(t) && typeof day === "string" && ISO_DAY.test(day))
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([t, day]) => `${t.trim()}: its close for ${mediumDate(day)} arrived a day late and was added.`);
}

/** A real calendar day as YYYY-MM-DD, or null. */
function calendarDay(v: unknown): string | null {
  const s = str(v);
  if (!s || !ISO_DAY.test(s)) return null;
  const d = new Date(`${s}T12:00:00Z`);
  return Number.isFinite(d.getTime()) && d.toISOString().slice(0, 10) === s ? s : null;
}

/**
 * Names whose move on the day came from the provider's end-of-day prices while their price history is being adjusted
 * for a dividend or split (completeness.basis.substituted): provenance only, one sentence per entry, in the pack's
 * order. Built from the entry's ticker, ex_date and shape, never from stored text; `dates` is not read. An entry
 * without a ticker is skipped, and a missing or unreal ex_date drops the date, not the line.
 */
export function substitutedText(c: Completeness | null | undefined, names?: Record<string, unknown> | null): string[] {
  const list = record(c?.basis).substituted;
  if (!Array.isArray(list)) return [];
  const out: string[] = [];
  for (const item of list) {
    const e = record(item);
    const t = str(e.ticker);
    if (!t) continue;
    const day = calendarDay(e.ex_date);
    let line = `${named(t, names)}: this day’s move is taken from the provider’s end-of-day prices, while its longer `
      + `price history is being adjusted for a dividend or split${day ? ` that took effect on ${mediumDate(day)}` : ""}.`;
    if (e.shape === "one_day") line += " Its figures over more than one day are left out for this day, and its move is not ranked against its history.";
    if (!out.includes(line)) out.push(line);
  }
  return out;
}
