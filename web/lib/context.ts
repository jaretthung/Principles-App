/**
 * Labels for the context sections. Each mirrors the analyst code named beside
 * it, so the words match how the number was computed.
 */
import type { Num } from "./types";
import { bp, corr, delta, level, num, pct } from "./format";
import { entry } from "./glossary";

type Fmt = (x: Num) => string;
const ret: Fmt = (x) => pct(x);
const share: Fmt = (x) => pct(x, { digits: 0, sign: false });

/** analyst/src/mca/stats/features.py FEATURES: the conditions "similar conditions" matches on. */
/**
 * `term`: the glossary entry for a market the label names, and the words of the label it sits on (this module's own
 * words, never a stored name). One per term: the first row that names it.
 */
export const FEATURES: { key: string; label: string; fmt: Fmt; term?: { id: string; words: string } }[] = [
  { key: "spy_ret_1d", label: "S&P 500 (SPY) return today", fmt: ret },
  { key: "spy_ret_5d", label: "SPY return over 5 days", fmt: ret },
  { key: "spy_ret_20d", label: "SPY return over 20 days", fmt: ret },
  { key: "spy_dist_200d", label: "SPY distance from its 200-day average", fmt: ret },
  { key: "spy_rvol_20d", label: "SPY volatility over 20 days, annualized", fmt: (x) => pct(x, { digits: 1, sign: false }) },
  { key: "vix_level", label: "VIX level", fmt: (x) => num(x) },
  { key: "vix_chg_1d", label: "VIX change today (log change)", fmt: (x) => delta(x, 3) },
  { key: "y10_chg_1d_bp", label: "10-year yield change today", fmt: (x) => bp(x), term: { id: "treasury-yield", words: "10-year yield" } },
  { key: "y10_chg_20d_bp", label: "10-year yield change over 20 days", fmt: (x) => bp(x) },
  { key: "curve_2s10s", label: "10-year minus 2-year yield", fmt: (x) => level(x) },
  { key: "curve_chg_20d_bp", label: "Change in that gap over 20 days", fmt: (x) => bp(x) },
  { key: "hy_oas", label: "High-yield credit spread", fmt: (x) => level(x), term: { id: "credit-spread", words: "High-yield credit spread" } },
  { key: "hy_oas_chg_20d_bp", label: "High-yield spread change over 20 days", fmt: (x) => bp(x) },
  { key: "dollar_ret_20d", label: "US dollar return over 20 days", fmt: ret, term: { id: "dollar-index", words: "US dollar" } },
  { key: "oil_ret_20d", label: "Oil return over 20 days", fmt: ret },
  { key: "gold_ret_20d", label: "Gold return over 20 days", fmt: ret },
  { key: "breadth_1d", label: "Share of S&P 500 stocks rising today", fmt: share },
  { key: "breadth_10d", label: "Average share rising over 10 days", fmt: share },
  { key: "rsp_spy_20d", label: "Equal-weight minus cap-weight S&P 500, 20 days", fmt: ret },
  { key: "iwm_spy_20d", label: "Small caps minus S&P 500, 20 days", fmt: ret },
  { key: "stock_bond_corr_60d", label: "60-day correlation of SPY and long Treasuries (TLT)", fmt: (x) => corr(x) },
];

/** What each check looks for, in one plain sentence (analyst/src/mca/stats/checks.py). */
export const CHECK_HELP: Record<string, string> = {
  size: "A price move far bigger than usual for that ticker, up or down.",
  volume: "Trading volume far above its own 20-day average.",
  own_way: "A move that the ticker’s usual driver (its sector fund, or the S&P 500) does not explain.",
  broken_pair: "Two assets that usually move together, or in opposite directions, broke the pattern.",
  under_surface: "On a calm day for the index, the stocks inside it were not calm: breadth, the equal-weight gap or the sector spread.",
  fear_gauge: "The VIX moved differently from what the S&P 500’s move usually brings.",
  streak: "An unusually long run of up or down days, or an unusual distance from the 200-day average.",
  data_surprise: entry("earnings-surprise").short,
  news_spike: "A sudden jump in news coverage of a topic.",
};

/** "1 in 100" from a check's expected flags per test, e.g. 1.06 expected over 106 tests. */
export function falseAlarmRate(expected: number, tests: number): string | null {
  if (!(tests > 0) || !(expected > 0)) return null;
  return `1 in ${num(Math.round(tests / expected), 0)}`;
}

/** A label in parts, with its term's words marked, for a page to put the Term on; the plain label when it has none. */
export function labelParts(f: { label: string; term?: { id: string; words: string } }): [string, { id: string; words: string } | null, string] {
  const at = f.term ? f.label.indexOf(f.term.words) : -1;
  if (!f.term || at < 0) return [f.label, null, ""];
  return [f.label.slice(0, at), f.term, f.label.slice(at + f.term.words.length)];
}
