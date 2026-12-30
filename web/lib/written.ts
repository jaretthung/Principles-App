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
 *   - a card's basis is unknown or unlabelled, or the headline is empty;
 *   - a cause (the day's or a card's) has an unknown type or relation, or
 *     has neither reported nor read text, or its reading has no label;
 *   - a reported cause's timing check says it came too late or after the
 *     close (the validator withholds these too; this is a second lock);
 *   - it does not say who wrote it.
 */

/**
 * The shapes this page reads. /4 is /3 plus `gist` on each source; stored briefs stay /3.
 * /5 is /4 plus `explainers` (the writer's words on the day's events, with the
 * sourced data code accepted under each one's `code`) and each source's `about`.
 */
export const KNOWN_VERSIONS = ["brief-draft/3", "brief-draft/4", "brief-draft/5"] as const;
export const EXPLAINERS_VERSION = "brief-draft/5";
/** At most this long: the analyst's validator holds a gist to it (analyst/schema, brief-draft/4). */
export const GIST_MAX = 200;

export interface Segment {
  text: string;
  ref?: string;
  path?: string;
  value?: unknown;
  format?: string;
  error?: string;
  /** A fact segment: `text` is a whole clause code wrote, from these pack values. */
  facts?: { path: string; value: unknown; format: string }[];
  /** The long form of a shortened fact ("its usual daily swing"); `text` is what is shown. */
  full_text?: string;
}

export type Basis = "reported" | "inferred" | "unexplained";
const BASES: readonly string[] = ["reported", "inferred", "unexplained"];

/** The main cause's kind, one per cause (README shape change 9). */
export const CAUSE_TYPES = [
  "own_results", "own_news", "deal", "analyst_rating", "peer_read_through",
  "economic_data", "central_bank", "government_policy", "geopolitical",
  "rates_or_dollar", "commodity", "flows", "none_found",
] as const;
export type CauseType = (typeof CAUSE_TYPES)[number];

export const RELATIONS = ["with_day", "against_day", "unrelated", "no_day_driver"] as const;
export type Relation = (typeof RELATIONS)[number];

/** Whether the cause came before the move (analyst brief/cause.py). */
export interface CauseFit {
  verdict: "fits" | "too_late" | "unclear" | "unchecked" | "stale" | "after_close" | string;
  reason?: string | null;
  cause?: unknown;
  share_after?: number | null;
  overnight?: number | null;
}
/** Verdicts the reader is told about beside the cause: the timing was not confirmed. */
export const FIT_WARNINGS: readonly string[] = ["unclear", "unchecked", "stale"];
/** Verdicts that withhold the brief when the cause is a reported one. */
const FIT_FAILS: readonly string[] = ["too_late", "after_close"];

/**
 * A cause, the day's or a card's. `reported` cites a source in every
 * sentence (or is a fact); `reading` is the writer's inference, shown under
 * `reading_label`. `channel` says how the cause reached the price: it is read
 * with `reported` when `channel_sourced`, otherwise with the reading.
 */
export interface Cause {
  basis: Basis;
  basis_text: string;
  cause_type: CauseType;
  channel_sourced: boolean;
  /** Stored for counting; never shown as text. */
  via?: string[];
  reported: Segment[];
  channel: Segment[];
  reading: Segment[];
  reading_label: string;
  cause_fit?: CauseFit | null;
}

export interface DayCause extends Cause {
  /** "What drove the day". */
  label: string;
}

export interface WrittenCard extends Cause {
  id: string;
  check: string;
  label: string;
  subject: string;
  /** The name prose uses ("SPY and TLT"); `subject` is an id. */
  display?: string;
  ticker: string | null;
  title: Segment[];
  what_happened: Segment[];
  relation_to_day: Relation;
}

export interface WrittenSource {
  url: string;
  title: string;
  publisher?: string | null;
  published?: string | null;
  /** Its number in the draft; `sources` is in the order a reader first meets them. */
  listed?: number;
  /** Live briefs: the date, when known, and how it is known. */
  date?: string | null;
  date_status?: DateStatus | null;
  /** Set on test fixtures only; a live brief never sets it. */
  synthetic?: boolean;
  /**
   * brief-draft/4: one sentence in our own words on what the source reports.
   * Never a quote (the validator refuses one that copies 8 words running), so
   * it is shown as plain text, not in quotation marks.
   */
  gist?: string | null;
  /** brief-draft/5: the explainer and card ids this source is about. */
  about?: string[] | null;
}

