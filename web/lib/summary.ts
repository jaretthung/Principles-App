/**
 * The closed card: one line a reader can scan, made from numbers and text the
 * page already shows when the card is open. Nothing here is a new statistic.
 */
import type { Card, CheckResult } from "./types";
import { num, pct, type Rarity } from "./format";
import { isCitation, type Segment, type WrittenCard } from "./written";

const n = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
const s = (v: unknown): string => (typeof v === "string" ? v : "");

/** The flagged move as a short figure: "−8.42%", "4.2× usual volume". Null when the check has no one figure. */
export function moveText(lead: CheckResult): string | null {
  const d = lead.detail ?? {};
  switch (lead.check) {
    case "size":
      return n(lead.value) === null ? null : pct(n(lead.value));
    case "own_way":
      return n(d.actual) === null ? null : pct(n(d.actual));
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
    default:
      return null;
  }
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
 * A code-only cause candidate (the analyst's per-card `cause_candidates`,
 * schema pending). Read defensively: only a non-empty text is shown, as text.
 */
export function candidateText(card: Card): string | null {
  const list = (card as Card & { cause_candidates?: unknown }).cause_candidates;
  if (!Array.isArray(list) || list.length === 0) return null;
  const c = list[0];
  if (typeof c === "string") return c.trim() || null;
  if (c && typeof c === "object") {
    for (const k of ["text", "headline", "title", "summary"]) {
      const v = (c as Record<string, unknown>)[k];
      if (typeof v === "string" && v.trim()) return v.trim();
    }
  }
  return null;
}

export type CauseLine =
  | { kind: "reported"; label: string; segs: Segment[] }
  | { kind: "reading"; label: string; segs: Segment[] }
  | { kind: "candidate"; label: string; text: string }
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
 */
export function causeLine(card: Card, written?: WrittenCard, withheld = false): CauseLine {
  if (written && written.reported.length > 0) {
    return { kind: "reported", label: "Reported", segs: withoutCitations(written.reported) };
  }
  if (written && written.reading.length > 0) {
    return { kind: "reading", label: written.reading_label, segs: withoutCitations(written.reading) };
  }
  const cand = candidateText(card);
  if (cand) return { kind: "candidate", label: CANDIDATE_LABEL, text: cand };
  if (written) return { kind: "none", label: written.basis_text || "No cause found" };
  return { kind: "none", label: withheld ? "Explanation held back" : "No explanation yet" };
}
