/**
 * What /principles draws from the library board, in words and positions: each
 * number is a stored one (analyst/schema/library_and_sectors.md, library/2),
 * placed on a shared 0–100% axis or printed as given. Nothing here counts,
 * averages or tests anything; a rate is shown only where the board gives one.
 *
 * library/1 boards stay readable: they have no ranges, no cases and no links,
 * and each of those is simply not drawn.
 */
import { mediumDate, num } from "./format";
import { isLink, linkResult } from "./release-links";
import {
  isForward, type CardLink, type Claim, type ForwardEntry, type Interval, type LibraryBoard, type Outcome, type Panel,
  type Quantiles, type RegimeBucket,
} from "./library";

/** A fraction as a whole percent: 0.5152 → "52%". */
const pct = (x: number) => `${Math.round(x * 100)}%`;
const isNum = (x: unknown): x is number => typeof x === "number" && Number.isFinite(x);
const isInterval = (x: unknown): x is Interval => Array.isArray(x) && x.length === 2 && isNum(x[0]) && isNum(x[1]);

/**
 * The claim's frozen history: the board's copy (library/2: ranges and cases) over the version's own row (the median,
 * middle half and p-value live only there). Both are the same stored numbers; the board's never recomputes them.
 */
export function historyOf(c: Claim): Panel | null {
  const e = isForward(c.entry ?? undefined) ? (c.entry as ForwardEntry) : null;
  if (e?.history && c.v.history) return { ...c.v.history, ...e.history };
  return e?.history ?? c.v.history ?? null;
}

export const sinceOf = (c: Claim): Panel | null =>
  isForward(c.entry ?? undefined) ? (c.entry as ForwardEntry).since_added ?? null : null;

/** One line of a claim's track: marks on 0–100 (each a stored value × 100) and the words beside them. */
export interface TrackLine {
  state: "scored" | "too_few" | "none" | "error";
  /** The hit rate (the dot) and the base rate (the tick), both on 0–100; null when not drawn. */
  dot: number | null;
  tick: number | null;
  /** The 50% and 95% ranges on 0–100, library/2 only. */
  ci50: Interval | null;
  ci95: Interval | null;
  text: string;
  /** The same for a screen reader, ranges included. */
  said: string;
}

const scale = (x: Interval | null | undefined): Interval | null => (isInterval(x) ? [x[0] * 100, x[1] * 100] : null);
const rangeSaid = (x: Interval) => `${Math.round(x[0] * 100)} to ${pct(x[1])}`;

/**
 * A panel as one track line, after its label ("History", "Since added"): "17 of 33 · 52% · base 44% of 140 days".
 * With too few cases nothing is drawn and no hits are counted: "6 cases, too few for a rate"; with none since added,
 * "no cases since Jun 30, 2022".
 */
export function trackLine(
  which: "history" | "since", p: Panel | null | undefined, o: { since?: string | null; error?: string | null; absent?: string } = {},
): TrackLine {
  const label = which === "history" ? "History" : "Since added";
  const quiet = (state: TrackLine["state"], text: string): TrackLine =>
    ({ state, dot: null, tick: null, ci50: null, ci95: null, text, said: `${label}: ${text}.` });
  if (o.error) return quiet("error", `not computed tonight: ${o.error}`);
  if (!p) return quiet("none", o.absent ?? "not computed");
  if (p.n === 0) {
    const since = p.since ?? o.since;
    return quiet("none", which === "since" && since ? `no cases since ${mediumDate(since)}` : "no cases yet");
  }
  if (p.too_few || !isNum(p.hit_rate)) {
    return quiet("too_few", `${num(p.n, 0)} ${p.n === 1 ? "case" : "cases"}, too few for a rate`);
  }
  const hits = isNum(p.hits) ? `${num(p.hits, 0)} of ${num(p.n, 0)}` : `${num(p.n, 0)} cases`;
  const base = isNum(p.base_rate)
    ? `base ${pct(p.base_rate)}${isNum(p.base_n) ? ` of ${num(p.base_n, 0)} days` : ""}`
    : "no base rate";
  const ci50 = isInterval(p.ci50) ? p.ci50 : null, ci95 = isInterval(p.ci95) ? p.ci95 : null;
  const ranges = [ci50 && `50% range ${rangeSaid(ci50)}`, ci95 && `95% range ${rangeSaid(ci95)}`].filter(Boolean).join(", ");
  const heldSaid = isNum(p.hits) ? `held in ${num(p.hits, 0)} of ${num(p.n, 0)} cases, ${pct(p.hit_rate)}` : `held in ${pct(p.hit_rate)} of ${num(p.n, 0)} cases`;
  return {
    state: "scored",
    dot: p.hit_rate * 100,
    tick: isNum(p.base_rate) ? p.base_rate * 100 : null,
    ci50: scale(ci50),
    ci95: scale(ci95),
    text: `${hits} · ${pct(p.hit_rate)} · ${base}`,
    said: `${label}: ${heldSaid}${ranges ? `; ${ranges}` : ""}. ${isNum(p.base_rate) ? `Base rate ${pct(p.base_rate)}${isNum(p.base_n) ? ` of ${num(p.base_n, 0)} days` : ""}` : "No base rate"}.`,
  };
}