/** A value code accepted from the writer: its source (the render's numbering) and the quote that states it. */
export interface Quoted {
  source: number;
  /** Word for word from the source, checked by the validator; shown in quotation marks. */
  quote: string;
}
export interface AcceptedConsensus extends Quoted { value: number; units: string }
export const GUIDANCE_DIRECTIONS = ["raised", "maintained", "lowered", "withdrawn", "not_given"] as const;
export interface AcceptedGuidance extends Quoted { direction: (typeof GUIDANCE_DIRECTIONS)[number] }
export const TONE_DIRECTIONS = ["hawkish", "dovish", "as_expected"] as const;
export interface AcceptedTone extends Quoted { direction: (typeof TONE_DIRECTIONS)[number] }

/** A chain step as code recomputed it against a validated consensus: steps with an instrument only. */
export interface CodeStep {
  instrument: string;
  expected?: string | null;
  verdict?: string;
  verdict_reason?: string | null;
}

/**
 * What code accepted for an event (consensus.recompute). Only these values are
 * read: the writer's raw consensus, guidance and tone never reach the page.
 * Each accepted value is null when there was none or it was refused.
 */
export interface ExplainerCode {
  /** "consensus" or "tone" when code read the event against a value it accepted; otherwise the pack's basis. */
  basis: string;
  direction?: { word: string | null; label?: string | null; reading?: string | null; threshold?: string | null } | null;
  /** Against an accepted consensus or tone; null otherwise, when the pack's chain stands. */
  steps?: CodeStep[] | null;
  consensus?: AcceptedConsensus | null;
  guidance?: AcceptedGuidance | null;
  fomc_tone?: AcceptedTone | null;
  flat_swings?: number | null;
  guard?: { fired?: boolean; text?: string | null; index?: string | null; unchecked?: boolean } | null;
}

/** brief-draft/5: the writer's words on one of the day's events, every sentence citing a source. */
export interface WrittenExplainer {
  event: string;
  what_happened: Segment[];
  why_it_mattered: Segment[];
  code?: ExplainerCode | null;
}

export const DATE_STATUSES = ["confirmed", "from the link", "not confirmed"] as const;
export type DateStatus = (typeof DATE_STATUSES)[number];

/** Why the nightly writer fell back to code (README shape change 9). */
export const FALLBACK_TEXT: Record<string, string> = {
  incomplete: "the day’s data was incomplete",
  guard: "a spending or safety limit stopped the model",
  failed: "the model’s draft failed the checks",
  unreachable: "the model could not be reached",
  guard_unread: "the month’s spending could not be read",
};

