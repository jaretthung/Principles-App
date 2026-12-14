/**
 * Cards timed again later (`brief_retimes`, migration 20261201001300). The
 * evening run often saves a card whose timing reads "unavailable", because
 * the provider publishes the day's 5-minute bars hours after the close. A
 * later run times it again from those bars and writes one row, once.
 *
 * The stored pack and the brief's prose never change. A retime is a later
 * note beside its card, and only while it belongs to the pack on screen: the
 * row's date and card id match the card, and its pack_hash equals the day's
 * current briefs.pack_hash. A redone day reuses card ids and old rows cannot
 * be deleted, so any other row is never shown. A row that isn't whole is
 * dropped too: a later note that can't be read says nothing.
 *
 * Pure: the read is in lib/retimes-read.ts.
 */
import type { CauseFit } from "./written";

export type RetimeOutcome = "retimed" | "never_served";

export interface Retime {
  date: string;
  card_id: string;
  ticker: string | null;
  outcome: RetimeOutcome;
  /** The same shape as a pack card's `timing`. */
  timing: CardTiming;
  cause_fit: CauseFit | null;
  bars: number;
  pack_hash: string;
  retimed_at: string;
}

/** A pack card's `timing` (analyst stats/timing.py), as far as the page reads it. */
export interface CardTiming {
  applicable?: boolean;
  status?: "ok" | "small_move" | "unavailable" | string;
  reason?: string | null;
  measure?: string | null;
  reached?: { p25?: string | null; p50?: string | null; p75?: string | null } | null;
  reached_phase?: { p25?: string | null; p50?: string | null; p75?: string | null } | null;
  zone?: string | null;
}

/** The columns read; never anything else. */
export const RETIME_COLUMNS = [
  "date", "card_id", "ticker", "outcome", "timing", "cause_fit", "bars", "retime_version", "pack_hash", "retimed_at",
] as const;

/** The row shape this page can word. A later version says nothing until the page learns it. */
export const RETIME_VERSION = "retime/1";

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const text = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v.trim() : null);

/** One stored row as the page reads it, or null when it isn't whole. */
export function readRetime(row: unknown): Retime | null {
  if (!isObj(row)) return null;
  const date = text(row.date)?.slice(0, 10) ?? null;
  const card_id = text(row.card_id);
  const pack_hash = text(row.pack_hash);
  const retimed_at = text(row.retimed_at);
  const outcome = row.outcome;
  if (!date || !card_id || !pack_hash || !retimed_at || Number.isNaN(Date.parse(retimed_at))) return null;
  if (outcome !== "retimed" && outcome !== "never_served") return null;
  if (row.retime_version !== RETIME_VERSION) return null;
  if (!isObj(row.timing)) return null;
  const fit = isObj(row.cause_fit) && text(row.cause_fit.verdict) ? (row.cause_fit as unknown as CauseFit) : null;
  return {
    date, card_id, pack_hash, retimed_at, outcome,
    ticker: text(row.ticker),
    timing: row.timing as CardTiming,
    // A card whose bars never came has nothing new to check its cause against.
    cause_fit: outcome === "retimed" ? fit : null,
    bars: typeof row.bars === "number" && Number.isInteger(row.bars) && row.bars >= 0 ? row.bars : 0,
  };
}

/**
 * The day's retimes by card id: only rows for this date and this pack, at
 * most one per card. With no pack hash nothing can match, so nothing shows.
 */
export function matchRetimes(rows: unknown[], date: string, packHash: string | null | undefined): Map<string, Retime> {
  const out = new Map<string, Retime>();
  if (!packHash) return out;
  for (const raw of rows) {
    const r = readRetime(raw);
    if (!r || r.date !== date || r.pack_hash !== packHash) continue;
    // The key is (date, card_id, pack_hash): a second row would be a bug, and showing neither is safest.
    if (out.has(r.card_id)) { out.delete(r.card_id); continue; }
    out.set(r.card_id, r);
  }
  return out;
}

