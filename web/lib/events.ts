/**
 * Events today (analyst/schema/event_explainers.md, explainers/1): what each
 * of the day's events was, how it came out, what usually follows, and what
 * the prices did.
 *
 * Pure words, so the unit tests read them directly. The page never decides
 * beat, miss, above or below: it prints the pack's `direction.label`. Its own
 * words never say "expected", "consensus", "beat" or "missed"; only the
 * pack's text does, and only where the schema lets it.
 */
import type { Called } from "./names";
import { hrefFor } from "./entities";
import type { ChainStep, DataPack, EventExplainer, EventExplainers, ExplainerDirection, ExplainerMove, OutcomeRow } from "./types";
import type { AcceptedConsensus, AcceptedGuidance, AcceptedTone, CodeStep, Segment, WrittenExplainer } from "./written";
import { NA, andList, delta, dollars as money, upTo } from "./format";
import { named } from "./provenance";
import { timesText } from "./swings";

/** The section, when the pack has one that built. Null: no section (older packs) or it failed. */
export function explainersOf(pack: DataPack): EventExplainers | null {
  const e = pack.event_explainers;
  if (!e || typeof e !== "object" || e.error) return null;
  return Array.isArray(e.items) ? e : null;
}

/** "Consumer prices", sentence case at the start of a line: the pack's words, its first letter raised. */
export const capFirst = (s: string) => (s ? s[0]!.toUpperCase() + s.slice(1) : s);

/** A pack number as written: thousands grouped, up to 3 decimals, a true minus. */
export function plainNumber(v: number | null | undefined): string {
  if (typeof v !== "number" || !Number.isFinite(v)) return NA;
  // Decimals shrink as the number grows, so a computed value never shows more
  // precision than the release does: 0.21, 178.3, 203,510.
  const a = Math.abs(v);
  return upTo(v, a >= 1000 ? 0 : a >= 100 ? 1 : 2);
}

/** A value in a release's units: "0.4%", "250 thousand", "4.3%". */
export function withUnits(v: number | null | undefined, units: string | null | undefined): string {
  const n = plainNumber(v);
  if (n === NA) return n;
  if (units === "%") return `${n}%`;
  if (units === "thousands") return `${n} thousand`;
  return units ? `${n} ${units}` : n;
}

/** EPS in dollars: "$1.10", "−$0.20" (the shared formatter, so a figure that prints as zero is "$0.00"). */
export const dollars = (v: number | null | undefined): string => money(v);

/**
 * What came out for an event of the calendar, and the figure forecast before it: "EPS $2.10, the provider’s estimate
 * was $1.95". It says whose number the estimate is, so it cannot be read as this site's own view. A company's results
 * carry the data provider's estimate; for anything else the calendar does not say whose it is. Null before it is out.
 */
export function releasedText(e: { actual?: number | string | null; expected?: number | string | null; unit?: string | null }): string | null {
  const eps = e.unit === "EPS";
  const fig = (v: number | string | null | undefined): string | null =>
    typeof v === "number" && Number.isFinite(v) ? (eps ? dollars(v) : withUnits(v, e.unit)) : typeof v === "string" && v.trim() ? v.trim() : null;
  const actual = fig(e.actual), estimate = fig(e.expected);
  if (actual === null) return null;
  const head = eps ? `EPS ${actual}` : actual;
  return estimate === null ? head : `${head}, the ${eps ? "provider’s estimate" : "estimate before the release"} was ${estimate}`;
}

/** The release's headline series, the one its direction comes from. */
export function headlineRow(e: EventExplainer): OutcomeRow | null {
  const rows = e.outcome?.rows ?? [];
  return rows.find((r) => r.series === e.outcome?.headline) ?? null;
}

