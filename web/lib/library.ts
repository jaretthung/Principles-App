/**
 * The standard principles library (analyst/schema/library_and_sectors.md,
 * C.1; migration 20261202001400): code-owned cause→effect claims, each scored
 * against history once, frozen at `added` (in-sample), and nightly since
 * (out of sample). The two are never blended: not in a number, a strip or a
 * tooltip.
 *
 * Pure: the reads are in lib/boards-read.ts. Every label shown comes from the
 * stored rows; nothing here invents one.
 */
import { delta, mediumDate, num } from "./format";
import { spansOf } from "./spans";

export type Kind = "forward" | "tracker" | "slow";
export type Units = "%" | "pp" | "bp";

/** A Wilson range [lo, hi] for a hit rate (library/2); null under 20 cases. */
export type Interval = [number, number];

export interface RegimeBucket {
  id: string;
  label: string;
  detail?: string | null;
  n: number;
  too_few: boolean;
  hit_rate: number | null;
  median: number | null;
  /** library/2 */
  hits?: number | null;
  ci50?: Interval | null;
  ci95?: Interval | null;
}

/** One scored case (library/2), in the claim's units; `hit` is the stored verdict, never recomputed. */
export interface Outcome { date: string; closes?: string | null; move: number | null; hit: boolean | null }
/** Over 150 cases: the moves' 21 quantiles at 0, 5, …, 100 (min and max included). */
export interface Quantiles { at: number[]; values: number[] }

/** One scorecard: the frozen history, or the since-added panel. */
export interface Panel {
  label?: string | null;
  base_label?: string | null;
  asof?: string | null;
  n: number;
  hits: number | null;
  hit_rate: number | null;
  too_few: boolean;
  median: number | null;
  p25: number | null;
  p75: number | null;
  base_n: number | null;
  base_rate: number | null;
  base_median: number | null;
  p_value_vs_base: number | null;
  /** Board only, 2026-12-03 on: why `p_value_vs_base` is null, in the reader's words; null exactly when p is given. */
  p_value_reason?: string | null;
  unscored?: { date: string; reason: string }[] | null;
  first_case?: string | null;
  last_case?: string | null;
  by_regime?: Record<string, RegimeBucket[]> | null;
  note?: string | null;
  /** library/2: "history" or "since_added", and since-added's start (= the version's `added`). */
  sample?: string | null;
  since?: string | null;
  frozen_at?: string | null;
  ci50?: Interval | null;
  ci95?: Interval | null;
  /** Exactly one of the two is a value, unless `check` failed. */
  outcomes?: Outcome[] | null;
  quantiles?: Quantiles | null;
  /** "ok", or the stored reason the history did not recompute. */
  check?: string | null;
}

export interface ChainStep { text: string; instrument?: string | null; sign?: number | null }

/** A `library_versions` row, as the page selects it. */
export interface LibraryVersion {
  id: string;
  version: number;
  kind: Kind;
  theme: string;
  target_label: string;
  statement: string;
  fails_when: string | null;
  chain: { event?: string | null; chain_if?: string | null; steps?: ChainStep[] | null } | null;
  display?: unknown;
  spec_text: string | null;
  units: Units | null;
  regimes?: string[] | null;
  added: string;
  note: string | null;
  history: Panel | null;
  history_error: string | null;
  superseded_by: number | null;
  /** Only `expect` is read: the side a case's move is judged against ("up", "down", "over", "under"). */
  test_spec?: { expect?: string | null } | null;
}

export type TriggerState = "scored" | "open" | "pending";
export interface Trigger {
  date: string;
  closes?: string | null;
  panel?: "history" | "since_added" | string | null;
  state: TriggerState;
  move?: number | null;
  hit?: boolean | null;
  reason?: string | null;
}
/**
 * A condition's value at tonight's close. From 2026-12-03 `label` names the series in a reader's words (never the raw
 * `series` id, which is not shown); a surprise reading adds `source`, the stored first prints' `board_value`, and
 * `sides_differ` when the two fall on opposite sides of the condition's threshold (today's `value` decided).
 */