export interface Rendered {
  version: string;
  date: string;
  /** The stored hash of the pack this was rendered from ("sha256:…"). */
  pack_hash?: string | null;
  headline: Segment[];
  summary: Segment[];
  watch_next: Segment[];
  /** "model", or "code" when the nightly writer wrote it without the model. */
  written_by: "model" | "code";
  fallback_reason?: string | null;
  day_cause: DayCause;
  cards: WrittenCard[];
  sources: WrittenSource[];
  problems: unknown[];
  /** brief-draft/5 only. */
  explainers?: WrittenExplainer[];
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
  | {
    state: "shown"; brief: Rendered; byCard: Map<string, WrittenCard>;
    /** brief-draft/5: the writer's words on each event, by explainer id. Empty for older shapes. */
    byEvent: Map<string, WrittenExplainer>;
    /** The sourced values the validator refused, by explainer id: "consensus", "guidance" or "fomc_tone". */
    refused: Map<string, string[]>;
  };

/** A citation segment: `[N]`, linking to sources[N - 1] (the README: "from 1"). */
export const isCitation = (s: Segment) => s.format === "source";

/** The source a citation points at, or undefined. Citations count from 1. */
export function citedSource(s: Segment, sources: WrittenSource[]): WrittenSource | undefined {
  const n = s.value;
  return typeof n === "number" && Number.isInteger(n) && n >= 1 && n <= sources.length ? sources[n - 1] : undefined;
}

/**
 * The sources these runs of text cite, each once, in the order a reader meets
 * them, with the number the text shows.
 */
export function sourcesCited(runs: (Segment[] | undefined)[], sources: WrittenSource[]): { n: number; source: WrittenSource }[] {
  const seen = new Set<number>();
  const out: { n: number; source: WrittenSource }[] = [];
  for (const segs of runs) {
    for (const s of Array.isArray(segs) ? segs : []) {
      if (!isCitation(s)) continue;
      const src = citedSource(s, sources);
      const n = s.value as number;
      if (!src || seen.has(n)) continue;
      seen.add(n);
      out.push({ n, source: src });
    }
  }
  return out;
}

/** The cited sources that carry a gist (brief-draft/4). */
export function gistsCited(runs: (Segment[] | undefined)[], sources: WrittenSource[]): { n: number; source: WrittenSource & { gist: string } }[] {
  return sourcesCited(runs, sources).filter(
    (c): c is { n: number; source: WrittenSource & { gist: string } } => typeof c.source.gist === "string" && c.source.gist.trim() !== "",
  );
}

export const isHttp = (url: unknown): url is string => typeof url === "string" && /^https?:\/\/[^\s]+$/i.test(url);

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

const hasText = (segs: unknown) => Array.isArray(segs) && plain(segs as Segment[]) !== "";

/** What is wrong with a cause, the day's or a card's. `where` names it in a reason. */
function causeProblems(where: string, c: Cause, sources: WrittenSource[]): string[] {
  const out: string[] = [];
  if (!BASES.includes(c.basis)) out.push(`${where} has an unknown basis`);
  if (typeof c.basis_text !== "string" || !c.basis_text.trim()) out.push(`${where} has no basis label`);
  if (!(CAUSE_TYPES as readonly string[]).includes(c.cause_type)) out.push(`${where} has an unknown cause type`);
  if (typeof c.channel_sourced !== "boolean") out.push(`${where} does not say whether its channel is sourced`);
  for (const f of ["reported", "channel", "reading"] as const) out.push(...segmentProblems(`${where} ${f}`, c[f], sources));
  if (!hasText(c.reported) && !hasText(c.reading)) out.push(`${where} has neither reported nor read text`);
  const readUnderLabel = hasText(c.reading) || (hasText(c.channel) && c.channel_sourced === false);
  if (readUnderLabel && (typeof c.reading_label !== "string" || !c.reading_label.trim())) out.push(`${where} has a reading with no label`);
  const verdict = c.cause_fit?.verdict;
  if (c.basis === "reported" && typeof verdict === "string" && FIT_FAILS.includes(verdict)) {
    out.push(`${where}'s reported cause came ${verdict === "too_late" ? "too late" : "after the close"}`);
  }
  return out;
}

const HASH = /^sha256:[0-9a-f]{64}$/;

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
/** At most this many words: the validator holds a quote to it (event_explainers.md, writer additions). */
// The analyst's limits (analyst/src/mca/brief/schema.py): whole sentences, at most 40 words and 400 characters.
export const QUOTE_MAX_WORDS = 40;
export const QUOTE_MAX_CHARS = 400;

/** What is wrong with an accepted value (consensus, guidance or tone); none when it is null. */
function quotedProblems(where: string, v: unknown, sources: WrittenSource[], extra: (q: Record<string, unknown>) => string | null): string[] {
  if (v == null) return [];
  if (!isObj(v)) return [`${where} is not an object`];
  const out: string[] = [];
  const n = v.source;
  if (typeof n !== "number" || !Number.isInteger(n) || n < 1 || n > sources.length) out.push(`${where} cites a source that is not listed`);
  const q = v.quote;
  if (typeof q !== "string" || !q.trim()) out.push(`${where} has no quote`);
  else if (q.trim().length > QUOTE_MAX_CHARS) out.push(`${where}'s quote is longer than ${QUOTE_MAX_CHARS} characters`);
  else if (q.trim().split(/\s+/).length > QUOTE_MAX_WORDS) out.push(`${where}'s quote is longer than ${QUOTE_MAX_WORDS} words`);
  const bad = extra(v);
  if (bad) out.push(`${where} ${bad}`);
  return out;
}

/**
 * What is wrong with brief-draft/5's explainers. `eventIds` are the pack's
 * explainers that passed (the only ones a writer may write about). The words
 * are checked as every other run of text is; the accepted values must be
 * whole, since the page prints them. A chain that cannot be joined is not a
 * problem here: that event falls back to the pack's own reading.
 */
function explainerProblems(
  r: Rendered, eventIds: Set<string>, sources: WrittenSource[], byEvent: Map<string, WrittenExplainer>,
  /** Explainers the verifier withheld: never shown, so only their id is checked. */
  withheld: Set<string>,
): string[] {
  if (r.explainers === undefined) return r.version === EXPLAINERS_VERSION ? ["it has no explainers"] : [];
  if (!Array.isArray(r.explainers)) return ["its explainers are not a list"];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const raw of r.explainers as unknown[]) {
    if (!isObj(raw)) { out.push("an explainer is not an object"); continue; }
    const e = raw as unknown as WrittenExplainer;
    const where = `explainer ${JSON.stringify(e.event)}`;
    if (typeof e.event !== "string" || !eventIds.has(e.event)) { out.push(`${where} is not one of the day's events`); continue; }
    if (seen.has(e.event)) out.push(`${where} appears twice`);
    seen.add(e.event);
    // Withheld by the verifier: that event shows the pack's own reading, and none of these words.
    if (withheld.has(e.event)) continue;
    byEvent.set(e.event, e);
    // The stored render keeps only accepted values, under `code`. A raw value here is unchecked.
    for (const k of ["consensus", "guidance", "fomc_tone"]) if (raw[k] != null) out.push(`${where} carries the writer's own ${k}`);
    for (const f of ["what_happened", "why_it_mattered"] as const) out.push(...segmentProblems(`${where} ${f}`, e[f], sources));
    if (!hasText(e.what_happened)) out.push(`${where} says nothing about what happened`);
    const c = e.code;
    if (c == null) continue;
    if (!isObj(c)) { out.push(`${where}'s code is not an object`); continue; }
    out.push(...quotedProblems(`${where}'s consensus`, c.consensus, sources, (q) =>
      typeof q.value !== "number" || !Number.isFinite(q.value) ? "has no number"
        : typeof q.units !== "string" || !q.units ? "has no units" : null));
    out.push(...quotedProblems(`${where}'s guidance`, c.guidance, sources, (q) =>
      (GUIDANCE_DIRECTIONS as readonly unknown[]).includes(q.direction) ? null : "has an unknown direction"));
    out.push(...quotedProblems(`${where}'s FOMC tone`, c.fomc_tone, sources, (q) =>
      (TONE_DIRECTIONS as readonly unknown[]).includes(q.direction) ? null : "has an unknown direction"));
  }
  const known = new Set([...eventIds, ...(Array.isArray(r.cards) ? r.cards.map((c) => c?.id) : [])]);
  sources.forEach((s, i) => {
    if (s?.about == null) return;
    if (!Array.isArray(s.about) || s.about.some((id) => typeof id !== "string" || !known.has(id))) {
      out.push(`source ${i + 1} is about something that is not in the brief`);
    }
  });
  return out;
}