/** "0.3%", or "0.3%, revised to 0.2%" when last period's number was revised. */
export function previousText(r: OutcomeRow): string {
  const prev = withUnits(r.previous, r.units);
  if (typeof r.revision === "number" && r.revision !== 0 && typeof r.previous_now === "number") {
    return `${prev}, revised to ${withUnits(r.previous_now, r.units)}`;
  }
  return prev;
}

/**
 * What came out, in a few words for the band, from the pack's numbers only:
 * "Core CPI, m/m: 0.4% (previous 0.3%)", "EPS $2.10; Finnhub's EPS estimate
 * $1.95". Null when the pack gives no number (FOMC, a release code did not read).
 */
export function headlineOutcome(
  e: EventExplainer, consensus?: { value: number; units: string } | null,
  /** estimate: false leaves an earnings estimate's value to the panel (the compact band). */
  opts: { estimate?: boolean } = {},
): string | null {
  if (e.status !== "pass" || !e.outcome) return null;
  if (e.kind === "earnings") {
    const est = opts.estimate !== false && e.expectations?.basis === "provider_estimate" && typeof e.outcome.eps_estimate === "number"
      ? `${e.expectations.note ?? "estimate"} ${dollars(e.outcome.eps_estimate)}` : null;
    if (typeof e.outcome.eps_actual !== "number") {
      if (est) return `EPS not out yet; ${est}`;
      return opts.estimate === false && e.expectations?.basis === "provider_estimate" ? "EPS not out yet" : null;
    }
    return `EPS ${dollars(e.outcome.eps_actual)}${est ? `; ${est}` : ""}`;
  }
  const r = headlineRow(e);
  if (!r || typeof r.first_print !== "number") return null;
  const forecast = consensus ? `consensus ${withUnits(consensus.value, consensus.units)}, ` : "";
  return `${r.name}: ${withUnits(r.first_print, r.units)} (${forecast}previous ${previousText(r)})`;
}

export type RowState = "withheld" | "pending" | "reacted";
export const rowState = (e: EventExplainer): RowState =>
  e.status !== "pass" ? "withheld" : e.state === "pending" ? "pending" : "reacted";

export const PENDING_TEXT = "Reported after this day’s close: it reacts on the next trading day, so this day has no moves for it.";
export const USUALLY_SMALL_TEXT = "Markets rarely move much on this release.";
/** Between the general rule and today's verdicts, when today is read against a proxy. */
export const PROXY_TODAY_TEXT =
  "That is the general rule. This day is read against a simple stand-in, not a consensus forecast, so the verdicts below say only how prices moved against the usual direction, not how the day compared with what anyone forecast.";
/** In place of the proxy's note, when a consensus code accepted is the basis. */
export const CONSENSUS_TODAY_TEXT =
  "That is the general rule. This day is read against the consensus forecast quoted above: the verdicts below say how prices moved against the usual direction, given how the release came in against that forecast.";
/** In place of the proxy's note, when the Fed's tone that code accepted is the basis. */
export const TONE_TODAY_TEXT =
  "That is the general rule. This day is read against the news’s reading of the Fed’s tone, quoted above: the verdicts below say how prices moved against the usual direction, given that tone. A tone has no size, so a day that moved far more than usual is not judged.";
/** Where the band would be, on a day no event reacted, when the pack gives no reason. */
export const NO_EVENTS_TEXT = "No scheduled release or tracked company result reacted on this day";

/** A move as the pack gives it: "+12.0 bp", "−2.00%". */
export function moveText(m: ExplainerMove | null | undefined): string {
  if (!m || typeof m.move !== "number") return NA;
  return m.units === "bp" ? `${delta(m.move, 1)} bp` : `${delta(m.move, 2)}%`;
}

/** "2.4 times its usual daily swing", or null when the pack has no size for it. The move beside it carries the sign. */
export function swingsText(m: ExplainerMove | null | undefined, of?: string): string | null {
  if (!m || typeof m.swings !== "number") return null;
  return timesText(m.swings, of);
}

