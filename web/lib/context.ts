/**
 * Labels for the context sections. Each mirrors the analyst code named beside
 * it, so the words match how the number was computed.
 */
import type { Num } from "./types";
import { andList, bp, corr, delta, level, mediumDate, num, pct } from "./format";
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
  { key: "spy_ret_1d", label: "S&P 500 (SPY) return on this day", fmt: ret },
  { key: "spy_ret_5d", label: "SPY return over 5 days", fmt: ret },
  { key: "spy_ret_20d", label: "SPY return over 20 days", fmt: ret },
  { key: "spy_dist_200d", label: "SPY distance from its 200-day average", fmt: ret },
  { key: "spy_rvol_20d", label: "SPY volatility over 20 days, annualized", fmt: (x) => pct(x, { digits: 1, sign: false }) },
  { key: "vix_level", label: "VIX level", fmt: (x) => num(x) },
  { key: "vix_chg_1d", label: "VIX change on this day (log change)", fmt: (x) => delta(x, 3) },
  { key: "y10_chg_1d_bp", label: "10-year yield change on this day", fmt: (x) => bp(x), term: { id: "treasury-yield", words: "10-year yield" } },
  { key: "y10_chg_20d_bp", label: "10-year yield change over 20 days", fmt: (x) => bp(x) },
  { key: "curve_2s10s", label: "10-year minus 2-year yield", fmt: (x) => level(x) },
  { key: "curve_chg_20d_bp", label: "Change in that gap over 20 days", fmt: (x) => bp(x) },
  { key: "hy_oas", label: "High-yield credit spread", fmt: (x) => level(x), term: { id: "credit-spread", words: "High-yield credit spread" } },
  { key: "hy_oas_chg_20d_bp", label: "High-yield spread change over 20 days", fmt: (x) => bp(x) },
  { key: "dollar_ret_20d", label: "US dollar return over 20 days", fmt: ret, term: { id: "dollar-index", words: "US dollar" } },
  { key: "oil_ret_20d", label: "Oil return over 20 days", fmt: ret },
  { key: "gold_ret_20d", label: "Gold return over 20 days", fmt: ret },
  { key: "breadth_1d", label: "Share of S&P 500 stocks rising on this day", fmt: share },
  { key: "breadth_10d", label: "Average share rising over 10 days", fmt: share },
  { key: "rsp_spy_20d", label: "Equal-weight minus cap-weight S&P 500, 20 days", fmt: ret },
  { key: "iwm_spy_20d", label: "Small caps minus S&P 500, 20 days", fmt: ret },
  { key: "stock_bond_corr_60d", label: "60-day correlation of SPY and long Treasuries (TLT)", fmt: (x) => corr(x) },
];

/** A change stored as 0 because the day has no value of its own: what the similar days were matched on, said as that. */
export const MATCHED_AS_NONE = "No value for this day; matched as no change";

const obj = (v: unknown): Record<string, unknown> => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
const dayOf = (v: unknown): string | null => (typeof v === "string" && /^\d{4}-\d{2}-\d{2}/.test(v) && !Number.isNaN(Date.parse(v.slice(0, 10))) ? v.slice(0, 10) : null);

/**
 * How a matched measure stands on a day with no VIX close, or no Treasury yield, of its own. features.py carries the
 * last one forward before it takes the difference, so the change reads 0 and the level is an earlier day's. The day's
 * macro block tells: no `vix` value in it, or a yield's date before the day's. Without the block or the date the page can't
 * know, and says nothing. `instead` stands in the number's place, only where that number is 0; `carried` goes beside it.
 * Known limit: a date here is the last STORED value's, and features.py keeps stock-market days only. After a stock
 * holiday with a bond yield, a session with none names the holiday, while its figure is from the session before it.
 */
export function asMatched(key: string, pack: { date?: unknown; features?: unknown; macro_glance?: unknown }): { instead?: string; carried?: string } {
  const value = obj(pack.features)[key];
  const macro = pack.macro_glance;
  const day = dayOf(pack.date);
  if (typeof value !== "number" || !macro || typeof macro !== "object" || !day) return {};
  const m = obj(macro);
  const earlier = (k: string) => { const d = dayOf(m[k]); return d && d < day ? d : null; };
  const noVix = m.vix == null;
  switch (key) {
    case "vix_chg_1d": return noVix && value === 0 ? { instead: MATCHED_AS_NONE } : {};
    case "y10_chg_1d_bp": return earlier("y10_as_of") && value === 0 ? { instead: MATCHED_AS_NONE } : {};
    case "vix_level": return noVix ? { carried: "carried from an earlier day" } : {};
    case "curve_2s10s": {
      // The gap's two yields can be from different days: then each earlier one is named. With one date missing the
      // gap may have come from another series, and nothing is said.
      if (!dayOf(m.y10_as_of) || !dayOf(m.y2_as_of)) return {};
      const [ten, two] = [earlier("y10_as_of"), earlier("y2_as_of")];
      if (ten && ten === two) return { carried: `carried from ${mediumDate(ten)}` };
      const each = [ten && `10-year yield carried from ${mediumDate(ten)}`, two && `2-year yield carried from ${mediumDate(two)}`].filter((x) => typeof x === "string");
      return each.length ? { carried: andList(each) } : {};
    }
    case "hy_oas": { const d = earlier("hy_oas_as_of"); return d ? { carried: `carried from ${mediumDate(d)}` } : {}; }
    default: return {};
  }
}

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
