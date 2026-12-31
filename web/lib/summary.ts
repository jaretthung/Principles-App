/**
 * The closed card: one line a reader can scan, made from numbers and text the
 * page already shows when the card is open. Nothing here is a new statistic.
 */
import type { CandidateItem, Card, CardCandidates, CheckResult } from "./types";
import { dollars, mediumDate, monthDay, num, pct, rarity, type Rarity } from "./format";
import { withUnits } from "./events";
import { isCitation, type Segment, type WrittenCard } from "./written";

const n = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
const s = (v: unknown): string => (typeof v === "string" ? v : "");

/** The flagged move as a short figure: "−8.42%", "4.2× usual volume". Null when the check has no one figure. */
export function moveText(lead: CheckResult): string | null {
  const d = lead.detail ?? {};
  switch (lead.check) {
    case "size":
      return n(lead.value) === null ? null : pct(n(lead.value));
    // What its usual link leaves over: the number the check rates (check_own_way, analyst/src/mca/stats/checks.py), so
    // the one its rarity is about. The whole move is in the card's sentence, with this figure in the same digits.
    case "own_way":
      return n(d.residual) === null ? (n(d.actual) === null ? null : pct(n(d.actual))) : `${pct(n(d.residual))} vs its usual link`;
    case "volume": {
      const r = n(d.ratio_to_20d);
      return r === null ? null : `${num(r, 1)}× usual volume`;
    }
    case "broken_pair": {
      const a = n(d.return_a), b = n(d.return_b);
      if (a === null || b === null) return null;
      return `${s(d.a)} ${pct(a)}, ${s(d.b)} ${pct(b)}`;
    }
    case "streak": {
      if (s(d.measure) === "run length") {
        const run = n(d.run);
        return run === null ? null : `${num(Math.abs(run), 0)} days ${run >= 0 ? "up" : "down"}`;
      }
      const dist = n(d.distance);
      return dist === null ? null : `${pct(dist, { digits: 1 })} vs 200-day`;
    }
    case "fear_gauge": {
      const c = n(d.vix_change_pct);
      return c === null ? null : `VIX ${pct(c, { digits: 1 })}`;
    }
    case "under_surface":
      if (n(d.share_up) !== null) return `${pct(n(d.share_up), { digits: 0, sign: false })} of stocks up`;
      if (n(d.gap) !== null) return `gap ${pct(n(d.gap))}`;
      if (n(d.spread) !== null) return `spread ${pct(n(d.spread), { sign: false })}`;
      return null;
    case "news_spike":
      return n(d.share_of_coverage) === null ? null : `${pct(n(d.share_of_coverage), { digits: 3, sign: false })} of news`;
    case "data_surprise":
      return surpriseText(d);
    default:
      return null;
  }
}

/**
 * A results card's figure: what came out against the provider's estimate, "EPS $2.10 vs estimate $1.95", from the
 * pack's own actual, expected and unit. Without an estimate (a release carries none; describe.ts says the same),
 * the actual alone; without an actual, no figure. Never "n/a".
 */
function surpriseText(d: Record<string, unknown>): string | null {
  const actual = n(d.actual);
  if (actual === null) return null;
  const expected = n(d.expected);
  const unit = s(d.unit).trim();
  const eps = unit === "EPS";
  const fig = (v: number) => (eps ? dollars(v) : withUnits(v, unit || null));
  const head = eps ? `EPS ${fig(actual)}` : fig(actual);
  return expected === null ? head : `${head} vs estimate ${fig(expected)}`;
}

/**
 * The rarity line, short enough for a badge. The full sentence (with the
 * history it counts against) stays in the open card.
 */
export function rarityBadge(r: Rarity, nHistory?: number): string | null {
  switch (r.kind) {
    case "record":
      return "Rarest on record";
    case "count":
      if (r.oneIn) return `About 1 in ${num(r.oneIn, 0)} days`;
      return nHistory ? `${num(r.atLeast ?? 0, 0)} of ${num(nHistory, 0)} days` : null;
    case "share": {
      const m = /Bigger than ([\d.]+%)/.exec(r.text);
      return m ? `Bigger than ${m[1]} of days` : null;
    }
    default:
      return null;
  }
}

/** The fixed label for a code-only cause candidate. Never reworded as a cause. */
export const CANDIDATE_LABEL = "Same-day candidate, not confirmed";