/**
 * The usual direction for this result, as a sentence; null with no reading. It is the rule's direction, so it names no
 * market: "TLT usually rises on this result" would read as a record of TLT, which nobody measured.
 */
export function usuallyText(expected: string | null | undefined): string | null {
  if (!expected) return null;
  if (expected === "no fixed direction") return "This step has no fixed direction.";
  if (expected === "little change") return "Usual on a result like this: little change.";
  return `Usual direction on a result like this: ${expected}.`;
}

/** A step's verdict in words; the caveat goes with every chain that shows one. */
export function verdictText(verdict: string | undefined, reason: string | null | undefined, flatSwings = 0.5): string {
  switch (verdict) {
    case "fits": return "fits the usual direction";
    case "against": return "went the other way";
    case "flat": return `flat: under ${plainNumber(flatSwings)} times its usual daily swing`;
    case "not_judged": return reason ? `not judged: ${reason}` : "not judged";
    default: return "not judged";
  }
}

/**
 * A step's verdict in words, under the day's guard. A fired guard's text is a whole phrase with its own "not judged: "
 * lead-in, and each step the guard left unjudged carries that same text as its reason (code sets it, and so does
 * guarded()): such a step says the guard's text alone, so the lead-in is never doubled. Keyed on the two fields being
 * equal, never on what they say; every other reason, and guarded()'s own words when the guard has none, takes the
 * lead-in from verdictText.
 */
export function stepVerdictText(
  s: Pick<ChainStep, "verdict" | "verdict_reason">, guard: EventExplainer["guard"], flatSwings = 0.5,
): string {
  const text = guard?.fired ? guard.text?.trim() : "";
  if (text && s.verdict === "not_judged" && s.verdict_reason?.trim() === text) return text;
  return verdictText(s.verdict, s.verdict_reason, flatSwings);
}

/**
 * The instruments left out of the day's moves because their price is held back: "Not shown: TLT. Its price is held
 * back until confirmed." Each as the table names its rows ("Name (TICKER)" when the pack names it), once, in the
 * pack's order. Null when the pack names none (older packs have no list).
 */
export function heldBackMovesText(list: unknown, called: Called = storedName): string | null {
  if (!Array.isArray(list)) return null;
  // Each instrument once, in the list's order; a later entry that names one the list gave bare names it.
  const labels = new Map<string, string>();
  for (const x of list) {
    const o = x && typeof x === "object" ? (x as { instrument?: unknown; instrument_name?: unknown }) : null;
    const ins = typeof x === "string" ? x.trim() : typeof o?.instrument === "string" ? o.instrument.trim() : "";
    if (!ins) continue;
    const name = called(ins, typeof o?.instrument_name === "string" ? o.instrument_name.trim() : null);
    const label = name ? `${name} (${ins})` : ins;
    if (!labels.has(ins) || labels.get(ins) === ins) labels.set(ins, label);
  }
  const names = [...labels.values()];
  if (names.length === 0) return null;
  return names.length === 1
    ? `Not shown: ${names[0]}. Its price is held back until confirmed.`
    : `Not shown: ${andList(names)}. Their prices are held back until confirmed.`;
}

/** A row's own name for its instrument, or null when it stores none or only the ticker. */
export const storedName: Called = (ticker, stored) => (stored && stored !== ticker ? stored : null);

/**
 * The events this one shares its session with, by name. Their moves cannot
 * be told apart, so the page says so.
 */
export function sharedText(e: EventExplainer, all: EventExplainer[]): string | null {
  const names = (e.shared_with ?? [])
    .map((id) => all.find((o) => o.id === id)?.name)
    .filter((n): n is string => typeof n === "string" && n.length > 0);
  if (names.length === 0) return null;
  return `The same trading day also reacted to ${andList(names)}, so the moves cannot be put down to this event alone.`;
}

