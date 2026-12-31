/**
 * "Your call": the owner's dated market view, written before reading why.
 *
 * One write path, into `market_views` (migration 20261129000500, explained in
 * analyst/schema/principles_and_views.md). The browser sends only the columns
 * the database grants for insert; user_id, created_at, the dates and every
 * score column are the database's or the daily job's. Row level security
 * decides who may insert; this module only checks the form so a slip gets a
 * plain answer before the round trip, and turns a refusal into plain words.
 *
 * Pure: no Next or Supabase imports, so the unit tests run it directly.
 */
import { CAUSE_TYPE_TEXT, CAUSE_TYPES, type CauseType } from "./written";
import { delta } from "./format";

/** The columns the database grants the browser for insert on market_views (migration 0500, grant 11). */
export const GRANTED_COLUMNS = ["instrument", "benchmark", "direction", "horizon", "reason", "cause_type", "principle_id"] as const;

/**
 * The form's fields: the granted columns, less principle_id, which waits for
 * the principles form (there is nothing to pick from yet).
 */
export const FORM_FIELDS = ["instrument", "benchmark", "direction", "horizon", "reason", "cause_type"] as const;
export type FormField = (typeof FORM_FIELDS)[number];

export const DIRECTIONS = ["up", "down", "over", "under"] as const;
export type Direction = (typeof DIRECTIONS)[number];
export const RELATIVE: readonly Direction[] = ["over", "under"];

/** Horizons offered, in trading days (market sessions; the database allows 1–252). */
export const HORIZONS = [1, 5, 20, 60] as const;

/** A cause the owner can name: the brief's kinds, less none_found (the database refuses it). */
export const CALL_CAUSE_TYPES = CAUSE_TYPES.filter((c) => c !== "none_found") as Exclude<CauseType, "none_found">[];
export const causeTypeText = (c: string) => CAUSE_TYPE_TEXT[c as CauseType] ?? c;

export const REASON_MAX = 500;
const TICKER = /^[A-Z0-9][A-Z0-9.^-]{0,39}$/;

export interface CallRow {
  instrument: string;
  benchmark: string | null;
  direction: Direction;
  horizon: number;
  reason: string;
  cause_type: string | null;
}

export type CallErrors = Partial<Record<FormField, string>>;

/** What the reader chose and typed, as posted: sent back with a refusal so the form shows it again, never cleared. */
export type CallValues = Partial<Record<"instrument" | "direction" | "benchmark" | "horizon" | "reason" | "cause_type", string>>;

export type CallState =
  | { status: "idle" }
  | { status: "invalid"; errors: CallErrors; values?: CallValues }
  /** `unknown`: the database gave no answer, so the call may be stored all the same (the message says so). */
  | { status: "refused"; message: string; detail?: string; unknown?: true; values?: CallValues }
  | { status: "saved"; id: number | null; row: CallRow };

export const IDLE: CallState = { status: "idle" };

const text = (form: FormData, k: string) => {
  const v = form.get(k);
  return typeof v === "string" ? v.trim() : "";
};

/** The plain tickers in a subject, in order: "PEP:200d" is PEP; "SPY|TLT" is both. */
export function instrumentsOf(subject: string): string[] {
  if (subject.startsWith("market:")) return [];
  const out = subject.split("|").map((s) => s.split(":")[0]!.trim().toUpperCase()).filter((s) => TICKER.test(s));
  return [...new Set(out)];
}

/** What a card's call can be about (analyst/schema/principles_and_views.md, "For the forms", (g)). */
export interface CallTarget {
  instruments: string[];
  /** A word on an instrument, shown beside it: VIX is an index level, not something you can trade. */
  notes?: Record<string, string>;
  /** The benchmark to start from, and whether only a call against it makes sense. */
  benchmark?: string;
  relativeOnly?: boolean;
}

const NO_TARGET: CallTarget = { instruments: [] };

/**
 * Whether a day is over for a call: a newer day is stored, or the close its calls would have started at has passed. A
 * call always starts at the first market close after it is recorded, whatever day its card is of, so from then on it is
 * about now and not about that day. `now` is the request's time, in ms; null on the synthetic copy, whose days are all
 * long past and where no call is recorded: there only a newer day counts.
 */
export function dayIsOver(newer: string | null, session: { next_close?: string } | null | undefined, now: number | null): boolean {
  if (newer !== null) return true;
  const next = session?.next_close ? Date.parse(session.next_close) : NaN;
  return now !== null && Number.isFinite(next) && now >= next;
}

export function callTargetOf(check: string, subject: string): CallTarget {
  switch (check) {
    case "broken_pair": {
      const [a, b] = instrumentsOf(subject);
      return a && b ? { instruments: [a], benchmark: b, relativeOnly: true } : NO_TARGET;
    }
    case "fear_gauge":
      return { instruments: ["VIX", "SPY"], notes: { VIX: "index level, not tradable" } };
    case "under_surface":
      return subject === "market:breadth" || subject === "market:equal_weight_gap"
        ? { instruments: ["RSP"], benchmark: "SPY", relativeOnly: true }
        : NO_TARGET;
    case "news_spike":
    case "data_surprise":
    case "sector_spread":
      return NO_TARGET;
    default:
      return { instruments: instrumentsOf(subject) };
  }
}