/** A claim's two track lines on the index: its history, then since added. */
export function claimTracks(c: Claim, boardShown: boolean): { history: TrackLine; since: TrackLine } {
  const e = isForward(c.entry ?? undefined) ? (c.entry as ForwardEntry) : null;
  return {
    history: trackLine("history", historyOf(c), { error: c.v.history_error }),
    since: trackLine("since", sinceOf(c), {
      since: c.v.added,
      error: e?.error,
      absent: boardShown ? "not on tonight’s board" : "tonight’s board isn’t available",
    }),
  };
}

/** A regime row on the shared axis: a rate only from enough cases, "n = 4, too few for a rate" otherwise. */
export function regimeLine(b: RegimeBucket): { dot: number | null; ci50: Interval | null; ci95: Interval | null; text: string } {
  if (b.too_few || !isNum(b.hit_rate)) return { dot: null, ci50: null, ci95: null, text: `n = ${num(b.n, 0)}, too few for a rate` };
  const held = isNum(b.hits) ? `${num(b.hits, 0)} of ${num(b.n, 0)}` : `n = ${num(b.n, 0)}`;
  return { dot: b.hit_rate * 100, ci50: scale(b.ci50), ci95: scale(b.ci95), text: `${held} · ${pct(b.hit_rate)}` };
}

/** The board's evidence label for the row ("thin history, few cases since added"), as stored. */
export const evidenceOf = (c: Claim): string | null => {
  const e = isForward(c.entry ?? undefined) ? (c.entry as ForwardEntry) : null;
  const t = e?.evidence?.label;
  return typeof t === "string" && t.trim() ? t.trim() : null;
};

/**
 * The side a case's move is judged against, from the version's stored `test_spec.expect`: a label lookup, never
 * read from the cases. "up"/"over" are moves above zero, "down"/"under" below. The words are the board's stored
 * `expect_words` ("higher", "XLY behind SPY"); a board written before 2026-12-03 has none, and the words then name
 * the stored target and benchmark when the board gives them.
 */
export function expectSide(c: Claim): { sign: 1 | -1; words: string } | null {
  const x = c.v.test_spec?.expect;
  const e = isForward(c.entry ?? undefined) ? (c.entry as ForwardEntry) : null;
  const stored = typeof e?.expect_words === "string" ? e.expect_words.trim() : "";
  const t = e?.funds?.target, b = e?.funds?.benchmark;
  const side = (sign: 1 | -1, fallback: string) => ({ sign, words: stored || fallback });
  if (x === "up") return side(1, "higher");
  if (x === "down") return side(-1, "lower");
  if (x === "over") return side(1, t && b ? `${t} ahead of ${b}` : "ahead of its benchmark");
  if (x === "under") return side(-1, t && b ? `${t} behind ${b}` : "behind its benchmark");
  return null;
}

/**
 * Where a panel's p-value would be, when it has none: the board's stored reason ("Since added, no p-value: the
 * target never moved the expected way on a comparable day, …"). Only for a panel with a rate: with too few cases the
 * track already says so, and no p is ever shown there.
 */