/**
 * The candidates a card carries, read defensively: null for older packs and
 * any other shape; a list (perhaps empty) when the pack looked and says so.
 */
export function candidatesOf(card: Card): { items: CandidateItem[]; more: number; failed: boolean; peers: string | null } | null {
  const c = (card as { cause_candidates?: unknown }).cause_candidates;
  if (!c || typeof c !== "object" || !Array.isArray((c as CardCandidates).items)) return null;
  const cc = c as CardCandidates;
  const items = cc.items.filter((i) => i && typeof i === "object" && candidateSentence(i) !== null);
  return {
    items,
    more: typeof cc.more === "number" && cc.more > 0 ? cc.more : 0,
    failed: failed(cc),
    peers: peersText(cc),
  };
}

/** A step of the night that failed is stored with no items and its error: nothing was looked at, so nothing was found out. */
export const failed = (step: { error?: unknown }): boolean => typeof step.error === "string" && step.error !== "";

export const CANDIDATES_FAILED = "The search for other events and moves did not finish for this day. None listed does not mean there were none.";
export const PAST_CASES_FAILED = "The search for similar past days did not finish for this day. None shown does not mean there were none.";

/**
 * Which other companies were looked at, and for what, from the stored fields alone (analyst candidates.py peers()):
 * a stock's are S&P 500 members of its industry, or of its sector where no industry is stored, without those grouped
 * on its own card or held back that day (so never "the others"); a sector
 * or industry fund's are the largest members of what it stands for. Null when none were looked at.
 */
export function peersText(c: Pick<CardCandidates, "peers" | "peers_by" | "peer_group">): string | null {
  const n = c.peers, group = typeof c.peer_group === "string" ? c.peer_group.trim() : "";
  if (typeof n !== "number" || !Number.isInteger(n) || n < 1 || !group) return null;
  const members = n === 1 ? "S&P 500 member" : "S&P 500 members";
  const sought = `for ${n === 1 ? "an event of its own" : "events of their own"} or a move among the day’s rarest`;
  if (c.peers_by === "industry" || c.peers_by === "sector") {
    return `Also looked at ${n === 1 ? "one" : num(n, 0)} other ${members} in ${group}, ${sought}.`;
  }
  if (c.peers_by === "fund_industry" || c.peers_by === "fund_sector") {
    return `Also looked at the ${n === 1 ? "" : `${num(n, 0)} `}largest ${members} in ${group}, ${sought}. `
      + `${n === 1 ? "It stands" : "They stand"} in for the fund’s own holdings, which aren’t stored.`;
  }
  return null;
}

/** How the page writes a ticker (lib/names.ts, namedOn), and the day it is about, whose year goes without saying. */
export interface CandidateWords { named: (ticker: string) => string; date: string }

const isEvent = (i: CandidateItem) => i.kind === "own_event" || i.kind === "peer_event" || i.kind === "release";

/** What happened, what only moved, and what this page does not know the kind of: the last is called neither. */
export function byKind(items: CandidateItem[]): { events: CandidateItem[]; moves: CandidateItem[]; others: CandidateItem[] } {
  return {
    events: items.filter(isEvent),
    moves: items.filter((i) => i.kind === "peer_move"),
    others: items.filter((i) => !isEvent(i) && i.kind !== "peer_move"),
  };
}

/** Whether the pack has a time for the event: a clock time, before the open or after the close (analyst brief/cause.py resolve). */
export const timeKnown = (i: Pick<CandidateItem, "time_et">): boolean =>
  typeof i.time_et === "string" && /^(\d{1,2}:\d{2}|bmo|amc)$/i.test(i.time_et.trim());

/** The stored words for when, their date as the page writes dates. Everything else in them stays, the time of day above all. */
function whenText(i: CandidateItem, day?: string): string | null {
  const when = typeof i.when === "string" && i.when.trim() ? i.when.trim() : null;
  if (!when || !day || typeof i.date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(i.date)) return when;
  return when.replace(i.date, i.date.slice(0, 4) === day.slice(0, 4) ? monthDay(i.date) : mediumDate(i.date));
}

/**
 * One candidate as plain words: what and when, and for a peer, its move and
 * how rare that was. Says nothing about one thing producing another. `brief`
 * is for the closed line, which has room for two or three lines: an event by
 * its name and time, a move by how far. The rest is the open card's list's.
 */