export interface TodayReading {
  series: string; value: number | null; reason: string | null; carried_from?: string | null;
  label?: string | null; source?: string | null; board_value?: number | null; sides_differ?: boolean | null;
  /** Sessions a VIX change covers, with the analyst's words when it is over one (lib/spans.ts). */
  spans?: number | null; spans_reason?: string; spans_caveat?: string;
}
export interface Labelled { id: string; label: string; detail?: string | null }

interface EntryBase {
  id: string;
  version: number | null;
  kind?: Kind;
  theme?: Labelled | null;
  target_label?: string | null;
  superseded_count?: number | null;
  error?: string | null;
  /** Tonight's note from library.toml, as the board carries it; absent when the principle has none. */
  note?: string | null;
}
export interface Evidence { history?: string | null; since_added?: string | null; label?: string | null }
export interface Funds { target?: string | null; benchmark?: string | null; conditions?: string[] | null }

export interface ForwardEntry extends EntryBase {
  since_added: Panel | null;
  /** library/2: the frozen history as the board carries it, with its ranges and cases. */
  history?: Panel | null;
  evidence?: Evidence | null;
  funds?: Funds | null;
  /** The claimed side in words ("higher", "XLY behind SPY"), 2026-12-03 on; null for tracker and slow entries. */
  expect_words?: string | null;
  triggered_today: boolean;
  due_today: boolean;
  today_reading?: TodayReading[] | null;
  last5?: Trigger[] | null;
  open?: Trigger[] | null;
  regime_today?: Record<string, Labelled | null> | null;
}
export interface Reading {
  series?: string | null;
  value: number | null;
  asof?: string | null;
  stale?: boolean | null;
  reason?: string | null;
  history_1y?: { date: string; value: number | null }[] | null;
  note?: string | null;
  days_inverted_last_250?: number | null;
  units?: string | null;
  with?: { series?: string | null; value: number | null; asof?: string | null; stale?: boolean | null; units?: string | null } | null;
}
export interface WatchEntry extends EntryBase { reading?: Reading | null }
export type Entry = ForwardEntry | WatchEntry;

export interface LibraryBoard {
  asof: string;
  pack_hash: string;
  version: string;
  multiple_testing_note?: string | null;
  triggered_note?: string | null;
  triggered?: string[] | null;
  due?: string[] | null;
  entries: Entry[];
  missing?: MissingClaim[] | null;
  /** library/2: every key below is optional on an older board. */
  evidence_rubric?: { text?: string | null; watch_text?: string | null } | null;
  interval_note?: string | null;
  base_rate_note?: string | null;
  card_links?: CardLink[] | null;
  card_links_error?: string | null;
  release_links?: { claim: string; key: string; fired: boolean; reason: string | null; name?: string | null; sides_differ?: boolean | null }[] | null;
  release_links_error?: string | null;
  /** The today-size rule in a reader's words, printed verbatim once where a sides_differ line shows (2026-12-03 on). */
  today_size_text?: string | null;
}

/** A card tied to a principle through its own ticker: the claim's target, or a fund its condition reads. */
export interface CardLink { card: string; claim: string; via: string; key: string; fired: boolean; opened: string | null; name?: string | null }

/** A claim left off tonight's board, with why; a claim not yet backfilled may also carry its words. */
export interface MissingClaim {
  id: string; reason: string; statement?: string | null; label?: string | null; theme?: string | null; target_label?: string | null;
}

/** "Fired …" from "fired …": a sentence's start, or null for an empty string. */
export const sentenceStart = (t: string | null | undefined): string | null => {
  const x = typeof t === "string" ? t.trim() : "";
  return x ? x[0]!.toUpperCase() + x.slice(1) : null;
};

const isStr = (x: unknown): x is string => typeof x === "string" && x.trim() !== "";
const isArr = (x: unknown) => Array.isArray(x);
const optArr = (x: unknown) => x == null || Array.isArray(x);