export function pReason(which: "history" | "since", p: Panel | null | undefined): string | null {
  if (!p || p.too_few || !isNum(p.hit_rate) || isNum(p.p_value_vs_base)) return null;
  const r = typeof p.p_value_reason === "string" ? p.p_value_reason.trim().replace(/\.$/, "") : "";
  return r ? `${which === "history" ? "History" : "Since added"}, no p-value: ${r}.` : null;
}

/**
 * Which of the theme tables carries the link to what the labels mean: the first with an evidence label, in page order
 * (-1: none, or no rubric to link to). Not always the first table: it may have no label.
 */
export function labelsTableIndex(tables: { claims: Claim[] }[], rubric: string | null): number {
  return rubric ? tables.findIndex((g) => g.claims.some((c) => evidenceOf(c))) : -1;
}

/** The cases the detail draws, by sample; a sample over 150 cases has its stored quantiles instead of each case. */
export interface Cases {
  history: { outcomes: Outcome[] | null; quantiles: Quantiles | null; n: number };
  since: { outcomes: Outcome[]; n: number };
  /** Why there is no chart: the history did not recompute (the stored reason), or the board keeps no cases. */
  none: string | null;
}

export const QUANTILE_NOTE = "Over 150 cases the stored data gives the distribution, not each case.";
export const NO_CASES_TEXT = "The case list isn’t stored for this board.";

export function casesOf(c: Claim): Cases {
  const h = historyOf(c), s = sinceOf(c);
  const hq = h?.quantiles && Array.isArray(h.quantiles.values) && h.quantiles.values.length > 0 ? h.quantiles : null;
  const ho = Array.isArray(h?.outcomes) ? h!.outcomes! : null;
  const so = Array.isArray(s?.outcomes) ? s!.outcomes! : [];
  const check = typeof h?.check === "string" && h.check !== "ok" ? h.check : null;
  const none = check ?? (ho === null && hq === null && !Array.isArray(s?.outcomes) ? NO_CASES_TEXT : null);
  return { history: { outcomes: check ? null : ho, quantiles: check ? null : hq, n: h?.n ?? 0 }, since: { outcomes: so, n: s?.n ?? 0 }, none };
}

/** The count sentence: "17 of 33 cases went the expected way (52%)." Nothing is counted here. */
export function countSentence(p: Panel | null | undefined): string | null {
  if (!p || p.too_few || !isNum(p.hit_rate) || p.n === 0) return null;
  const held = isNum(p.hits) ? `${num(p.hits, 0)} of ${num(p.n, 0)} cases` : `${pct(p.hit_rate)} of ${num(p.n, 0)} cases`;
  return `${held} went the expected way${isNum(p.hits) ? ` (${pct(p.hit_rate)})` : ""}.`;
}

export function baseSentence(p: Panel | null | undefined): string | null {
  if (!p || !isNum(p.base_rate)) return null;
  return `Base rate: ${pct(p.base_rate)}${isNum(p.base_n) ? ` of ${num(p.base_n, 0)}` : ""} ${p.base_label ?? "comparable days"}.`;
}

/* ---------------------------------------------------------------- Today */

/** One release and the principles it tested, in the board's order. */
export interface ReleaseGroup { key: string; name: string; lines: { claim: Claim; fired: boolean; result: string; sides: boolean }[] }
/** One card and the principles tied to it through its ticker. */
export interface CardGroup { card: string; name: string; lines: { claim: Claim; text: string }[] }

export type Links<T> = { state: "list"; items: T[] } | { state: "error" } | { state: "none" };

const isStr = (x: unknown): x is string => typeof x === "string" && x.length > 0;
const isCardLink = (l: unknown): l is CardLink => !!l && typeof l === "object"
  && isStr((l as CardLink).card) && isStr((l as CardLink).claim) && isStr((l as CardLink).key) && typeof (l as CardLink).fired === "boolean";

/**
 * A list the board looked for ([]), could not ("not available tonight"), or never had (library/1). A list with one
 * row the page can't read is "not available tonight" too, said in the server log: a reading aid never costs the
 * reader the board, and a list is never shown with a row quietly missing.
 */
function linksState(board: LibraryBoard, key: "card_links" | "release_links"): "list" | "error" | "none" {
  if (!(key in board)) return "none";
  const rows: unknown = board[key];
  if (!Array.isArray(rows)) return "error";
  if (!rows.every(key === "card_links" ? isCardLink : isLink)) {
    console.warn(`[${key}] ${board.asof}: a row without a claim, key or fired flag; shown as not available`);
    return "error";
  }
  return "list";
}