/** The URL that opens an event in the panel. */
/** `at`: the path the day is shown at, its date or the front door (see cardHref). */
export const eventHref = (date: string, e: Pick<EventExplainer, "id">, at = hrefFor({ kind: "day", date })) => `${at}?event=${encodeURIComponent(e.id)}`;
/** The event's practice page, which asks before it answers (app/days/[date]/practice/[event]). */
export const practiseHref = (date: string, e: Pick<EventExplainer, "id">) => `${hrefFor({ kind: "day", date })}/practice/${encodeURIComponent(e.id)}`;
/** An id from the URL, only in the schema's form. */
export const isEventId = (v: string | undefined | null): v is string => typeof v === "string" && /^[a-z0-9-]{1,120}$/.test(v);

/**
 * A day's event-explainer ids, read light: PostgREST can't map over a JSON array, but it can take an element by its
 * index, so one row read selects the date and each of the first EVENT_ID_SLOTS items' id, and nothing else of the pack.
 * The limit fails closed: a day with more explainers than that leaves the 25th and later unlinked (plain text, never a
 * link to a panel that won't open, never an error). Raise EVENT_ID_SLOTS if a day ever has more.
 */
export const EVENT_ID_SLOTS = 24;
export const EVENT_IDS_SELECT = ["date", ...Array.from({ length: EVENT_ID_SLOTS }, (_, i) => `e${i}:data_pack->event_explainers->items->${i}->>id`)].join(",");

/** The ids a row of EVENT_IDS_SELECT holds, in order. */
export function eventIdsFromRow(row: Record<string, unknown>): string[] {
  return Array.from({ length: EVENT_ID_SLOTS }, (_, i) => row[`e${i}`]).filter((v): v is string => typeof v === "string" && isEventId(v));
}

/** The same ids from a whole pack (fixtures mode), with the same limit. */
export function eventIdsOfPack(pack: Pick<DataPack, "event_explainers"> | null | undefined): string[] {
  const items = pack?.event_explainers && !pack.event_explainers.error && Array.isArray(pack.event_explainers.items) ? pack.event_explainers.items : [];
  return items.slice(0, EVENT_ID_SLOTS).map((e) => e.id).filter((v) => isEventId(v));
}

/**
 * brief-draft/5: one event as the page reads it, from the pack's explainer and
 * what code accepted from the writer (`code`, consensus.recompute). Numbers and
 * directions come from code only: the writer's own words are shown as words.
 *
 * A validated consensus replaces the proxy only when it is whole: a value, a
 * label, and recomputed steps that join the pack's chain instrument by
 * instrument. Anything less falls back to the pack's own reading (stage 1).
 */
export interface EventReading {
  /** The basis the direction and verdicts are read against. */
  basis: string | null;
  direction: ExplainerDirection | null;
  /** The pack's chain steps, with code's verdicts when read against a consensus. */
  steps: ChainStep[];
  guard: EventExplainer["guard"];
  flatSwings: number;
  consensus: AcceptedConsensus | null;
  guidance: AcceptedGuidance | null;
  tone: AcceptedTone | null;
  /** Sourced values the validator refused ("consensus", "guidance", "fomc_tone"). */
  refused: string[];
  words: { what_happened: Segment[]; why_it_mattered: Segment[] } | null;
  /** The writer's words for this event are withheld: written on a price since held back (a pack from before the
   * analyst flagged held prices). */
  wordsHeld?: boolean;
  /** A company's results whose own price is held back today: no "Before the report". */
  positionHeld?: boolean;
}

/**
 * The pack's steps with code's verdicts, or null when they cannot be joined.
 * Words-only steps are skipped; the rest pair by order and must name the same
 * instrument, each once (code.steps leaves words-only steps out).
 */
