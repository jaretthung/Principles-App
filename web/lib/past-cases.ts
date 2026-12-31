/**
 * Past cases (analyst/schema/past_cases.md): single past days like today's
 * move, each with its price path. One case each, never a rate or a forecast.
 *
 * Pure: the words for every state, and the chart's geometry, so the unit
 * tests read them directly and the server renders the chart with no script.
 */
import type { CaseEarnings, CaseEvent, CaseWindow, PastCase, PastCases, PriceHistory } from "./types";
import { CAUSE_TYPES, type Basis, type CauseType, type Segment, type WrittenSource } from "./written";
import { NA, delta, dollars, longDate, mediumDate, movedBy, num, pct } from "./format";
import { ITS_SWING, ONE_DAY_SWING, movedTimesText, sizeText, timesText } from "./swings";

/** A case's id in the URL (?case=): ticker and day, e.g. "TXN-2018-01-24". */
export const caseKey = (c: Pick<PastCase, "ticker" | "date">) => `${c.ticker}-${c.date}`;

/** The case the URL asks for, else the first (the analyst lists own cases first, largest move first). */
export function selectedIndex(items: PastCase[], param: string | null | undefined): number {
  const i = param ? items.findIndex((c) => caseKey(c) === param) : -1;
  return i >= 0 ? i : 0;
}

export function relationText(c: Pick<PastCase, "relation" | "group">): string {
  switch (c.relation) {
    case "own": return "its own past day";
    case "industry_peer": return c.group ? `industry peer, ${c.group}` : "industry peer";
    case "sector_peer": return c.group ? `sector peer, ${c.group}` : "sector peer";
    case "fund_stand_in": return c.group ? `a large holding of the ${c.group} fund` : "a large holding of the fund";
    default: return c.relation;
  }
}

/**
 * How many cases, and whose days they are. The list with their names is folded, so the line says it: without that,
 * six cases of which three are other companies' read as six of the card's own.
 */
export function casesLine(items: Pick<PastCase, "relation">[], ticker: string | null | undefined, date: string): string {
  const n = items.length;
  const own = items.filter((c) => c.relation === "own").length;
  const theirs = n - own;
  const itself = ticker ? `${ticker}’s own` : "its own";
  const head = `${n} past ${n === 1 ? "day" : "days"}`;
  const like = `with a move like the one on ${mediumDate(date)}`;
  if (theirs === 0) return `${head} of ${itself} ${like}.`;
  const held = items.every((c) => c.relation === "own" || c.relation === "fund_stand_in");
  if (own === 0) {
    const fund = ticker ? `the ${ticker} fund` : "the fund";
    const whose = held ? (n === 1 ? `a large holding of ${fund}` : `large holdings of ${fund}`) : n === 1 ? "another stock" : "other stocks";
    return `${head} of ${whose} ${like}.`;
  }
  const others = held ? `its large ${theirs === 1 ? "holding" : "holdings"}` : theirs === 1 ? "another stock" : "other stocks";
  return `${head} ${like}: ${own} of ${itself} and ${theirs} of ${others}.`;
}

/**
 * The least size the search starts from, in usual daily swings, and what the pack stores when the day's move is under
 * it: MIN_TODAY and for_card's note, analyst/src/mca/stats/past_cases.py:62 and :458. A unit test reads both there.
 */
export const SEARCH_STARTS = 2;
export const UNDER_THE_START = `today's move is under ${SEARCH_STARTS} usual daily swings: no similar-move base`;

/**
 * Why no past day is listed, where the reason is that the day's own price move was too small to search from: a card can
 * be here for its volume or a streak, and the stored note does not say what the search goes by. Null for any other
 * stored note and where the day's size is not stored: those are shown as stored.
 *
 * "About": the search reads a finer figure (_Series.z, taken from the median move) than the size stored here (window(),
 * counted from zero, two decimals), so near the start the two can differ. A size that prints as the start or more is
 * said to be just under it.
 */
export function noneLine(cases: Pick<PastCases, "note" | "today">, ticker: string | null | undefined): string | null {
  if (cases.note !== UNDER_THE_START || !ticker) return null;
  const size = cases.today?.swings?.[cases.today.offsets.indexOf(0)];
  if (typeof size !== "number" || !Number.isFinite(size)) return null;
  const its = Number(num(Math.abs(size), 1)) >= SEARCH_STARTS ? "just under that" : `${sizeText(size)} that day`;
  return `None shown. The search goes by the size of the day’s price move and starts from about ${SEARCH_STARTS} usual daily swings; ${ticker}’s was ${its}.`;
}

