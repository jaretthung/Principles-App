/**
 * One plain sentence per check result, built only from data-pack values.
 * Mirrors analyst/src/mca/report.py `describe`, with direction stated in words
 * as well as by the sign, so up and down never depend on colour.
 */
import type { Card, CheckResult, EvidenceRelation } from "./types";
import { corr, movedBy, num, pct, pctSign, ratio } from "./format";

const n = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
const s = (v: unknown): string => (typeof v === "string" ? v : "");
/** A released figure as the pack holds it, a number or its text; null when there is none. */
const figure = (v: unknown): string | null => (n(v) !== null ? String(v) : s(v).trim() || null);

export const CHECK_LABELS: Record<string, string> = {
  size: "Size",
  volume: "Volume",
  own_way: "Went its own way",
  broken_pair: "Broken relationship",
  under_surface: "Under the surface",
  fear_gauge: "Fear gauge mismatch",
  streak: "Streaks and extremes",
  data_surprise: "Earnings surprise",
  news_spike: "News spike",
};

/**
 * What a check's history counts, when it is not every trading day. The broken
 * relationship series only has a value when the pair's 60-day correlation is
 * at least 0.3 either way (analyst checks.py pair_break_series), so its 2,520
 * days reach further back than other checks' 2,520.
 */
export const COUNTED_DAYS: Record<string, string> = {
  broken_pair: "days on which the pair had a clear relationship",
};

/** The instrument a card is about, e.g. "JNJ" for "JNJ:200d", "SPY and TLT" for "SPY|TLT". */
export function subjectName(subject: string): string {
  if (subject.includes("|")) return subject.split("|").join(" and ");
  if (subject.startsWith("topic:")) return subject.slice(6);
  if (subject.startsWith("event:") || subject.startsWith("market:")) return subject.split(":")[1] ?? subject;
  return subject.split(":")[0] ?? subject;
}

/** A card's name for print: the analyst's `display`, or, in older packs, one made from the subject id. */
export function cardName(card: { subject: string; display?: string }): string {
  return typeof card.display === "string" && card.display.trim() ? card.display : subjectName(card.subject);
}

const NOT_HERE = "is not in this day’s data.";

/**
 * What happened, in one sentence. `name` is the card's name for print (cardName), when there is a card.
 *
 * A figure the pack does not have: when the sentence is about it, the sentence says it is not there; when it stands
 * beside the main one, the words that need it are left out. Never "n/a" in a sentence, and never a made-up zero.
 */