/**
 * Reader names for the releases a principle can be tested by, for a board written before 2026-12-03 (no stored
 * `name`; the stored name always wins): the names the events band prints for these keys, as the analyst's
 * analyst/src/mca/explainers.toml gives them (copied, not invented).
 */
export const RELEASE_NAMES: Readonly<Record<string, string>> = {
  JOBS: "Jobs report (Employment Situation)",
  CPI: "Consumer prices (CPI)",
  PPI: "Producer prices (PPI)",
  PCE: "Spending and PCE prices (Personal Income and Outlays)",
  GDP: "Economic growth (GDP)",
  RETAIL_SALES: "Retail sales",
  JOBLESS_CLAIMS: "Weekly jobless claims",
  JOLTS: "Job openings and labor turnover (JOLTS)",
  INDUSTRIAL_PRODUCTION: "Industrial production",
  HOUSING_STARTS: "Housing starts and building permits",
  UMICH_SENTIMENT: "Consumer sentiment (University of Michigan)",
  FOMC: "Fed rate decision (FOMC)",
};
export const UNKNOWN_RELEASE = "A release";

/** The stored name, else the known name for the key; never the key itself ("A release", said in the server log). */
export function releaseName(key: string, stored: string | null | undefined): string {
  const own = typeof stored === "string" ? stored.trim() : "";
  if (own) return own;
  const known = RELEASE_NAMES[key];
  if (known) return known;
  console.warn(`[release_links] no reader name for release key ${key}; shown as "${UNKNOWN_RELEASE}"`);
  return UNKNOWN_RELEASE;
}

/** The board's release links grouped by release. A claim the page doesn't show is left out: no raw id is printed. */
export function releaseGroups(board: LibraryBoard, claims: Claim[]): Links<ReleaseGroup> {
  const st = linksState(board, "release_links");
  if (st !== "list") return { state: st };
  const byId = new Map(claims.map((c) => [c.v.id, c]));
  const groups: ReleaseGroup[] = [];
  for (const l of board.release_links ?? []) {
    const claim = byId.get(l.claim);
    if (!claim) continue;
    let g = groups.find((x) => x.key === l.key);
    if (!g) groups.push((g = { key: l.key, name: releaseName(l.key, l.name), lines: [] }));
    // The day page's words for the same link (lib/release-links.ts).
    g.lines.push({ claim, fired: l.fired, result: linkResult(l, board.triggered_note), sides: l.sides_differ === true });
  }
  return { state: "list", items: groups };
}

/** How a card is tied to a claim, and what the claim did: the board's `via`, `fired` and `opened`, in words. */
export function cardLinkText(l: CardLink, triggeredNote: string | null | undefined): string {
  const how = l.via === "target" ? `${l.key} is the principle’s target` : `the principle’s condition reads ${l.key}`;
  const what = l.fired
    ? (triggeredNote ?? "").trim().replace(/^fired\b/i, "fired today") || "fired today"
    : l.opened ? `fired ${mediumDate(l.opened)}, and its window takes in today` : "fired earlier, and its window takes in today";
  return `${how}; ${what}.`;
}

/** The board's card links grouped by card, in its order. */
export function cardGroups(board: LibraryBoard, claims: Claim[]): Links<CardGroup> {
  const st = linksState(board, "card_links");
  if (st !== "list") return { state: st };
  const byId = new Map(claims.map((c) => [c.v.id, c]));
  const groups: CardGroup[] = [];
  for (const l of board.card_links ?? []) {
    const claim = byId.get(l.claim);
    if (!claim) continue;
    let g = groups.find((x) => x.card === l.card);
    if (!g) groups.push((g = { card: l.card, name: l.name?.trim() || l.key, lines: [] }));
    g.lines.push({ claim, text: cardLinkText(l, board.triggered_note) });
  }
  return { state: "list", items: groups };
}

/** "2 of today’s cards are tied to a principle.": the count of cards the board lists, while their lines are held back. */
export const cardsCount = (n: number) => `${num(n, 0)} of today’s cards ${n === 1 ? "is" : "are"} tied to a principle.`;
export const LINKS_UNAVAILABLE = "Not available tonight.";