/** How far back the event data reaches: an older case with no event is "not known", never "none". */
export const EVENT_HISTORY_DAYS = 730;

const daysBetween = (a: string, b: string) => (Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000;

export interface EarningsLines {
  /** "EPS $1.10 against Finnhub's EPS estimate of $1.00: beat Finnhub's estimate." The verdict is the pack's label, as given. */
  eps: string;
  /** Which session could first react, from the pack. */
  reaction: string | null;
  /** What the EPS figures are (adjusted or GAAP is not stated). */
  note: string | null;
  source: { name: string; url: string | null } | null;
}

export type EventLine =
  | { kind: "event"; text: string; earnings?: EarningsLines }
  | { kind: "none"; text: string }
  | { kind: "unknown"; text: string };

// EPS in dollars: the shared formatter, so a figure that prints as zero is "$0.00", never "−$0.00".
const money = (x: number) => dollars(x);
const capitalise = (t: string) => t.charAt(0).toUpperCase() + t.slice(1);
const stop = (t: string) => (/[.!?]$/.test(t) ? t : `${t}.`);

/**
 * "before the open", "after the close", "at 10:00 ET". `results`: the event is a company's results, whose feed's
 * "during market hours" is stored as 12:00: said in those words, as the events band says it, not as a clock time.
 */
export function whenText(time: string | null | undefined, results = false): string | null {
  if (!time) return null;
  const t = time.trim().toLowerCase();
  if (t === "bmo") return "before the open";
  if (t === "amc") return "after the close";
  if (results && t === "12:00") return "during market hours";
  return /^\d{1,2}:\d{2}$/.test(t) ? `at ${t} ET` : null;
}

function earningsLines(e: CaseEarnings): EarningsLines {
  const estimate = e.estimate_note || "the estimate";
  const has = (x: number | null | undefined): x is number => typeof x === "number" && Number.isFinite(x);
  let eps: string;
  if (has(e.eps_actual) && has(e.eps_estimate)) eps = `EPS ${money(e.eps_actual)} against ${estimate} of ${money(e.eps_estimate)}`;
  else if (has(e.eps_actual)) eps = `EPS ${money(e.eps_actual)}; no ${estimate} stored`;
  else if (has(e.eps_estimate)) eps = `${capitalise(estimate)} ${money(e.eps_estimate)}; no reported EPS stored`;
  else eps = "No EPS figures stored";
  eps = e.label ? `${eps}: ${stop(e.label)}` : stop(eps);
  if (!e.label && e.missing) eps = `${eps} ${stop(capitalise(e.missing))}`;
  return {
    eps,
    reaction: e.reaction?.note ? stop(capitalise(e.reaction.note)) : null,
    note: e.eps_note ? stop(e.eps_note) : null,
    source: e.source ? { name: e.source, url: e.source_url ?? null } : null,
  };
}

/** What was on the case's day, from the pack. `asOf` is the pack's day. */
export function eventLine(event: CaseEvent | null, caseDate: string, asOf: string): EventLine {
  if (!event) {
    return daysBetween(caseDate, asOf) > EVENT_HISTORY_DAYS
      ? { kind: "unknown", text: "Not known: the event data does not reach back that far." }
      : { kind: "none", text: "No scheduled event or company result stored for that day." };
  }
  const when = [event.date && event.date !== caseDate ? mediumDate(event.date) : null, whenText(event.time_et, Boolean(event.earnings))].filter(Boolean).join(", ");
  const line: EventLine = { kind: "event", text: stop(when ? `${event.name}, ${when}` : event.name) };
  if (event.earnings) line.earnings = earningsLines(event.earnings);
  return line;
}

/** What happened next, against the case's usual daily swing: one day's swing over 5 and 20 days too, and said so. */
export function outcomeLines(c: PastCase): { h: number; text: string }[] {
  return ([[1, c.outcome.swings_1], [5, c.outcome.swings_5], [20, c.outcome.swings_20]] as const).map(([h, v]) => ({
    h, text: typeof v === "number" ? movedTimesText(v, h === 1 ? ITS_SWING : ONE_DAY_SWING) : "not known yet",
  }));
}

export function outcomeWords(c: PastCase): string {
  if (c.outcome.pending) return "What came next is not known yet: the case is too recent.";
  if (c.outcome.follow) return "Over the next 5 trading days it kept going the same way.";
  if (c.outcome.give_back) return "Over the next 5 trading days it gave the move back.";
  return "Over the next 5 trading days it neither kept going nor gave the move back.";
}

/**
 * The day's move: "fell 8.50%, 10.9 times its usual daily swing", with the pack's
 * note when the size overstates it. On a market day, net of its benchmark too;
 * when the benchmark itself traded away from its holdings that day, net of the
 * index instead.
 */
export function moveLine(c: PastCase): string {
  // The verb follows the move as printed: one that prints as 0.00% "was unchanged", the wording movedBy() has app-wide.
  const times = `${timesText(c.move.z)}${c.swing_note ? ` (${c.swing_note})` : ""}`;
  // Without the return, its size alone.
  const base = Number.isFinite(c.move.return) ? `${movedBy(c.move.return)}, ${times}` : `moved by ${times}`;
  if (!c.market_day || !c.move.benchmark) return base;
  if (typeof c.move.net_of_index === "number") {
    return `${base}; the whole market moved hard that day, and ${c.move.benchmark} traded away from its index, so net of the index it was ${pct(c.move.net_of_index)}`;
  }
  if (typeof c.move.net_return === "number") {
    return `${base}; the whole market moved hard that day, so net of ${c.move.benchmark} it was ${pct(c.move.net_return)}`;
  }
  return base;
}

/**
 * "That day XLK rose 0.91%.": the fund the case's move is measured against, from the stored return. Null without
 * one, and on a day that fund parted from its index: the move is then net of the index, and the case's own notice
 * gives both returns.
 */
export function fundLine(c: PastCase): string | null {
  const { benchmark, benchmark_return: ret, net_of_index: netOfIndex } = c.move;
  if (!benchmark || benchmark === c.ticker || typeof ret !== "number" || !Number.isFinite(ret)) return null;
  return typeof netOfIndex === "number" ? null : `That day ${benchmark} ${movedBy(ret)}.`;
}

/** `named`: how the page writes a ticker (lib/names.ts, namedOn). */
export const caseTitle = (c: PastCase, named: (ticker: string) => string) => `${named(c.ticker)}, ${longDate(c.date)}`;
export const caseShort = (c: PastCase) => `${c.ticker} ${mediumDate(c.date)}`;

// ---------- Researched causes: case_studies, read by (ticker, day) ----------

/**
 * A case_studies row as the page selects it (analyst/schema/past_cases.md,
 * "Reading the research"): never the model, usage or cost columns.
 * `superseded_*` come with migration 20261201001000.
 */
export interface CaseStudy {
  ticker: string;
  day: string;
  research: unknown;
  sources: unknown;
  ok: boolean | null;
  research_version?: string | null;
  researched_at?: string | null;
  hindsight?: boolean | null;
  superseded_at?: string | null;
  superseded_reason?: string | null;
}

/**
 * The columns the page may select, `ok` from the stored generated column
 * `validator_ok` (migration 20261201001100). Nothing else: the full
 * validator is not granted to the browser (20261201001200).
 */
export const CASE_STUDY_COLUMNS = [
  "ticker", "day", "research", "sources", "ok:validator_ok", "research_version", "researched_at", "hindsight",
  "superseded_at", "superseded_reason",
] as const;

/** A source the research used. `later`: published more than three days after the day. */
export interface ResearchSource extends WrittenSource {
  later: boolean;
}

/** A researched cause, ready to show: the same parts as a brief card's cause. */
export interface ResearchedCause {
  basis: Basis;
  /** What the sources say, its [N] turned into citations. Empty unless the basis is reported. */
  reported: Segment[];
  /** The research's own reading, shown under READING_LABEL. */
  reading: Segment[];
  cause_type: CauseType | null;
  sources: ResearchSource[];
  /** The date part, YYYY-MM-DD, or null. */
  researched_at: string | null;
}

export const RESEARCH_BASIS_TEXT: Record<Basis, string> = {
  reported: "Cause reported by a cited source",
  inferred: "Cause inferred, not confirmed by a source",
  unexplained: "No cause found",
};
export const READING_LABEL = "Our reading, not confirmed by a source";

const BASES: readonly string[] = ["reported", "inferred", "unexplained"];
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const httpUrl = (v: unknown): v is string => typeof v === "string" && /^https?:\/\/[^\s]+$/i.test(v);
const isoDay = (v: unknown) => (typeof v === "string" && /^\d{4}-\d{2}-\d{2}/.test(v) ? v.slice(0, 10) : null);

/** Plain text citing sources as [N] (1-based), as segments: a [N] with no such source stays text. */
export function citedText(text: string, nSources: number): Segment[] {
  const out: Segment[] = [];
  for (const part of text.split(/(\[\d+\])/)) {
    if (!part) continue;
    const m = /^\[(\d+)\]$/.exec(part);
    const n = m ? Number(m[1]) : NaN;
    out.push(n >= 1 && n <= nSources ? { text: part, format: "source", value: n } : { text: part });
  }
  return out;
}

/**
 * The cause as the page shows it, or null when the record is not in a shape
 * it can show (then the page says so, and shows none of it). A source with no
 * web link is kept, unlinked, so the [N] still count from 1.
 */
export function researchedCause(research: unknown, sources: unknown, researchedAt: unknown): ResearchedCause | null {
  if (!isObj(research)) return null;
  const { basis, reported, reading, cause_type } = research;
  if (typeof basis !== "string" || !BASES.includes(basis)) return null;
  if ((reported != null && typeof reported !== "string") || (reading != null && typeof reading !== "string")) return null;
  const list: ResearchSource[] = (Array.isArray(sources) ? sources : []).map((raw) => {
    const s = isObj(raw) ? raw : {};
    return {
      url: httpUrl(s.url) ? s.url : "",
      title: typeof s.title === "string" && s.title.trim() ? s.title : "Untitled",
      publisher: typeof s.publisher === "string" && s.publisher.trim() ? s.publisher : null,
      published: isoDay(s.date),
      gist: typeof s.gist === "string" ? s.gist : null,
      later: s.later === true,
    };
  });
  const rep = basis === "reported" ? (reported ?? "").trim() : "";
  // A reported cause with nothing that says it would read as an empty claim.
  if (basis === "reported" && !rep) return null;
  return {
    basis: basis as Basis,
    reported: rep ? citedText(rep, list.length) : [],
    reading: (reading ?? "").trim() ? citedText((reading as string).trim(), list.length) : [],
    cause_type: typeof cause_type === "string" && (CAUSE_TYPES as readonly string[]).includes(cause_type) ? cause_type as CauseType : null,
    sources: list,
    researched_at: isoDay(researchedAt),
  };
}

export type CauseState =
  | { state: "researched"; cause: ResearchedCause }
  | { state: "withdrawn"; reason: string | null }
  | { state: "failed" }
  | { state: "unreadable" }
  | { state: "none" };

/**
 * Which state a case's cause is in (the pack's attach_research): withdrawn
 * whatever its checks found; shown only when its checks passed; otherwise the
 * status, never the research. The case_studies row is the only source: a
 * cause the pack itself carries is ignored, since it could not follow a later
 * withdrawal, and with no row (or a failed read) the case is not researched.
 */
export function causeState(study: CaseStudy | null | undefined): CauseState {
  if (study) {
    if (study.superseded_at) {
      const r = typeof study.superseded_reason === "string" ? study.superseded_reason.trim() : "";
      return { state: "withdrawn", reason: r || null };
    }
    if (study.ok !== true) return { state: "failed" };
    const cause = researchedCause(study.research, study.sources, study.researched_at);
    return cause ? { state: "researched", cause } : { state: "unreadable" };
  }
  return { state: "none" };
}

export const CAUSE_STATE_TEXT = {
  none: "Not researched yet.",
  failed: "Researched, but the write-up did not pass the checks, so it is not shown.",
  unreadable: "Researched, but the write-up is not in a form this page can show, so it is not shown.",
  withdrawn: "Researched, then withdrawn as wrong, so it is not shown.",
  researched: "Researched later, with hindsight",
} as const;

/** "Researched later, with hindsight, on Dec 1, 2026." */
export const researchedLine = (c: ResearchedCause) =>
  `${CAUSE_STATE_TEXT.researched}${c.researched_at ? `, on ${mediumDate(c.researched_at)}` : ""}.`;

// ---------- The aligned chart: sessions −5…+20, % (or usual swings) from the day before ----------

export type Unit = "pct" | "swings";

/**
 * The plot is drawn in a 1000 × 1000 box stretched to its container
 * (preserveAspectRatio="none", strokes that don't scale), so its labels can be
 * HTML at the page's own type size on any width, placed by percentage.
 */
export const PLOT = 1000;

export interface Scale {
  x: (offset: number) => number;
  y: (v: number) => number;
  ticks: number[];
  xTicks: number[];
  minX: number;
  maxX: number;
}

/** Round step for about five ticks across a span. */
function niceStep(span: number): number {
  const raw = span / 5;
  const p = 10 ** Math.floor(Math.log10(raw));
  const m = raw / p;
  return (m <= 1 ? 1 : m <= 2 ? 2 : m <= 2.5 ? 2.5 : m <= 5 ? 5 : 10) * p;
}

const values = (w: CaseWindow, unit: Unit) => (unit === "pct" ? w.pct : w.swings);

/** One scale for every line in a unit, so lines are compared on the same axes. */
export function scaleFor(windows: CaseWindow[], unit: Unit, extra: (number | null)[][] = []): Scale {
  const all = [...windows.flatMap((w) => values(w, unit)), ...extra.flat()].filter((v): v is number => typeof v === "number" && Number.isFinite(v));
  let lo = Math.min(0, ...all);
  let hi = Math.max(0, ...all);
  if (hi - lo < 1e-9) { lo -= 1; hi += 1; }
  const step = niceStep(hi - lo);
  lo = Math.floor(lo / step) * step;
  hi = Math.ceil(hi / step) * step;
  const ticks: number[] = [];
  for (let t = lo; t <= hi + step / 2; t += step) ticks.push(Number(t.toFixed(6)));
  const offs = windows.flatMap((w) => w.offsets);
  const minX = Math.min(-5, ...offs);
  const maxX = Math.max(20, ...offs);
  const xTicks: number[] = [];
  for (let t = Math.ceil(minX / 5) * 5; t <= maxX; t += 5) xTicks.push(t);
  return {
    x: (o) => ((o - minX) / (maxX - minX)) * PLOT,
    y: (v) => ((hi - v) / (hi - lo)) * PLOT,
    ticks, xTicks, minX, maxX,
  };
}

/** An SVG path through a window's values; a gap where a value is missing. */
export function pathOf(offsets: number[], vals: (number | null)[], s: Scale): string {
  let d = "";
  let pen = false;
  offsets.forEach((o, i) => {
    const v = vals[i];
    if (typeof v !== "number" || !Number.isFinite(v)) { pen = false; return; }
    d += `${pen ? "L" : "M"}${s.x(o).toFixed(1)},${s.y(v).toFixed(1)}`;
    pen = true;
  });
  return d;
}

/** The last drawn point of a window, for its end dot. */
export function endOf(offsets: number[], vals: (number | null)[]): { o: number; v: number } | null {
  for (let i = vals.length - 1; i >= 0; i--) {
    const v = vals[i];
    if (typeof v === "number" && Number.isFinite(v)) return { o: offsets[i]!, v };
  }
  return null;
}

export function tickText(v: number, unit: Unit): string {
  const body = v === 0 ? "0" : delta(v, Number.isInteger(v) ? 0 : 1);
  return unit === "pct" ? `${body}%` : body;
}

/** "the day", "−5", "+10": sessions from the case's day. */
export const sessionText = (o: number) => (o === 0 ? "the day" : delta(o, 0));

/** A value at a session for the numbers table. */
export function valueText(v: number | null | undefined, unit: Unit): string {
  if (typeof v !== "number" || !Number.isFinite(v)) return NA;
  const body = Number(v.toFixed(2)) === 0 ? "0.00" : delta(v, 2);
  return unit === "pct" ? `${body}%` : body;
}

// ---------- The long chart: the whole stored history, weekly, with every similar day marked ----------

export interface HistoryScale {
  log: boolean;
  x: (i: number) => number;
  y: (v: number) => number;
  ticks: number[];
  /** Index of the first week of each labelled year. */
  years: { i: number; year: number }[];
}

const MANTISSAS = [[1, 2, 5], [1], [1, 1.5, 2, 2.5, 3, 4, 5, 6, 8]];

/** Round price ticks between lo and hi, about three to seven of them, for a log axis. */
export function logTicks(lo: number, hi: number): number[] {
  const kLo = Math.floor(Math.log10(lo));
  const kHi = Math.ceil(Math.log10(hi));
  const pick = (ms: number[]) => {
    const out: number[] = [];
    for (let k = kLo; k <= kHi; k++) for (const m of ms) {
      const t = Number((m * 10 ** k).toPrecision(6));
      if (t >= lo && t <= hi) out.push(t);
    }
    return out;
  };
  const base = pick(MANTISSAS[0]!);
  if (base.length > 7) return pick(MANTISSAS[1]!);
  if (base.length < 3) return pick(MANTISSAS[2]!);
  return base;
}

/**
 * A log price scale when every close is positive (years of prices differ by
 * multiples, and equal moves should look equal), else a plain one.
 */
export function historyScale(dates: string[], closes: number[]): HistoryScale {
  const ok = closes.filter((v) => Number.isFinite(v));
  const log = ok.length > 0 && ok.every((v) => v > 0);
  let lo = Math.min(...ok);
  let hi = Math.max(...ok);
  if (!(hi > lo)) { lo = lo * 0.9 - 1e-9; hi = hi * 1.1 + 1e-9; }
  const f = log ? Math.log10 : (v: number) => v;
  // A little room above and below the line.
  const pad = (f(hi) - f(lo)) * 0.06;
  const fLo = f(lo) - pad;
  const fHi = f(hi) + pad;
  const n = Math.max(dates.length - 1, 1);
  const first = Number(dates[0]?.slice(0, 4));
  const last = Number(dates[dates.length - 1]?.slice(0, 4));
  const span = Math.max(last - first, 1);
  const step = [1, 2, 5, 10, 20].find((st) => span / st <= 6) ?? 25;
  const years: { i: number; year: number }[] = [];
  let seen = -1;
  dates.forEach((d, i) => {
    const y = Number(d.slice(0, 4));
    if (y !== seen) {
      seen = y;
      // The first year always, at the left edge; then every step-th year, not crowding it.
      if (i === 0) years.push({ i, year: y });
      else if (y % step === 0 && y - first >= step / 2) years.push({ i, year: y });
    }
  });
  let ticks: number[];
  if (log) ticks = logTicks(lo, hi);
  else {
    const st = niceStep(hi - lo);
    ticks = [];
    for (let t = Math.ceil(lo / st) * st; t <= hi; t += st) ticks.push(Number(t.toFixed(6)));
  }
  return {
    log,
    x: (i) => (i / n) * PLOT,
    y: (v) => ((fHi - f(v)) / (fHi - fLo)) * PLOT,
    ticks,
    years,
  };
}

/** The line through the weekly closes. */
export function historyPath(closes: number[], s: HistoryScale): string {
  let d = "";
  let pen = false;
  closes.forEach((v, i) => {
    if (!Number.isFinite(v) || (s.log && v <= 0)) { pen = false; return; }
    d += `${pen ? "L" : "M"}${s.x(i).toFixed(1)},${s.y(v).toFixed(1)}`;
    pen = true;
  });
  return d;
}

/** A marker's case id ("TXN:2018-01-24") as the list's key ("TXN-2018-01-24"). */
export const markerCaseKey = (id: string | null) => (id ? id.replace(":", "-") : null);

/**
 * The closes as percents of the latest one (100 = now). They are adjusted for dividends and splits, so in dollars the
 * early ones would be prices nobody paid. Empty when there is no positive latest close to measure against.
 */
export function ofLatest(closes: number[]): number[] {
  const last = closes[closes.length - 1];
  return typeof last === "number" && Number.isFinite(last) && last > 0 ? closes.map((v) => (v / last) * 100) : [];
}

/** The long chart's marks: a marked day whose point is on the line. The chart draws them and the block under it says how many. */
export function marksOn(history: PriceHistory): { m: PriceHistory["markers"][number]; i: number; close: number }[] {
  const closes = ofLatest(history.closes);
  const at = new Map(history.dates.map((d, i) => [d, i] as const));
  return history.markers.flatMap((m) => {
    const i = at.get(m.point);
    const close = i === undefined ? undefined : closes[i];
    return i === undefined || close === undefined ? [] : [{ m, i, close }];
  });
}

/** Whether a card's long chart is drawn: it stands with the past cases, and needs a line to mark. */
export const drawsHistory = (history: PriceHistory | null | undefined, ticker: string | null | undefined): history is PriceHistory =>
  Boolean(history && ticker && history.dates.length > 1);

/** "1,000%", "20%", "0.05%": a tick on the long chart. */
export const shareText = (v: number): string =>
  `${v.toLocaleString("en-US", v >= 1 ? { maximumFractionDigits: 1 } : { maximumSignificantDigits: 2 })}%`;