export function describe(r: CheckResult, name: string = subjectName(r.subject)): string {
  const d = r.detail ?? {};
  switch (r.check) {
    case "size": {
      const v = n(r.value);
      return v === null ? `How much ${name} moved ${NOT_HERE}` : `${name} ${movedBy(v)}.`;
    }
    case "volume": {
      const times = n(d.ratio_to_20d);
      return times === null
        ? `How ${name}’s trading volume compared with its 20-day average ${NOT_HERE}`
        : `${name} traded ${ratio(times)} its 20-day average volume.`;
    }
    case "own_way": {
      const actual = n(d.actual), expected = n(d.expected), residual = n(d.residual), driver = s(d.driver);
      if (actual === null) return `How much ${name} moved ${NOT_HERE}`;
      const moved = `${name} ${movedBy(actual)}`;
      if (!driver || expected === null) return `${moved}.`;
      return `${moved} when its usual link to ${driver} implied ${pct(expected)}${residual === null ? "" : `, leaving ${pct(residual)} beyond it`}.`;
    }
    case "broken_pair": {
      const ra = n(d.return_a), rb = n(d.return_b), rho = n(d.rho_60d), usually = s(d.usually);
      if (!s(d.a) || !s(d.b) || ra === null || rb === null) return `How ${name} moved ${NOT_HERE}`;
      const moved = `${s(d.a)} ${movedBy(ra)} and ${s(d.b)} ${movedBy(rb)}.`;
      if (!usually) return moved;
      return `${moved} They usually move ${usually === "opposite" ? "in opposite directions" : "together"}${rho === null ? "" : ` (60-day correlation ${corr(rho)})`}.`;
    }
    case "under_surface": {
      const m = s(d.measure) || name;
      const spy = n(d.spy_return);
      if ("share_up" in d) {
        const up = n(d.share_up), expected = n(d.expected_share_up);
        if (up === null) return `How many stocks rose ${NOT_HERE}`;
        const rose = `${pct(up, { digits: 0, sign: false })} of stocks rose`;
        if (expected === null || spy === null) return `${rose}.`;
        return `${rose}, against ${pct(expected, { digits: 0, sign: false })} expected for an S&P 500 move of ${pct(spy)}.`;
      }
      const gap = n(d.gap), spread = n(d.spread);
      if (gap !== null) return `${m}: a gap of ${pct(gap)}${spy === null ? "" : ` with the S&P 500 at ${pct(spy)}`}.`;
      if (spread === null) return `${m}: not in this day’s data.`;
      return `${m}: a spread of ${pct(spread, { sign: false })}${s(d.best) && s(d.worst) ? ` between ${s(d.best)} (best) and ${s(d.worst)} (worst)` : ""}.`;
    }
    case "fear_gauge": {
      const change = n(d.vix_change_pct), vix = n(d.vix), spy = n(d.spy_return), expected = n(d.expected_change_pct);
      if (change === null) return `How much the VIX moved ${NOT_HERE}`;
      const moved = `The VIX ${movedBy(change, { digits: 1 })}${vix === null ? "" : ` to ${num(vix)}`}`;
      if (spy === null || expected === null) return `${moved}.`;
      return `${moved}, when an S&P 500 move of ${pct(spy)} usually comes with ${pct(expected, { digits: 1 })}.`;
    }
    case "streak": {
      if (s(d.measure) === "run length") {
        const run = n(d.run);
        if (run === null) return `How many days in a row ${name} moved the same way ${NOT_HERE}`;
        return `${name} has ${run >= 0 ? "risen" : "fallen"} ${num(Math.abs(run), 0)} days in a row.`;
      }
      const dist = n(d.distance);
      if (dist === null) return `How far ${name} is from its 200-day average ${NOT_HERE}`;
      // Above or below as printed, at one place: a distance that prints as 0.0% is "at" the average, with no figure.
      const side = pctSign(dist, 1);
      if (side === 0) return `${name} is at its 200-day average.`;
      return `${name} is ${pct(Math.abs(dist), { digits: 1, sign: false })} ${side < 0 ? "below" : "above"} its 200-day average.`;
    }
    case "data_surprise": {
      // `expected` is the provider's estimate (only company reports carry one), never the stand-in a release is read against.
      const what = s(d.name) || name, actual = figure(d.actual), estimate = figure(d.expected);
      if (actual === null) return `${what}: the actual figure ${NOT_HERE}`;
      return `${what}: actual ${actual}${estimate === null ? "" : ` against the provider’s estimate of ${estimate}`}.`;
    }
    case "news_spike": {
      const share = n(d.share_of_coverage);
      return share === null
        ? `How much of world news was about “${name}” ${NOT_HERE}`
        : `Coverage of “${name}” reached ${pct(share, { digits: 3, sign: false })} of world news.`;
    }
    default:
      return `${name}.`;
  }
}

/** The sessions before the day that an own-way card's usual link is worked out over: driver_fit, analyst/src/mca/config.py:26. A test
 * reads it there. The day does not store it: if it ever changes, days stored before the change still used 60. */
export const DRIVER_FIT_DAYS = 60;

/**
 * What a flag's rarity is of, where that is not the move itself: the open card gives the move's own size above it, and
 * without its name one would be read for the other. Null for the kinds whose sentence already is about the one thing.
 */
export function flagIsOf(r: CheckResult): string | null {
  const d = r.detail ?? {};
  switch (r.check) {
    case "own_way": return `The part beyond its usual link${s(d.driver) ? ` to ${s(d.driver)}` : ""}`;
    case "volume": return "Its trading volume";
    case "streak": return s(d.measure) === "run length" ? "Its run of days" : "Its distance from its 200-day average";
    default: return null;
  }
}

/** Analyst-supplied phrases in the UI's typography: straight apostrophes become ’. */
export function typeset(s: string | undefined): string | undefined {
  return s?.replace(/'/g, "’");
}

/** Checks whose flag is about today's one-day move, so a split or trigger of that move explains it. */
const ABOUT_TODAYS_MOVE = new Set(["size", "own_way"]);

/**
 * Does this evidence explain the flag, or only give context? The analyst says
 * so in `relation`; older packs fall back to the check type.
 */
export function relationOf(card: Card, evidence: { relation?: EvidenceRelation } | null | undefined): EvidenceRelation {
  return evidence?.relation ?? (ABOUT_TODAYS_MOVE.has(card.check) ? "explains_flag" : "context");
}

/** Lowercase slug, the same shape as the analyst's ids: ^[a-z0-9]+(-[a-z0-9]+)*$. */
export function slug(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
}

/**
 * Stable card id: the analyst's `cards[*].id` (e.g. "size-brk-b"). Packs
 * written before that field existed get the same slug of check and subject.
 * Phase 2 cites numbers as {{card:<id>.path}}, never by list position.
 */
export function cardId(c: Card): string {
  return c.id ?? slug(`${c.check}-${c.subject}`);
}

/** The card's anchor on the day page, e.g. #card-size-brk-b. */
export function cardAnchor(c: Card): string {
  return `card-${cardId(c)}`;
}
