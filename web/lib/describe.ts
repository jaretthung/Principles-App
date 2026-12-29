/**
 * One plain sentence per check result, built only from data-pack values.
 * Mirrors analyst/src/mca/report.py `describe`, with direction stated in words
 * as well as by the sign, so up and down never depend on colour.
 */
import type { Card, CheckResult, EvidenceRelation } from "./types";
import { corr, movedBy, num, pct, pctSign, ratio } from "./format";

const n = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
const s = (v: unknown): string => (typeof v === "string" ? v : "");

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

/** What happened, in one sentence. `name` is the card's name for print (cardName), when there is a card. */
export function describe(r: CheckResult, name: string = subjectName(r.subject)): string {
  const d = r.detail ?? {};
  switch (r.check) {
    case "size": {
      const v = n(r.value);
      return `${name} ${movedBy(v)}.`;
    }
    case "volume":
      return n(d.ratio_to_20d) === null
        ? `How ${name}’s trading volume compared with its 20-day average is not in this day’s data.`
        : `${name} traded ${ratio(n(d.ratio_to_20d))} its 20-day average volume.`;
    case "own_way":
      return `${name} ${movedBy(n(d.actual))} when its usual link to ${s(d.driver)} implied ${pct(n(d.expected))}, leaving ${pct(n(d.residual))} unexplained.`;
    case "broken_pair":
      return `${s(d.a)} ${movedBy(n(d.return_a))} and ${s(d.b)} ${movedBy(n(d.return_b))}. They usually move ${s(d.usually) === "opposite" ? "in opposite directions" : "together"} (60-day correlation ${corr(n(d.rho_60d))}).`;
    case "under_surface": {
      const m = s(d.measure) || name;
      if ("share_up" in d)
        return `${pct(n(d.share_up), { digits: 0, sign: false })} of stocks rose, against ${pct(n(d.expected_share_up), { digits: 0, sign: false })} expected for an S&P 500 move of ${pct(n(d.spy_return))}.`;
      if ("gap" in d) return `${m}: a gap of ${pct(n(d.gap))} with the S&P 500 at ${pct(n(d.spy_return))}.`;
      return `${m}: a spread of ${pct(n(d.spread), { sign: false })} between ${s(d.best)} (best) and ${s(d.worst)} (worst).`;
    }
    case "fear_gauge":
      return `The VIX ${movedBy(n(d.vix_change_pct), { digits: 1 })} to ${num(n(d.vix))}, when an S&P 500 move of ${pct(n(d.spy_return))} usually comes with ${pct(n(d.expected_change_pct), { digits: 1 })}.`;
    case "streak": {
      if (s(d.measure) === "run length") {
        const run = n(d.run) ?? 0;
        return `${name} has ${run >= 0 ? "risen" : "fallen"} ${num(Math.abs(run), 0)} days in a row.`;
      }
      const dist = n(d.distance);
      // Above or below as printed, at one place: a distance that prints as 0.0% is "at" the average, with no figure.
      const side = pctSign(dist, 1);
      if (dist !== null && side === 0) return `${name} is at its 200-day average.`;
      return `${name} is ${pct(dist === null ? null : Math.abs(dist), { digits: 1, sign: false })} ${side < 0 ? "below" : "above"} its 200-day average.`;
    }
    case "data_surprise":
      // `expected` is the provider's estimate (only company reports carry one), never the stand-in a release is read against.
      return `${s(d.name) || name}: actual ${String(d.actual ?? "n/a")} against the provider’s estimate of ${String(d.expected ?? "n/a")}.`;
    case "news_spike":
      return `Coverage of “${name}” reached ${pct(n(d.share_of_coverage), { digits: 3, sign: false })} of world news.`;
    default:
      return `${name}.`;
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
