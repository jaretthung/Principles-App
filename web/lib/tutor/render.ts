/**
 * A tutor answer's text to a small, safe structure the page prints as React text. No HTML, no markdown library, no
 * URL is ever turned into a link (planner P3). The only links are the app's own:
 *   [[day:YYYY-MM-DD]]   [[principle:ID]]   [[fund:TICKER]]
 * each through entities.hrefFor, and only when its value has the right shape; otherwise its value is plain text.
 * Paragraphs are separated by blank lines; a run of lines starting "- " is a list, "1. " a numbered list.
 *
 * Figure marks are ranges of the raw answer text (from the figure check). They survive parsing because every text
 * segment keeps its offset in the raw text.
 */
import { hrefFor, isIsoDate, isTicker, type Entity } from "../entities";

export type FigureState = "yours" | "unsourced";

export interface Mark {
  start: number;
  end: number;
  state: FigureState;
}

export type Inline =
  | { kind: "text"; text: string; at: number }
  | { kind: "mark"; text: string; at: number; state: FigureState }
  | { kind: "link"; text: string; href: string; entity: Entity };

export type Block = { kind: "p"; parts: Inline[] } | { kind: "ul" | "ol"; items: Inline[][] };

const TOKEN = /\[\[(day|principle|fund):([^\]\n]{1,80})\]\]/g;
export const isPrincipleId = (s: string) => /^[a-z0-9][a-z0-9_]{0,63}$/.test(s);

function entityOf(kind: string, value: string): Entity | null {
  if (kind === "day" && isIsoDate(value)) return { kind: "day", date: value };
  if (kind === "fund" && isTicker(value)) return { kind: "fund", ticker: value };
  if (kind === "principle" && isPrincipleId(value)) return { kind: "principle", id: value };
  return null;
}

/** Splits [start, end) of the raw text into text and marked parts. */
function textParts(raw: string, start: number, end: number, marks: readonly Mark[]): Inline[] {
  const out: Inline[] = [];
  let at = start;
  for (const m of marks) {
    if (m.end <= at || m.start >= end) continue;
    const s = Math.max(m.start, at);
    const e = Math.min(m.end, end);
    if (s > at) out.push({ kind: "text", text: raw.slice(at, s), at });
    out.push({ kind: "mark", text: raw.slice(s, e), at: s, state: m.state });
    at = e;
  }
  if (at < end) out.push({ kind: "text", text: raw.slice(at, end), at });
  return out;
}

/** One line's (or paragraph's) inline parts, between raw offsets start and end. */
function inline(raw: string, start: number, end: number, marks: readonly Mark[], labels: Labels): Inline[] {
  const out: Inline[] = [];
  let at = start;
  const slice = raw.slice(start, end);
  for (const m of slice.matchAll(TOKEN)) {
    const s = start + (m.index ?? 0);
    const e = s + m[0].length;
    if (s > at) out.push(...textParts(raw, at, s, marks));
    const [, kind = "", value = ""] = m;
    const entity = entityOf(kind, value);
    if (entity) out.push({ kind: "link", text: labelOf(entity, labels), href: hrefFor(entity), entity });
    else out.push({ kind: "text", text: value, at: s });
    at = e;
  }
  if (at < end) out.push(...textParts(raw, at, end, marks));
  return out;
}

export interface Labels {
  /** A principle's title by id, from the principles the page already read. */
  principle?: (id: string) => string | undefined;
  /** A date as the page prints one. */
  day?: (iso: string) => string;
}

function labelOf(e: Entity, labels: Labels): string {
  switch (e.kind) {
    case "day":
      return labels.day ? labels.day(e.date) : e.date;
    case "fund":
      return e.ticker;
    case "principle":
      return labels.principle?.(e.id) ?? e.id.replace(/_/g, " ");
    case "driver":
      return e.id;
  }
}

/** Parses an answer. `marks` must not overlap; they are sorted here. */
export function parseAnswer(raw: string, marks: readonly Mark[] = [], labels: Labels = {}): Block[] {
  const sorted = [...marks].sort((a, b) => a.start - b.start);
  const blocks: Block[] = [];
  const lines: { start: number; end: number }[] = [];
  for (let at = 0; at <= raw.length; ) {
    const nl = raw.indexOf("\n", at);
    const end = nl === -1 ? raw.length : nl;
    lines.push({ start: at, end });
    if (nl === -1) break;
    at = nl + 1;
  }

  let para: { start: number; end: number }[] = [];
  let list: { kind: "ul" | "ol"; items: Inline[][] } | null = null;
  const flushPara = () => {
    if (!para.length) return;
    const parts: Inline[] = [];
    para.forEach((l, i) => {
      if (i) parts.push({ kind: "text", text: " ", at: l.start });
      parts.push(...inline(raw, l.start, l.end, sorted, labels));
    });
    blocks.push({ kind: "p", parts });
    para = [];
  };
  const flushList = () => {
    if (list) blocks.push(list);
    list = null;
  };

  for (const l of lines) {
    const text = raw.slice(l.start, l.end);
    const trimmed = text.trim();
    if (!trimmed) {
      flushPara();
      flushList();
      continue;
    }
    const lead = text.length - text.trimStart().length;
    const bullet = /^- /.exec(trimmed);
    const numbered = /^\d{1,3}\. /.exec(trimmed);
    const kind = bullet ? "ul" : numbered ? "ol" : null;
    if (kind) {
      flushPara();
      if (list && list.kind !== kind) flushList();
      if (!list) list = { kind, items: [] };
      const skip = (bullet ?? numbered)![0].length;
      list.items.push(inline(raw, l.start + lead + skip, l.end, sorted, labels));
    } else {
      flushList();
      para.push({ start: l.start + lead, end: l.end });
    }
  }
  flushPara();
  flushList();
  return blocks;
}

export const FIGURE_NOTES: Record<FigureState, string> = {
  yours: "(your figure)",
  unsourced: "(not from the app's data)",
};