/** The explainer a warning is about: `where` is `explainers.<id>` or `explainers.<id>.<field>`. */
// Which explainer a warning's `where` names, matched against the ids as stored rather than a pattern,
// so an id with any character still finds its notice. The longest id wins if one is a prefix of another.
function explainerAt(where: string, ids: Iterable<string>): string | null {
  let best: string | null = null;
  for (const id of ids) {
    const at = `explainers.${id}`;
    if ((where === at || where.startsWith(`${at}.`)) && (best === null || id.length > best.length)) best = id;
  }
  return best;
}

/**
 * The validator's and verifier's refusals, by explainer id: a warning
 * `explainers.<id>.<key>` with rule `<key>_refused` or `<key>_unverified`.
 * Either way the value is not shown, and the page never names it.
 */
export function refusedOf(warnings: unknown, ids: Iterable<string>): Map<string, string[]> {
  const known = [...ids];
  const out = new Map<string, string[]>();
  for (const w of Array.isArray(warnings) ? warnings : []) {
    if (!isObj(w) || typeof w.rule !== "string" || typeof w.where !== "string") continue;
    const m = /^(consensus|guidance|fomc_tone)_(?:refused|unverified)$/.exec(w.rule);
    const id = explainerAt(w.where, known);
    if (!m || !id) continue;
    const list = out.get(id) ?? [];
    if (!list.includes(m[1]!)) list.push(m[1]!);
    out.set(id, list);
  }
  return out;
}

/**
 * Explainers the independent check withheld: listed in the validator's
 * `withheld_explainers` ([{event, reason}]), or a warning with rule
 * `explainer_withheld`. Those events show the pack's own reading (stage 1).
 * The writer may also leave such an explainer out of `rendered.explainers`;
 * an event with no written row reads the same way.
 */