export function joinSteps(pack: ChainStep[], code: CodeStep[] | null | undefined): ChainStep[] | null {
  if (!Array.isArray(code)) return null;
  const withInstrument = pack.filter((s) => s.instrument);
  if (withInstrument.length !== code.length) return null;
  const seen = new Set<string>();
  for (let i = 0; i < code.length; i++) {
    const c = code[i];
    const ins = withInstrument[i]!.instrument!;
    if (!c || c.instrument !== ins || seen.has(ins)) return null;
    seen.add(ins);
  }
  let k = 0;
  return pack.map((s) => {
    if (!s.instrument) return s;
    const c = code[k++]!;
    // The move, its name and its words stay the pack's; only the reading of it is code's against the consensus.
    return { ...s, expected: c.expected ?? null, verdict: c.verdict, verdict_reason: c.verdict_reason ?? null };
  });
}

/** The stored word for how a result came in (analyst/src/mca/explainers.py:384; for a brief, brief/consensus.py:729, :741). */
const READ_AS = new Map<unknown, 1 | -1 | 0>([["above", 1], ["hawkish", 1], ["below", -1], ["dovish", -1], ["inline", 0]]);

/**
 * Each step's usual direction for this result: the one place that knows it, in the words the pack uses
 * (explainers.py:310-318). A step of sign 0 has none by rule, whatever the result. For a word known here the others
 * follow from their signs; for another word (mixed, a company's beat) or none, and with no sign, what is stored stands.
 * Stored directions alone are not enough. For a brief, code stores none where a result is in line or the sign is 0, and
 * keeps the stand-in's for a step whose price is held back (consensus.py:669-677); the pack stores none for such a held
 * step (explainers.py:301). Only the direction is set: the move, the verdict and its reason stay as they are.
 */
export function directed(steps: ChainStep[], word: string | null | undefined): ChainStep[] {
  const read = READ_AS.get(word);
  return steps.map((s) => {
    if (!s.instrument || typeof s.sign !== "number") return s;
    if (s.sign === 0) return { ...s, expected: "no fixed direction" };
    return read === undefined ? s : { ...s, expected: read === 0 ? "little change" : s.sign * read > 0 ? "up" : "down" };
  });
}

const JUDGED = ["fits", "against", "flat"];

/** A fired guard: every judged step reads not judged, with the guard's words. Enforced here as well as by code. */
export function guarded(steps: ChainStep[], guard: EventExplainer["guard"]): ChainStep[] {
  if (!guard?.fired) return steps;
  return steps.map((s) => (s.instrument && JUDGED.includes(s.verdict ?? "")
    ? { ...s, verdict: "not_judged", verdict_reason: guard.text?.trim() || "the day's move is far larger than this release usually makes" }
    : s));
}

/** A move today, as a number: without one a step has nothing to be judged against. */
const hasMove = (s: ChainStep) => typeof s.observed?.move === "number" && Number.isFinite(s.observed.move);

/**
 * A step with no move today is never judged, whatever it is read against (the pack's basis, a consensus, the Fed's
 * tone): code guarantees it too, and this is the page's own backstop. Such a step reads plainly "not judged".
 */
export function unobserved(steps: ChainStep[]): ChainStep[] {
  return steps.map((s) => (s.instrument && JUDGED.includes(s.verdict ?? "") && !hasMove(s)
    ? { ...s, verdict: "not_judged", verdict_reason: null }
    : s));
}

/** The size check's words when the index's price is held back: the analyst's own words for it. */
export const INDEX_HELD_TEXT = "not judged: the index's price is held back until confirmed, so the size check could not be run";
/** The size check's words on a company's results when the company's own price is held back. */
export const stockHeldText = (name: string) =>
  `not judged: the price of ${name} is held back until confirmed, so the size check could not be run`;
/** In place of an event's written words, when they were written on a price since held back. */
export const WORDS_HELD_TEXT = "The written note for this event is not shown: it was written when a price it relies on was held back.";

/** The tickers held back today, and the day's names for them. Built once for the day (see heldToday). */
export interface HeldToday { tickers: ReadonlySet<string>; names?: Record<string, unknown> | null }