/**
 * What is wrong with a library board, or null when the page can read it: every
 * field the page indexes into is checked, so a malformed board is "unavailable",
 * never a crash.
 */
export function libraryBoardProblem(b: unknown): string | null {
  if (!isObj(b)) return "board is not an object";
  if (!isStr(b.asof) || Number.isNaN(Date.parse(b.asof))) return "asof missing";
  if (!isArr(b.entries)) return "entries is not an array";
  if (!optArr(b.missing)) return "missing is not an array";
  if (b.triggered_note != null && typeof b.triggered_note !== "string") return "triggered_note is not text";
  if (b.multiple_testing_note != null && typeof b.multiple_testing_note !== "string") return "multiple_testing_note is not text";
  for (const [i, e] of (b.entries as unknown[]).entries()) {
    // A claim whose history isn't frozen yet may have no version on the board.
    if (!isObj(e) || !isStr(e.id) || !(typeof e.version === "number" || e.version == null)) return `entries[${i}] has no id or a bad version`;
    for (const k of ["last5", "open", "today_reading"]) if (!optArr(e[k])) return `entries[${i}].${k} is not an array`;
    for (const k of ["last5", "open"]) {
      for (const t of (e[k] as unknown[] | undefined) ?? []) {
        if (!isObj(t) || !isStr(t.date) || !isStr(t.state)) return `entries[${i}].${k} has a trigger without a date or state`;
      }
    }
    if (e.theme != null && !isObj(e.theme)) return `entries[${i}].theme is not an object`;
    if (e.since_added != null && !isObj(e.since_added)) return `entries[${i}].since_added is not an object`;
    if (e.reading != null && (!isObj(e.reading) || !optArr(e.reading.history_1y))) return `entries[${i}].reading is malformed`;
    // library/2: the cases the detail draws.
    for (const k of ["history", "since_added"]) {
      const p = e[k];
      if (p != null && !isObj(p)) return `entries[${i}].${k} is not an object`;
      if (isObj(p) && !optArr(p.outcomes)) return `entries[${i}].${k}.outcomes is not an array`;
      if (isObj(p) && p.quantiles != null && (!isObj(p.quantiles) || !isArr(p.quantiles.values))) return `entries[${i}].${k}.quantiles is malformed`;
    }
  }
  // card_links and release_links are not checked here: a bad link row costs only its own list (lib/principles.ts).
  for (const [i, m] of ((b.missing as unknown[] | undefined) ?? []).entries()) {
    if (!isObj(m) || !isStr(m.id) || typeof m.reason !== "string") return `missing[${i}] has no id or reason`;
  }
  return null;
}

/** A version the page can show: the fields it indexes into are there. */
export function versionOk(v: unknown): v is LibraryVersion {
  return isObj(v) && isStr(v.id) && typeof v.version === "number" && isStr(v.statement) && isStr(v.theme)
    && isStr(v.added) && (v.history == null || isObj(v.history));
}

/** A stored board row: (date, pack_hash) is its key. */
export interface BoardRow<B> { date: string; pack_hash: string; version: string; board: B; computed_at?: string | null }

/** The columns the page reads from `library_versions`; never engine_version or created_at. test_spec only for `expect`. */
export const LIBRARY_VERSION_COLUMNS = [
  "id", "version", "kind", "theme", "target_label", "statement", "fails_when", "chain", "display", "spec_text",
  "units", "regimes", "added", "note", "history", "history_error", "superseded_by", "test_spec",
] as const;
export const BOARD_COLUMNS = ["date", "pack_hash", "version", "board", "computed_at"] as const;

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

/**
 * The board to show: the newest row whose pack_hash is that day's current
 * briefs.pack_hash (the board's own copy must agree). A board for a pack
 * that was later redone is never shown; with none matching, there is none.
 */