export function candidateSentence(i: CandidateItem, words?: CandidateWords, brief = false): string | null {
  const name = typeof i.name === "string" && i.name.trim() ? i.name.trim() : null;
  const when = whenText(i, words?.date);
  const event = name ? (when ? `${name}, ${when}` : name) : null;
  const ret = typeof i.return === "number" && Number.isFinite(i.return) ? i.return : null;
  const peer = i.ticker && ret !== null ? `${words?.named(i.ticker) ?? i.ticker} ${pct(ret)} that day` : null;
  const rare = !brief && peer && typeof i.n_history === "number" && i.n_history > 0 && typeof i.n_as_extreme === "number"
    ? rareText({ percentile: i.percentile ?? null, n_history: i.n_history, n_as_extreme: i.n_as_extreme })
    : null;
  const peerPart = peer ? (rare ? `${peer}, ${rare}` : peer) : null;
  switch (i.kind) {
    case "own_event":
    case "release":
      return event;
    case "peer_event":
      return event ? (peerPart && !brief ? `${event}. ${peerPart}` : event) : null;
    case "peer_move": {
      if (!peerPart || brief) return peerPart;
      const group = typeof i.group === "string" && i.group ? ` (${i.group})` : "";
      return `${peerPart}; among the day’s rarest S&P 500 moves${group}`;
    }
    default:
      return event ?? peerPart;
  }
}

/** How rare a peer's move was. The record is the peer's own, so the words say whose. */
function rareText(r: { percentile: number | null; n_history: number; n_as_extreme: number }): string {
  const found = rarity(r);
  return found.kind === "record" ? `its rarest on record, out of ${num(r.n_history, 0)} days` : lowerFirst(found.text);
}

const lowerFirst = (s: string) => s.charAt(0).toLowerCase() + s.slice(1);

/** The first candidate, for the closed tile's cause line. */
export function candidateText(card: Card, words?: CandidateWords): string | null {
  const first = candidatesOf(card)?.items[0];
  return first ? candidateSentence(first, words, true) : null;
}

export type CauseLine =
  | { kind: "reported"; label: string; segs: Segment[] }
  | { kind: "reading"; label: string; segs: Segment[] }
  /** `event`: something that happened, by the item's stored kind. Its line is drawn whole: cut, it would lose the time of day. */
  | { kind: "candidate"; label: string; text: string; event: boolean }
  /** Code wrote the brief: a sentence saying so (lib/written.ts noCause), under no label that says somebody read or looked. */
  | { kind: "by_code"; text: string }
  | { kind: "none"; label: string };

/** Segments without their citation marks: the closed line is a pointer, the open card cites. */
export function withoutCitations(segs: Segment[]): Segment[] {
  const kept = segs.filter((x) => !isCitation(x));
  // "the cited cause [1]." loses its mark, not its full stop: no space left before punctuation.
  return kept.map((x, i) => {
    const next = kept[i + 1];
    const plain = x.format === undefined && !Array.isArray(x.facts);
    return plain && next && /^[.,;:!?)]/.test(next.text) ? { ...x, text: x.text.replace(/\s+$/, "") } : x;
  });
}

/**
 * The cause line of a closed card. In order: the written brief's reported
 * cause; its reading, under its own label; a code-only candidate, under the
 * fixed label; the brief's own "no cause found"; else "No explanation yet".
 * A brief written by code has no cause to tell, and its line (`noCause`) says that alone.
 */
export function causeLine(card: Card, written?: WrittenCard, withheld = false, noCause: string | null = null, words?: CandidateWords): CauseLine {
  if (written && noCause) return { kind: "by_code", text: noCause };
  if (written && written.reported.length > 0) {
    return { kind: "reported", label: "Reported", segs: withoutCitations(written.reported) };
  }
  if (written && written.reading.length > 0) {
    return { kind: "reading", label: written.reading_label, segs: withoutCitations(written.reading) };
  }
  const cand = candidateText(card, words);
  if (cand) return { kind: "candidate", label: CANDIDATE_LABEL, text: cand, event: isEvent(candidatesOf(card)!.items[0]!) };
  if (written) return { kind: "none", label: written.basis_text || "No cause found" };
  return { kind: "none", label: withheld ? "Explanation held back" : "No explanation yet" };
}

/** Written segments as plain text, citation marks removed: for a tile, whose only link is its name. */
export function plainText(segs: Segment[]): string {
  return withoutCitations(segs).map((s) => s.text).join("");
}