/** "Oct 12, 2024, 7:02 a.m. ET", as the rest of the page gives times. */
export function etDateTime(iso: string): string {
  const d = new Date(iso);
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/New_York", month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit", hour12: true,
  }).formatToParts(d);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "";
  const ampm = get("dayPeriod").toLowerCase() === "am" ? "a.m." : "p.m.";
  return `${get("month")} ${get("day")}, ${get("year")}, ${get("hour")}:${get("minute")} ${ampm} ET`;
}

/** "10:00 a.m." from a timing's "2024-10-11T10:00:00-04:00": the wall-clock time as stored, in its zone. */
function clockOf(iso: string): string | null {
  const m = /T(\d{2}):(\d{2})/.exec(iso);
  if (!m) return null;
  const h = Number(m[1]);
  return `${h % 12 === 0 ? 12 : h % 12}:${m[2]} ${h < 12 ? "a.m." : "p.m."}`;
}

const PHASE_TEXT: Record<string, string> = {
  first_30_minutes: "in the first 30 minutes",
  rest_of_morning: "later in the morning",
  afternoon: "in the afternoon",
  last_30_minutes: "in the last 30 minutes",
};

const sentence = (s: string) => {
  const t = s[0]!.toUpperCase() + s.slice(1);
  return /[.!?]$/.test(t) ? t : `${t}.`;
};

/** The new timing in one plain sentence. */
export function timingText(t: CardTiming): string {
  if (t.applicable === false) return sentence(`Not timed${t.reason ? `: ${t.reason}` : ""}`);
  if (t.status === "small_move") return sentence(`Too small to time${t.reason ? `: ${t.reason}` : ""}`);
  if (t.status !== "ok") return sentence(`Timing still unavailable${t.reason ? `: ${t.reason}` : ""}`);
  const p50 = t.reached?.p50 ?? null;
  if (p50 === "overnight") return "Half the move was already in place at the open: it came overnight.";
  const at = p50 ? clockOf(p50) : null;
  if (!at) return "Timed from the bars.";
  const phase = PHASE_TEXT[t.reached_phase?.p50 ?? ""];
  return `Half the move was in place by ${at} ET${phase ? `, ${phase}` : ""}.`;
}

const FIT_TEXT: Record<string, string> = {
  fits: "the brief’s cause fits this timing",
  too_late: "most of the move came before the brief’s cause",
  after_close: "the brief’s cause came after the close",
  unclear: "whether the brief’s cause fits this timing is unclear",
  unchecked: "the brief’s cause could not be checked against it",
  stale: "the brief’s cause was public before the prior close",
};

/** The brief's cause checked again against the new timing; null when there was none to check. */
export function causeFitText(fit: CauseFit | null | undefined): string | null {
  // A verdict this page doesn't know says nothing rather than something it can't word.
  const what = fit ? FIT_TEXT[fit.verdict] : undefined;
  if (!fit || !what) return null;
  return sentence(`Checked again with the new timing: ${what}${typeof fit.reason === "string" && fit.reason.trim() ? ` (${fit.reason.trim().replace(/[.\s]+$/, "")})` : ""}`);
}

export const RETIMED_LABEL = "Timed later, from bars published after the brief";
export const NEVER_SERVED_TEXT = "Intraday bars for this move were still not available two trading days later, so its timing could not be checked.";

/**
 * A card the later run could still not time. The job writes this whenever the
 * timing is still unavailable on its last session, a failed fetch included, so
 * it says the bars were not available, never that they were not published;
 * the run's own reason follows when it gave one.
 */
export function neverServedText(r: Retime): string {
  const why = typeof r.timing.reason === "string" ? r.timing.reason.trim() : "";
  return why ? `${NEVER_SERVED_TEXT} ${sentence(why)}` : NEVER_SERVED_TEXT;
}