export function pickBoard<B extends { pack_hash?: string }>(
  rows: unknown[], hashes: ReadonlyMap<string, string | null | undefined>,
): BoardRow<B> | null {
  const ok = rows
    .filter((r): r is BoardRow<B> => isObj(r) && typeof r.date === "string" && typeof r.pack_hash === "string"
      && r.pack_hash !== "" && isObj(r.board))
    .map((r) => ({ ...r, date: r.date.slice(0, 10) }))
    .sort((a, b) => b.date.localeCompare(a.date));
  for (const r of ok) {
    const current = hashes.get(r.date);
    if (current && current === r.pack_hash && (r.board.pack_hash === undefined || r.board.pack_hash === r.pack_hash)) return r;
  }
  return null;
}

export const isForward = (e: Entry | undefined): e is ForwardEntry => !!e && e.kind !== "tracker" && e.kind !== "slow" && "since_added" in e;

/** One claim as the page shows it: its current version, tonight's entry for that version, and its older versions. */
export interface Claim {
  v: LibraryVersion;
  entry: Entry | null;
  older: LibraryVersion[];
}

/**
 * The note printed beside a principle: tonight's board note when the board entry carries one, else the version's
 * stored note (its row's, else its frozen history's). Never both, and never one that isn't text. The version's note
 * is frozen with the row, so after a reword only the board has the current wording.
 */
export function noteOf(claim: Claim): string | null {
  const text = (x: unknown): string | null => (typeof x === "string" && x.trim() !== "" ? x : null);
  return text(claim.entry?.note) ?? text(claim.v.note) ?? text(claim.v.history?.note);
}

/**
 * The themes in the order they first appear on the board (the library's own order), then any the board doesn't
 * list in the order they first appear in `rest`. Nothing is sorted here.
 */
function themeOrder(board: LibraryBoard | null, rest: string[]): string[] {
  const seen: string[] = [];
  for (const t of [...(board?.entries ?? []).map((e) => e.theme?.id ?? ""), ...rest]) if (t && !seen.includes(t)) seen.push(t);
  return rest.includes("") ? [...seen, ""] : seen;
}

/** Current versions joined to tonight's board, grouped by theme in the board's order, the library's own order within. */
export function claimsByTheme(versions: LibraryVersion[], board: LibraryBoard | null): { theme: Labelled; claims: Claim[] }[] {
  const current = versions.filter((v) => v.superseded_by === null || v.superseded_by === undefined);
  const entries = new Map((board?.entries ?? []).map((e) => [e.id, e]));
  const labels = new Map<string, string>();
  for (const e of board?.entries ?? []) if (e.theme?.id && e.theme.label) labels.set(e.theme.id, e.theme.label);
  const groups = new Map<string, Claim[]>();
  for (const v of current) {
    const e = entries.get(v.id);
    const claim: Claim = {
      v,
      // An entry for another version is not this claim's.
      entry: e && e.version === v.version ? e : null,
      older: versions.filter((o) => o.id === v.id && o.version < v.version).sort((a, b) => b.version - a.version),
    };
    groups.set(v.theme, [...(groups.get(v.theme) ?? []), claim]);
  }
  // Within a theme, the library's own order: the board lists entries in it (the live read sorts by id).
  const rank = new Map((board?.entries ?? []).map((e, i) => [e.id, i]));
  const at = (c: Claim) => rank.get(c.v.id) ?? Number.MAX_SAFE_INTEGER;
  for (const list of groups.values()) list.sort((a, b) => at(a) - at(b));
  const order = themeOrder(board, [...groups.keys()]);
  return order.filter((t) => groups.has(t)).map((t) => ({ theme: { id: t, label: labels.get(t) ?? (t || "Other principles") }, claims: groups.get(t)! }));
}

/**
 * The board's missing claims, each once, grouped by theme in the board's order
 * with the board's labels, each with its words and why it isn't scored.
 */