export function withheldExplainersOf(validator: WrittenRow["validator"], every: Iterable<string> = []): Set<string> {
  const out = new Set<string>();
  const v = validator as (WrittenRow["validator"] & { withheld_explainers?: unknown; verifier?: unknown }) | null | undefined;
  const known = [...every];
  // The independent check failed closed: every written explainer is withheld, whatever the list says.
  if (isObj(v?.verifier) && v.verifier.ok === false) for (const id of known) out.add(id);
  for (const w of Array.isArray(v?.withheld_explainers) ? v.withheld_explainers : []) {
    if (isObj(w) && typeof w.event === "string") out.add(w.event);
    else if (typeof w === "string") out.add(w);
  }
  for (const w of Array.isArray(v?.warnings) ? v.warnings : []) {
    if (!isObj(w) || w.rule !== "explainer_withheld" || typeof w.where !== "string") continue;
    const id = explainerAt(w.where, known);
    if (id) out.add(id);
  }
  return out;
}

/**
 * Decide whether the written brief for a day may be shown, joined to the
 * data pack's card ids and checked against the pack's stored hash
 * (`packHash`, as saved with the pack). `row` null or without `rendered`
 * means no brief.
 */
export function checkWritten(
  row: WrittenRow | null | undefined, date: string, packCardIds: string[], packHash: string | null | undefined,
  /** The pack's explainers that passed: brief-draft/5 may write about these only. */
  packEventIds: string[] = [],
): Written {
  if (!row || !row.rendered) return { state: "none" };
  const r = row.rendered;
  const reasons: string[] = [];

  if (!Array.isArray(r.problems) || r.problems.length > 0) reasons.push("the renderer reported problems");
  if (row.validator?.ok !== true) reasons.push("the validator did not pass it");
  if (r.date !== date || row.date !== date) reasons.push("it is for another day");
  if (!(KNOWN_VERSIONS as readonly unknown[]).includes(r.version)) reasons.push(`its shape version ${JSON.stringify(r.version)} is not known`);
  if (typeof packHash !== "string" || !HASH.test(packHash)) reasons.push("the pack has no stored hash");
  else if (r.pack_hash !== packHash) reasons.push("rendered.pack_hash differs from the pack's");

  const sources = Array.isArray(r.sources) ? r.sources : [];
  if (!Array.isArray(r.sources)) reasons.push("its sources are not a list");
  sources.forEach((s, i) => {
    if (!isHttp(s?.url)) reasons.push(`source ${i + 1} is not a web link`);
    if (typeof s?.title !== "string" || !s.title.trim()) reasons.push(`source ${i + 1} has no title`);
    if (s?.gist != null && (typeof s.gist !== "string" || !s.gist.trim() || s.gist.length > GIST_MAX)) {
      reasons.push(`source ${i + 1} has a gist that is not one short line`);
    }
  });

  reasons.push(...segmentProblems("headline", r.headline, sources));
  reasons.push(...segmentProblems("summary", r.summary, sources));
  reasons.push(...segmentProblems("watch_next", r.watch_next, sources));
  if (Array.isArray(r.headline) && !plain(r.headline)) reasons.push("the headline is empty");
  if (r.written_by !== "model" && r.written_by !== "code") reasons.push("it does not say who wrote it");
  sources.forEach((s, i) => {
    if (s?.date_status != null && !(DATE_STATUSES as readonly string[]).includes(s.date_status)) reasons.push(`source ${i + 1} has an unknown date status`);
  });

  if (!r.day_cause || typeof r.day_cause !== "object") reasons.push("it has no cause for the day");
  else {
    reasons.push(...causeProblems("the day's cause", r.day_cause, sources));
    if (typeof r.day_cause.label !== "string" || !r.day_cause.label.trim()) reasons.push("the day's cause has no label");
  }

  const cards = Array.isArray(r.cards) ? r.cards : [];
  if (!Array.isArray(r.cards)) reasons.push("its cards are not a list");
  const byCard = new Map<string, WrittenCard>();
  for (const c of cards) {
    // A null or a stray value in the list withholds the brief; it must never throw.
    if (!c || typeof c !== "object" || Array.isArray(c)) { reasons.push("a card is not an object"); continue; }
    if (byCard.has(c.id)) reasons.push(`card ${c.id} appears twice`);
    byCard.set(c.id, c);
    reasons.push(...causeProblems(`card ${c.id}`, c, sources));
    if (!(RELATIONS as readonly string[]).includes(c.relation_to_day)) reasons.push(`card ${c.id} has an unknown relation to the day`);
    for (const f of ["title", "what_happened"] as const) {
      reasons.push(...segmentProblems(`card ${c.id} ${f}`, c[f], sources));
    }
    if (Array.isArray(c.title) && !plain(c.title)) reasons.push(`card ${c.id} has no title`);
  }
  const pack = new Set(packCardIds);
  for (const id of byCard.keys()) if (!pack.has(id)) reasons.push(`card ${id} is not in the data pack`);
  for (const id of pack) if (!byCard.has(id)) reasons.push(`pack card ${id} has no written card`);

  const byEvent = new Map<string, WrittenExplainer>();
  const written = Array.isArray(r.explainers) ? r.explainers.flatMap((e) => (isObj(e) && typeof e.event === "string" ? [e.event] : [])) : [];
  const ids = [...new Set([...packEventIds, ...written])];
  const withheld = withheldExplainersOf(row.validator, ids);
  reasons.push(...explainerProblems(r, new Set(packEventIds), sources, byEvent, withheld));

  if (reasons.length > 0) return { state: "withheld", reasons };
  // A withheld explainer's event reads as the pack gives it: no words, and no line about refused values.
  const refused = refusedOf(row.validator?.warnings, ids);
  for (const id of withheld) refused.delete(id);
  return { state: "shown", brief: r, byCard, byEvent, refused };
}