/**
 * Every ticker whose price is held back until confirmed today, from whichever source the day's pack carries: its
 * data-quality rows (the run's skipped set: no close, a suspect move, or another reason), its complete-day list of
 * stocks with no close, and the analyst's own flags on event steps and on the day's moves. One answer for the whole
 * day page, so a pack written before the analyst flagged held prices reads the same as one written after.
 * Tickers are matched exactly as written.
 */
export function heldToday(pack: Pick<DataPack, "data_quality" | "completeness" | "event_explainers">): ReadonlySet<string> {
  const out = new Set<string>();
  const add = (t: unknown) => { if (typeof t === "string" && t !== "") out.add(t); };
  for (const r of Array.isArray(pack.data_quality) ? pack.data_quality : []) add(r?.ticker);
  const names = pack.completeness?.held_back?.names;
  for (const t of Array.isArray(names) ? names : []) add(t);
  const sec = explainersOf(pack as DataPack);
  for (const e of sec?.items ?? []) for (const s of e.chain?.steps ?? []) if (s.held_back === true) add(s.instrument);
  const moves = sec?.day_moves?.held_back;
  for (const h of Array.isArray(moves) ? moves : []) add(typeof h === "string" ? h : h?.instrument);
  return out;
}

const str = (v: unknown): v is string => typeof v === "string" && v.trim() !== "";

/**
 * The stored sentence that follows a verdict's label on the page, without that label where the sentence opens with it:
 * "mixed: payrolls and the unemployment rate point different ways" stands after "Mixed" as "payrolls and ...". It looks
 * only for the label as printed and a colon, whatever the case; any other sentence stands whole. Null where nothing
 * is left to say.
 */
export function readingAfter(label: string, reading: string | null | undefined): string | null {
  if (!reading || reading === label) return null;
  const lead = `${label}:`;
  return reading.slice(0, lead.length).toLowerCase() === lead.toLowerCase() ? reading.slice(lead.length).trim() || null : reading;
}