export function missingClaims(versions: LibraryVersion[], board: LibraryBoard | null): { theme: Labelled; claims: NotYet[] }[] {
  const all = (board?.missing ?? []).filter((m) => m && typeof m.id === "string" && typeof m.reason === "string");
  const seen = new Set<string>();
  const current = new Map(versions.filter((v) => v.superseded_by == null).map((v) => [v.id, v]));
  // Theme labels come from the board's entries, never from this code.
  const labels = new Map<string, string>();
  for (const e of board?.entries ?? []) if (e.theme?.id && e.theme.label) labels.set(e.theme.id, e.theme.label);
  const groups = new Map<string, NotYet[]>();
  for (const m of all) {
    if (seen.has(m.id)) continue;
    seen.add(m.id);
    const v = current.get(m.id);
    const statement = m.statement?.trim() || v?.statement?.trim();
    const theme = m.theme?.trim() || v?.theme || board?.entries.find((e) => e.id === m.id)?.theme?.id || "";
    const item: NotYet = {
      id: m.id,
      // The claim's own words when the board or its version gives them, else its label, else its id: nothing is made up.
      name: statement ? claimText({ statement }) : m.label?.trim() || m.id,
      ...splitReason(m.reason),
    };
    groups.set(theme, [...(groups.get(theme) ?? []), item]);
  }
  const order = themeOrder(board, [...groups.keys()]);
  return order.filter((t) => groups.has(t)).map((t) => ({ theme: { id: t, label: labels.get(t) ?? (t || "Other principles") }, claims: groups.get(t)! }));
}

/**
 * What /principles draws, each claim exactly once: a claim on the board's
 * `missing` list is only under "Not scored yet", never also a scorecard or a
 * reading; every other current claim is a scorecard (forward) or a reading
 * (tracker, slow).
 */
export function libraryView(versions: LibraryVersion[], board: LibraryBoard | null) {
  const missingIds = new Set((board?.missing ?? []).map((m) => m?.id).filter((x): x is string => typeof x === "string"));
  const groups = claimsByTheme(versions, board)
    .map((g) => ({ ...g, claims: g.claims.filter((c) => !missingIds.has(c.v.id)) }))
    .filter((g) => g.claims.length > 0);
  const all = groups.flatMap((g) => g.claims);
  const scored = groups.map((g) => ({ ...g, claims: g.claims.filter((c) => c.v.kind === "forward") })).filter((g) => g.claims.length > 0);
  return {
    all,
    scored,
    watched: all.filter((c) => c.v.kind !== "forward"),
    notYet: missingClaims(versions, board),
    // p-values appear only beside the board's multiple-testing note, and the note only beside a scorecard:
    // with none drawn it would count claims the page doesn't score.
    showP: !!board?.multiple_testing_note?.trim() && scored.length > 0,
  };
}

export interface NotYet { id: string; name: string; head: string; items: string[] }

const ISO_DATE = /\b(\d{4}-\d{2}-\d{2})\b/g;

const BACKFILL = "history not backfilled yet: ";

/**
 * A missing claim's reason as a short head and, only for "history not
 * backfilled yet: A; B; …", one line per series (split on "; "), dates written
 * as the rest of the site writes them. Every other reason ("added … is after
 * the last stored close", "history depth not checked: <Error>: <message>", a
 * computation error) is shown whole, as given.
 */
export function splitReason(reason: string): { head: string; items: string[] } {
  const r = reason.trim().replace(/\.$/, "");
  if (!r.startsWith(BACKFILL)) return { head: r, items: [] };
  const items = r.slice(BACKFILL.length).split(/;\s+/).map((x) => x.trim()).filter(Boolean)
    .map((x) => x.replace(ISO_DATE, (d) => mediumDate(d)));
  return { head: BACKFILL.slice(0, -2), items };
}

/** "Principle: …" always leads; the stored statement is the principle's words (an older one may start "Claim:"). */
/**
 * The page's own label, then the stored statement. A stored leading "Claim: " is a label too, and gives way to the
 * page's; the rest of the statement prints exactly as stored, and a statement without that prefix prints whole.
 */