/**
 * Checks a parsed call against what its card offers, recomputed on the server
 * from the stored pack, so a hand-built request cannot record a ticker the
 * card never offered. The benchmark of a free call stays the reader's choice.
 */
export function checkTarget(row: CallRow, target: CallTarget): CallErrors {
  const errors: CallErrors = {};
  if (target.instruments.length === 0) {
    errors.instrument = "This card has no single fund or stock to make a call on.";
    return errors;
  }
  if (!target.instruments.includes(row.instrument)) {
    errors.instrument = `This card takes a call on ${target.instruments.join(" or ")} only.`;
  }
  if (target.relativeOnly && target.benchmark) {
    if (!RELATIVE.includes(row.direction)) errors.direction = `This card takes only a call against ${target.benchmark}: beats or trails.`;
    else if (row.benchmark !== target.benchmark) errors.benchmark = `This card’s benchmark is ${target.benchmark}.`;
  }
  return errors;
}

/** Where the call was made from: posted with the form, used to look the card up, never inserted. */
export const ORIGIN_FIELDS = ["date", "card"] as const;

/** The day and card a call is made from, as the form posts them. */
export function callOrigin(form: FormData): { date: string; cardId: string } | null {
  const date = text(form, "date");
  const card = text(form, "card");
  return /^\d{4}-\d{2}-\d{2}$/.test(date) && card.length > 0 && card.length <= 200 ? { date, cardId: card } : null;
}

/** The form's own fields as posted, each capped at what its input allows, for the form to show again. */
export function typedValues(form: FormData): CallValues {
  const out: CallValues = {};
  for (const k of ["instrument", "direction", "benchmark", "horizon", "reason", "cause_type"] as const) {
    const v = form.get(k);
    if (typeof v === "string") out[k] = v.slice(0, k === "reason" ? REASON_MAX : 40);
  }
  return out;
}

/** Checks the form; only the granted columns come out. */
export function parseCall(form: FormData): { ok: true; row: CallRow } | { ok: false; errors: CallErrors } {
  const errors: CallErrors = {};
  const instrument = text(form, "instrument").toUpperCase();
  if (!TICKER.test(instrument)) errors.instrument = "Choose what the call is about.";

  const d = text(form, "direction");
  const direction = (DIRECTIONS as readonly string[]).includes(d) ? (d as Direction) : null;
  if (!direction) errors.direction = "Choose a direction.";

  let benchmark: string | null = null;
  if (direction && RELATIVE.includes(direction)) {
    benchmark = text(form, "benchmark").toUpperCase();
    if (!TICKER.test(benchmark)) errors.benchmark = "Name the fund or index to beat, such as SPY.";
    else if (benchmark === instrument) errors.benchmark = `Choose a benchmark other than ${instrument}.`;
  }

  const h = Number(text(form, "horizon"));
  const horizon = (HORIZONS as readonly number[]).includes(h) ? h : null;
  if (horizon === null) errors.horizon = "Choose how many trading days: 1, 5, 20 or 60.";

  const reason = text(form, "reason");
  if (!reason) errors.reason = "Write the reason in a line: it is what you will check the call against.";
  else if (reason.length > REASON_MAX) errors.reason = `Keep the reason under ${REASON_MAX} characters.`;

  const c = text(form, "cause_type");
  const cause_type = c && c !== "none" ? c : null;
  if (cause_type && !(CALL_CAUSE_TYPES as readonly string[]).includes(cause_type)) errors.cause_type = "Choose a cause from the list, or none.";

  if (Object.keys(errors).length > 0 || !direction || horizon === null) return { ok: false, errors };
  return { ok: true, row: { instrument, benchmark, direction, horizon, reason, cause_type } };
}

/** The part of a PostgREST error we read. */
export interface DbError { code?: string | null; message?: string | null }

/** The database's refusal, in plain words, with its own message kept as the detail. */
export function refusalText(e: DbError): { message: string; detail?: string } {
  const detail = e.message?.trim() || undefined;
  if (e.code === "42501" || /row-level security|permission denied/i.test(detail ?? "")) {
    return { message: "The database refused this call: only the owner’s account can record calls.", detail };
  }
  if (e.code === "23514") return { message: "The database refused this call: one of its values is not allowed.", detail };
  if (e.code === "PGRST301" || e.code === "PGRST303") return { message: "Your sign-in has expired. Sign in again, then record the call.", detail };
  return { message: "The database refused this call.", detail };
}

/** The insert client's shape: just enough of supabase-js for one insert. */
export interface InsertClient {
  from(table: "market_views"): {
    insert(row: CallRow): { select(cols: string): { single(): PromiseLike<{ data: { id: number } | null; error: DbError | null; status?: number }> } };
  };
}

