/**
 * The written brief (Phase 2): its shape, and whether a reader may see it.
 *
 * The shape is the analyst's (analyst/schema/README.md, "The rendered
 * brief"). Every text field is a list of segments whose `text` the Python
 * renderer already formatted, so the reading view shows `text` as given and
 * never formats a value itself: two formatters would drift.
 *
 * Prose fails closed. A brief is withheld, and the day shows only its
 * statistics, when anything about it is doubtful:
 *   - the renderer reported problems, or the validator did not pass it;
 *   - it is for another day, or in a shape version this code does not know;
 *   - it was rendered from another pack: its pack_hash is not the stored
 *     hash of the pack shown beside it (both stored strings, never recomputed);
 *   - its cards and the data pack's cards are not the same set of ids;
 *   - any segment failed to render ("[?]" or an error), so a reader can never
 *     see a placeholder where a number should be;
 *   - a citation points at no source, or a source link is not http(s);
 *   - a card's basis is unknown or unlabelled, or the headline is empty.
 */

export const KNOWN_VERSION = "brief-draft/1";

export interface Segment {
  text: string;
  ref?: string;
  path?: string;
  value?: unknown;
  format?: string;
  error?: string;
}

export type Basis = "reported" | "inferred" | "unexplained";
const BASES: readonly string[] = ["reported", "inferred", "unexplained"];

export interface WrittenCard {
  id: string;
  check: string;
  label: string;
  subject: string;
  /** The name prose uses ("SPY and TLT"); `subject` is an id. */
  display?: string;
  ticker: string | null;
  basis: Basis;
  basis_text: string;
  title: Segment[];
  what_happened: Segment[];
  explanation: Segment[];
}

export interface WrittenSource {
  url: string;
  title: string;
  publisher?: string | null;
  published?: string | null;
  /** Set on test fixtures only; a live brief never sets it. */
  synthetic?: boolean;
}

export interface Rendered {
  version: string;
  date: string;
  /** The stored hash of the pack this was rendered from ("sha256:…"). */
  pack_hash?: string | null;
  headline: Segment[];
  summary: Segment[];
  watch_next: Segment[];
  cards: WrittenCard[];
  sources: WrittenSource[];
  problems: unknown[];
}

/** One day's written brief as stored: the rendered form plus the validator's verdict. */
export interface WrittenRow {
  date: string;
  pack_hash?: string | null;
  rendered: Rendered | null;
  text_final?: string | null;
  validator?: { ok?: boolean; errors?: unknown[]; warnings?: unknown[] } | null;
}

export type Written =
  | { state: "none" }
  | { state: "withheld"; reasons: string[] }
  | { state: "shown"; brief: Rendered; byCard: Map<string, WrittenCard> };

/** A citation segment: `[N]`, linking to sources[N - 1] (the README: "from 1"). */
export const isCitation = (s: Segment) => s.format === "source";

/** The source a citation points at, or undefined. Citations count from 1. */
export function citedSource(s: Segment, sources: WrittenSource[]): WrittenSource | undefined {
  const n = s.value;
  return typeof n === "number" && Number.isInteger(n) && n >= 1 && n <= sources.length ? sources[n - 1] : undefined;
}

const isHttp = (url: unknown) => typeof url === "string" && /^https?:\/\/[^\s]+$/i.test(url);

function segmentProblems(where: string, segs: unknown, sources: WrittenSource[]): string[] {
  if (!Array.isArray(segs)) return [`${where} is not a list of segments`];
  const out: string[] = [];
  segs.forEach((raw, i) => {
    const s = raw as Segment;
    if (!s || typeof s.text !== "string") out.push(`${where}[${i}] has no text`);
    else if (s.error !== undefined || s.text.includes("[?]")) out.push(`${where}[${i}] did not render`);
    else if (isCitation(s) && !citedSource(s, sources)) out.push(`${where}[${i}] cites a source that is not listed`);
  });
  return out;
}

const plain = (segs: Segment[]) => segs.map((s) => s.text).join("").trim();

const HASH = /^sha256:[0-9a-f]{64}$/;

/**
 * Decide whether the written brief for a day may be shown, joined to the
 * data pack's card ids and checked against the pack's stored hash
 * (`packHash`, as saved with the pack). `row` null or without `rendered`
 * means no brief.
 */
export function checkWritten(
  row: WrittenRow | null | undefined, date: string, packCardIds: string[], packHash: string | null | undefined,
): Written {
  if (!row || !row.rendered) return { state: "none" };
  const r = row.rendered;
  const reasons: string[] = [];

  if (!Array.isArray(r.problems) || r.problems.length > 0) reasons.push("the renderer reported problems");
  if (row.validator?.ok !== true) reasons.push("the validator did not pass it");
  if (r.date !== date || row.date !== date) reasons.push("it is for another day");
  if (r.version !== KNOWN_VERSION) reasons.push(`its shape version ${JSON.stringify(r.version)} is not known`);
  if (typeof packHash !== "string" || !HASH.test(packHash)) reasons.push("the pack has no stored hash");
  else if (r.pack_hash !== packHash) reasons.push("rendered.pack_hash differs from the pack's");

  const sources = Array.isArray(r.sources) ? r.sources : [];
  if (!Array.isArray(r.sources)) reasons.push("its sources are not a list");
  sources.forEach((s, i) => {
    if (!isHttp(s?.url)) reasons.push(`source ${i + 1} is not a web link`);
    if (typeof s?.title !== "string" || !s.title.trim()) reasons.push(`source ${i + 1} has no title`);
  });

  reasons.push(...segmentProblems("headline", r.headline, sources));
  reasons.push(...segmentProblems("summary", r.summary, sources));
  reasons.push(...segmentProblems("watch_next", r.watch_next, sources));
  if (Array.isArray(r.headline) && !plain(r.headline)) reasons.push("the headline is empty");

  const cards = Array.isArray(r.cards) ? r.cards : [];
  if (!Array.isArray(r.cards)) reasons.push("its cards are not a list");
  const byCard = new Map<string, WrittenCard>();
  for (const c of cards) {
    if (byCard.has(c.id)) reasons.push(`card ${c.id} appears twice`);
    byCard.set(c.id, c);
    if (!BASES.includes(c.basis)) reasons.push(`card ${c.id} has an unknown basis`);
    if (typeof c.basis_text !== "string" || !c.basis_text.trim()) reasons.push(`card ${c.id} has no basis label`);
    for (const f of ["title", "what_happened", "explanation"] as const) {
      reasons.push(...segmentProblems(`card ${c.id} ${f}`, c[f], sources));
    }
    if (Array.isArray(c.title) && !plain(c.title)) reasons.push(`card ${c.id} has no title`);
  }
  const pack = new Set(packCardIds);
  for (const id of byCard.keys()) if (!pack.has(id)) reasons.push(`card ${id} is not in the data pack`);
  for (const id of pack) if (!byCard.has(id)) reasons.push(`pack card ${id} has no written card`);

  if (reasons.length > 0) return { state: "withheld", reasons };
  return { state: "shown", brief: r, byCard };
}