export const claimText = (v: Pick<LibraryVersion, "statement">) => `Principle: ${v.statement.replace(/^Claim: /, "")}`;


/** A fraction as a whole percent: 0.5152 → "52%". */
export const rate = (x: number | null | undefined) =>
  typeof x === "number" && Number.isFinite(x) ? `${Math.round(x * 100)}%` : "n/a";

/** The places a move in the claim's units prints at: bp to one, every other unit to two. */
export const moveDigits = (units: Units | null | undefined) => (units === "bp" ? 1 : 2);

/** A move in the claim's units: "+0.06 bp", "−1.11%", "+0.49 pp". */
export function moveText(x: number | null | undefined, units: Units | null | undefined): string {
  if (typeof x !== "number" || !Number.isFinite(x)) return "n/a";
  const fig = delta(x, moveDigits(units));
  if (units === "%") return `${fig}%`;
  if (units === "pp") return `${fig} pp`;
  if (units === "bp") return `${fig} bp`;
  return fig;
}

export type PanelView =
  | { kind: "error"; text: string }
  | { kind: "none"; text: string }
  | { kind: "too_few"; text: string; base: string | null; baseRate: number | null }
  | { kind: "scored"; text: string; spread: string | null; p: string | null; base: string; hitRate: number; baseRate: number | null };

const baseText = (p: Panel) =>
  typeof p.base_rate === "number"
    ? `${rate(p.base_rate)} on ${p.base_label ?? "all comparable days"}${typeof p.base_n === "number" ? ` (${num(p.base_n, 0)})` : ""}`
    : null;

/** What one panel says, in words; a rate only from a panel that has enough cases. */
export function panelView(p: Panel | null | undefined, units: Units | null, error?: string | null): PanelView {
  if (error) return { kind: "error", text: `Not computed tonight: ${error}` };
  if (!p) return { kind: "none", text: "Not computed." };
  if (p.n === 0) return { kind: "none", text: "No cases yet." };
  if (p.too_few || typeof p.hit_rate !== "number") {
    return { kind: "too_few", text: `Too few cases (n = ${num(p.n, 0)}), so no rate is shown.`, base: baseText(p), baseRate: p.base_rate };
  }
  const hits = typeof p.hits === "number" ? `${num(p.hits, 0)} of ${num(p.n, 0)}` : `${rate(p.hit_rate)} of ${num(p.n, 0)}`;
  const spread = typeof p.median === "number"
    ? `Median move ${moveText(p.median, units)}${typeof p.p25 === "number" && typeof p.p75 === "number"
      ? `; the middle half from ${moveText(p.p25, units)} to ${moveText(p.p75, units)}` : ""}.`
    : null;
  return {
    kind: "scored",
    text: `${hits} went the expected way (${rate(p.hit_rate)}).`,
    base: baseText(p) ? `Base rate ${baseText(p)}.` : "No base rate.",
    spread,
    // Shown as a number, never a verdict, and only from 20 cases (the scorecard's own minimum).
    p: typeof p.p_value_vs_base === "number" && p.n >= 20 ? `p = ${p.p_value_vs_base < 0.001 ? "< 0.001" : num(p.p_value_vs_base, 3)} against the base rate.` : null,
    hitRate: p.hit_rate,
    baseRate: p.base_rate,
  };
}

/** What a trigger came to: a result only when it was scored. */
export function triggerResult(t: Trigger, units: Units | null): string {
  if (t.state === "pending") return `Waiting: ${t.reason ?? "the target’s value isn’t published yet"}.`;
  if (t.state === "open") return t.closes ? `Window open until ${mediumDate(t.closes)}.` : "Window still open.";
  if (t.hit === true) return `Went the expected way (${moveText(t.move, units)}).`;
  if (t.hit === false) return `Did not (${moveText(t.move, units)}).`;
  return t.reason ? `Not scored: ${t.reason}.` : "Not scored.";
}