/** A cause's kind, as a small label. None for none_found: the basis already says "No cause found". */
export const CAUSE_TYPE_TEXT: Record<CauseType, string | null> = {
  own_results: "Its own results",
  own_news: "Company news",
  deal: "A deal",
  analyst_rating: "An analyst’s rating",
  peer_read_through: "News about a peer",
  economic_data: "Economic data",
  central_bank: "Central bank",
  government_policy: "Government policy",
  geopolitical: "Geopolitics",
  rates_or_dollar: "Rates or the dollar",
  commodity: "Commodity prices",
  flows: "Money flows",
  none_found: null,
};

/** A card's place in the day, as a small label. None when the day had no driver: the day's cause says so. */
export const RELATION_TEXT: Record<Relation, string | null> = {
  with_day: "Moved with the day’s driver",
  against_day: "Moved against the day’s driver",
  unrelated: "Apart from the day’s driver",
  no_day_driver: null,
};

/** The label for a card's stored place in the day, or null: no driver that day, or a value missing or not known. */
export const relationLabel = (r: unknown): string | null =>
  typeof r === "string" && Object.hasOwn(RELATION_TEXT, r) ? RELATION_TEXT[r as Relation] : null;

/**
 * What a brief written by code says in place of a cause, or null for the model's. It keeps to what is known for each
 * stored reason (analyst nightly.py): nobody looked when the model was never asked, which is so on a day code writes
 * by design (no reason), on incomplete data and when the month's spend could not be read. Any other reason can come
 * after the model had searched, so there the page says only that none is given.
 */
export function noCause(r: Pick<Rendered, "written_by" | "fallback_reason">): string | null {
  if (r.written_by !== "code") return null;
  const looked = r.fallback_reason && !["incomplete", "guard_unread"].includes(r.fallback_reason);
  return `${looked ? "No cause is given" : "No cause was looked for"}: this brief was written by code.`;
}

/** "Written by code, without the model, because …", for a brief the nightly writer wrote without the model. */
export function writtenByCode(r: Pick<Rendered, "written_by" | "fallback_reason">): string | null {
  if (r.written_by !== "code") return null;
  // No reason: code wrote it by design (a day with no cards, from pack facts), not in the model's place: no notice.
  if (r.fallback_reason == null || r.fallback_reason === "") return null;
  const why = FALLBACK_TEXT[r.fallback_reason];
  return why
    ? `Written by code, without the model, because ${why}.`
    : "Written by code, without the model.";
}

/** The date to print beside a source, and how it is known; null when no date may be shown. */
export function sourceDate(s: WrittenSource): { date: string; fromLink: boolean } | null {
  if (s.date_status == null) return s.published ? { date: s.published, fromLink: false } : null;
  if (s.date_status === "not confirmed" || !s.date) return null;
  return { date: s.date, fromLink: s.date_status === "from the link" };
}