export function readEvent(
  e: EventExplainer, section: Pick<EventExplainers, "flat_swings" | "guard">,
  written?: { explainer?: WrittenExplainer; refused?: string[] },
  held?: HeldToday,
): EventReading {
  const w = written?.explainer;
  const code = w?.code ?? null;
  const packSteps = e.chain?.steps ?? [];
  let basis = e.expectations?.basis ?? null;
  let direction = e.direction ?? null;
  let steps = packSteps;
  let guard = e.guard ?? null;
  let flatSwings = section.flat_swings ?? 0.5;
  let consensus: AcceptedConsensus | null = null;
  let fromCode = false;

  // A basis code read from the news: a consensus, or the Fed's tone. Each needs its accepted value.
  const sourced = (code?.basis === "consensus" && code.consensus) || (code?.basis === "tone" && code.fomc_tone);
  if (code && sourced && code.direction?.label) {
    const joined = joinSteps(packSteps, code.steps);
    // Without a chain there is nothing to join, and the value still reads the headline.
    if (joined || (!e.chain && code.steps == null)) {
      basis = code.basis;
      consensus = code.basis === "consensus" ? code.consensus ?? null : null;
      direction = { word: code.direction.word ?? null, label: code.direction.label, reading: null, threshold: code.direction.threshold ?? null };
      steps = joined ?? packSteps;
      guard = code.guard ?? null;
      fromCode = true;
      if (typeof code.flat_swings === "number") flatSwings = code.flat_swings;
    }
  }

  // Whatever it is read against, and before prices are held back: a held step has a usual direction too.
  steps = directed(steps, direction?.word);

  // Prices held back today (see heldToday). A pack written after the analyst flagged held prices marks the held
  // step itself, and its guard was decided without that price: those stand. A pack written before marks nothing,
  // so whatever was read off a held price is not trusted: the guard it decided, and the written words. Which era
  // a pack is from is read from the pack's own fields only (the item's guard, its steps' held_back), never from
  // code's: a brief written after the fix can sit on a pack written before it. An item not shown is left as it is.
  let wordsHeld = false;
  let positionHeld = false;
  const t = held?.tickers;
  const state = rowState(e);
  if (t && t.size > 0 && state !== "withheld") {
    const isHeld = (x: unknown): x is string => typeof x === "string" && t.has(x);
    const flagged = (x: string) => packSteps.some((s) => s.instrument === x && s.held_back === true);
    // A pending item has not reacted, so nothing in its words was read off today's prices.
    if (state === "reacted") for (const s of steps) if (isHeld(s.instrument) && !flagged(s.instrument)) wordsHeld = true;
    steps = steps.map((s) => (isHeld(s.instrument)
      ? { ...s, observed: null, verdict: "not_judged", verdict_reason: null, held_back: true }
      : s));
    if (e.kind === "earnings" && isHeld(e.ticker)) {
      positionHeld = true;
      // Its guard compares the company's own move: decided on a held price, so the item is not judged at all. A
      // pending item has not reacted: it has no guard and nothing read off today's price, so it is left as it is.
      if (state === "reacted" && !flagged(e.ticker)) {
        wordsHeld = true;
        guard = { fired: true, unchecked: true, text: stockHeldText(named(e.ticker, held?.names)) };
      }
    }
    // The index the guard measures, from the pack: code's guard on its own basis, else the event's, else the day's.
    const index = [fromCode ? code?.guard?.index : e.guard?.index, section.guard?.index].find(str);
    // Only an item that reacted has a guard: a pending one has none on any pack, and is never touched here. The
    // pack's own guard says unchecked when it was written after the fix; then it stands as written.
    if (state === "reacted" && isHeld(index) && e.guard?.unchecked !== true) {
      wordsHeld = true;
      guard = { fired: true, unchecked: true, text: INDEX_HELD_TEXT };
    }
  }

  return {
    basis, direction, steps: unobserved(guarded(steps, guard)), guard, flatSwings, consensus,
    guidance: code?.guidance ?? null,
    tone: code?.fomc_tone ?? null,
    refused: written?.refused ?? [],
    words: w && !wordsHeld ? { what_happened: w.what_happened, why_it_mattered: w.why_it_mattered } : null,
    wordsHeld: !!w && wordsHeld,
    positionHeld,
  };
}

/** What each verdict is read against, said with it; null when nothing is judged against anything. */
export function basisTag(r: Pick<EventReading, "basis">, e: EventExplainer): string | null {
  switch (r.basis) {
    case "consensus": return "read against the consensus";
    case "tone": return "read against the news’s reading of the Fed’s tone";
    case "proxy": return "read against the stand-in";
    case "provider_estimate": return `read against ${e.expectations?.note ?? "the provider’s estimate"}`;
    default: return null;
  }
}

/** Guidance and the FOMC's tone in words: "Raised", "Not given", "Hawkish", "As expected". */
export const DIRECTION_WORDS: Record<string, string> = {
  raised: "Raised", maintained: "Maintained", lowered: "Lowered", withdrawn: "Withdrawn", not_given: "Not given",
  hawkish: "Hawkish", dovish: "Dovish", as_expected: "As expected",
};

/** Why a sourced value is missing: the validator refused it, or the verifier couldn't confirm it. Never the value. */
// Guidance is shown when a source states it and is never scored (the planner, 2026-12-01).
export const GUIDANCE_NOTE = "Guidance is shown as the source states it. It isn’t scored: no verdict below is read against it.";

export const REFUSED_TEXT: Record<string, string> = {
  consensus: "A forecast in the news couldn’t be confirmed against its source, so it isn’t used.",
  guidance: "Guidance in the news couldn’t be confirmed against its source, so it isn’t shown.",
  fomc_tone: "A reading of the Fed’s tone in the news couldn’t be confirmed against its source, so it isn’t shown.",
};