/** Inserts the call with only the granted columns; the database decides. */
export async function saveCall(db: InsertClient, row: CallRow): Promise<CallState> {
  const clean = Object.fromEntries(FORM_FIELDS.map((k) => [k, row[k]])) as unknown as CallRow;
  const { data, error, status = 0 } = await db.from("market_views").insert(clean).select("id").single();
  // The database's own refusals have a code, and a 4xx is a plain no from what stands before it. Anything else is the way
  // there that broke (status 0, or a gateway's 5xx): the insert may have arrived.
  if (error && !error.code && !(status >= 400 && status < 500)) return { status: "refused", unknown: true, message: "The database gave no answer, so it isn’t known whether this call was recorded." };
  if (error) return { status: "refused", ...refusalText(error) };
  return { status: "saved", id: data?.id ?? null, row: clean };
}

/** "ACN up over 5 trading days", "SMH to beat SPY over 20 trading days": the call in words. */
export function callText(r: Pick<CallRow, "instrument" | "benchmark" | "direction" | "horizon">): string {
  const span = `${r.horizon} trading ${r.horizon === 1 ? "day" : "days"}`;
  if (r.direction === "over") return `${r.instrument} to beat ${r.benchmark} over ${span}`;
  if (r.direction === "under") return `${r.instrument} to trail ${r.benchmark} over ${span}`;
  return `${r.instrument} ${r.direction} over ${span}`;
}

/** A recorded call as the "Your calls" page reads it back. The score columns are the daily job's. */
export interface CallRecord extends CallRow {
  id: number;
  created_at: string;
  start_date: string | null;
  closes_at: string | null;
  move: number | null;
  hit: boolean | null;
  outcome: { units?: string; void_reason?: string; [k: string]: unknown } | null;
  scored_at: string | null;
}

export const CALL_RECORD_SELECT =
  "id,created_at,instrument,benchmark,direction,horizon,reason,cause_type,start_date,closes_at,move,hit,outcome,scored_at";

/** Units the daily job writes: up and down in %, a call against a benchmark in points of difference. */
export const RELATIVE_UNITS = "percentage points (target minus benchmark)";

/** The move as the job stored it, in percentage points: "+1.84%", or "+1.84 pts vs SPY" against a benchmark. */
export function callMoveText(move: number | null, units?: string, benchmark?: string | null): string | null {
  if (move === null || !Number.isFinite(move)) return null;
  // The shared formatter: a move that prints as zero is "0.00", never "+0.00" or "−0.00".
  const fig = delta(move, 2);
  if (units?.startsWith("percentage points")) return `${fig} pts${benchmark ? ` vs ${benchmark}` : " vs its benchmark"}`;
  return `${fig}%`;
}

/** Where a call stands, in words. */
export function callStanding(c: Pick<CallRecord, "start_date" | "closes_at" | "scored_at" | "hit">):
  { kind: "starting" | "waiting" | "hit" | "miss" | "void"; text: string } {
  if (c.scored_at) {
    if (c.hit === true) return { kind: "hit", text: "Hit" };
    if (c.hit === false) return { kind: "miss", text: "Miss" };
    return { kind: "void", text: "Not scored" };
  }
  if (!c.start_date) return { kind: "starting", text: "Not started yet" };
  return { kind: "waiting", text: "Waiting for the close" };
}

/** No hit rate or average until a horizon has this many scored calls: below it, the count says how far along. */
export const MIN_SCORED = 10;

export interface RecordLine {
  horizon: number;
  calls: number;
  /** Scored with a hit or a miss; a call the job could not score is left out. */
  scored: number;
  hits: number;
  /** Average move on hits and on misses, in `units`; null when there are none or the units are mixed. */
  avgHit: number | null;
  avgMiss: number | null;
  units: string;
  mixedUnits: boolean;
}

const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);

/** The running record, one line per horizon (never blended across horizons), shortest first. */
export function runningRecord(calls: Pick<CallRecord, "horizon" | "hit" | "move" | "outcome">[]): RecordLine[] {
  const by = new Map<number, typeof calls>();
  for (const c of calls) by.set(c.horizon, [...(by.get(c.horizon) ?? []), c]);
  return [...by.entries()].sort(([a], [b]) => a - b).map(([horizon, cs]) => {
    const scored = cs.filter((c) => c.hit !== null);
    const unitSet = new Set(scored.map((c) => c.outcome?.units ?? "%"));
    const mixedUnits = unitSet.size > 1;
    const moves = (hit: boolean) => scored.filter((c) => c.hit === hit && c.move !== null && Number.isFinite(c.move)).map((c) => c.move!);
    return {
      horizon,
      calls: cs.length,
      scored: scored.length,
      hits: scored.filter((c) => c.hit === true).length,
      avgHit: mixedUnits ? null : mean(moves(true)),
      avgMiss: mixedUnits ? null : mean(moves(false)),
      units: [...unitSet][0] ?? "%",
      mixedUnits,
    };
  });
}