/** A condition's value at tonight's close, or why there is none. */
export function readingText(r: TodayReading): string {
  if (typeof r.value !== "number") return r.reason ? r.reason[0]!.toUpperCase() + r.reason.slice(1) : "No value tonight";
  return `${num(r.value, 2)}${r.carried_from ? `, carried from ${mediumDate(r.carried_from)}` : ""}`;
}

/** Where today's figure and the stored history fall on different sides of the principle's threshold (the planner's words). */
export const SIDES_RELEASE = "Today’s figure decided; measured from the stored history, this release falls on the other side of the principle’s threshold.";

/** Whether a reading is one where today's figure decided against the stored history's side: only when the board says so. */
export const sidesDiffer = (r: TodayReading) => r.sides_differ === true && typeof r.value === "number";

/**
 * A condition reading as one sentence, named by the board's stored label (else "condition reading"; the raw series
 * id is never shown): "At this close, Core CPI, m/m surprise: 1.50 — today’s figure, which decided. The stored
 * history reads 0.55, on the other side of the threshold." The second part only where `sides_differ` is true. Last,
 * where the reading is a change over more than one session, the board's own words for that.
 */
export function readingLine(r: TodayReading): string {
  const name = r.label?.trim() || "condition reading";
  const value = typeof r.value === "number" ? readingText(r) : (r.reason?.trim() || "no value tonight");
  const spans = spansOf(r)?.change;
  const over = spans ? ` ${spans}` : "";
  if (!sidesDiffer(r)) return `At this close, ${name}: ${value}.${over}`;
  const stored = typeof r.board_value === "number" && Number.isFinite(r.board_value)
    ? ` The stored history reads ${num(r.board_value, 2)}, on the other side of the threshold.` : "";
  return `At this close, ${name}: ${value} — today’s figure, which decided.${stored}${over}`;
}

/**
 * Tonight's state for one claim, the same words in the top block and on its row.
 * A claim due at this close counts as scored only when a scored result for this
 * close is stored; one still waiting for its target's value is pending, never scored.
 */
export function firing(e: Entry | null, asof?: string | null): {
  fired: boolean; due: boolean; scored: Trigger | null; open: Trigger[]; pending: Trigger[];
} {
  if (!isForward(e ?? undefined)) return { fired: false, due: false, scored: null, open: [], pending: [] };
  const f = e as ForwardEntry;
  const open = (f.open ?? []).filter((t) => t.state === "open");
  const pending = (f.open ?? []).filter((t) => t.state === "pending");
  const scored = asof ? (f.last5 ?? []).find((t) => t.state === "scored" && t.closes === asof) ?? null : null;
  return { fired: f.triggered_today === true, due: f.due_today === true, scored, open, pending };
}

/** "Revised 2 times" when the claim has older versions. */
export function revisedText(count: number | null | undefined): string | null {
  return typeof count === "number" && count > 0 ? `Revised ${num(count, 0)} ${count === 1 ? "time" : "times"}` : null;
}

/** A 1-year line for a tracker: points scaled into a box, nulls breaking the line. */
export function sparkPath(points: { value: number | null }[], w: number, h: number): { d: string; zeroY: number | null } {
  const vals = points.map((p) => p.value).filter((v): v is number => typeof v === "number" && Number.isFinite(v));
  if (vals.length < 2) return { d: "", zeroY: null };
  const lo = Math.min(...vals, 0), hi = Math.max(...vals, 0);
  const span = hi - lo || 1;
  const x = (i: number) => (points.length === 1 ? 0 : (i / (points.length - 1)) * w);
  const y = (v: number) => h - ((v - lo) / span) * h;
  let d = "", pen = false;
  points.forEach((p, i) => {
    if (typeof p.value !== "number" || !Number.isFinite(p.value)) { pen = false; return; }
    d += `${pen ? "L" : "M"}${x(i).toFixed(1)} ${y(p.value).toFixed(1)}`;
    pen = true;
  });
  return { d, zeroY: lo < 0 && hi > 0 ? Number(y(0).toFixed(1)) : null };
}
