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
import type { DataPack, EventExplainer, EventExplainers, ExplainerMove, OutcomeRow } from "./types";
import { MINUS, NA, andList, delta } from "./format";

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
  const digits = a >= 1000 ? 0 : a >= 100 ? 1 : 2;
  const body = a.toLocaleString("en-US", { maximumFractionDigits: digits });
  return v < 0 ? `${MINUS}${body}` : body;
}

/** A value in a release's units: "0.4%", "250 thousand", "4.3%". */
export function withUnits(v: number | null | undefined, units: string | null | undefined): string {
  const n = plainNumber(v);
  if (n === NA) return n;
  if (units === "%") return `${n}%`;
  if (units === "thousands") return `${n} thousand`;
  return units ? `${n} ${units}` : n;
}

/** EPS in dollars: "$1.10", "−$0.20". */
export function dollars(v: number | null | undefined): string {
  if (typeof v !== "number" || !Number.isFinite(v)) return NA;
  const body = `$${Math.abs(v).toFixed(2)}`;
  return v < 0 ? `${MINUS}${body}` : body;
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
export function headlineOutcome(e: EventExplainer): string | null {
  if (e.status !== "pass" || !e.outcome) return null;
  if (e.kind === "earnings") {
    const est = e.expectations?.basis === "provider_estimate" && typeof e.outcome.eps_estimate === "number"
      ? `${e.expectations.note ?? "estimate"} ${dollars(e.outcome.eps_estimate)}` : null;
    if (typeof e.outcome.eps_actual !== "number") return est ? `EPS not out yet; ${est}` : null;
    return `EPS ${dollars(e.outcome.eps_actual)}${est ? `; ${est}` : ""}`;
  }
  const r = headlineRow(e);
  if (!r || typeof r.first_print !== "number") return null;
  return `${r.name}: ${withUnits(r.first_print, r.units)} (previous ${previousText(r)})`;
}

export type RowState = "withheld" | "pending" | "reacted";
export const rowState = (e: EventExplainer): RowState =>
  e.status !== "pass" ? "withheld" : e.state === "pending" ? "pending" : "reacted";

export const PENDING_TEXT = "Reported after today’s close: it reacts at the next session, so there are no moves yet.";
export const USUALLY_SMALL_TEXT = "Markets rarely move much on this release.";
/** Between the general rule and today's verdicts, when today is read against a proxy. */
export const PROXY_TODAY_TEXT =
  "That is the general rule. Today is read against a naive proxy, not a consensus forecast, so the verdicts below say only how prices moved against the usual direction, not how today compared with what anyone forecast.";
/** Where the band would be, on a day no event reacted, when the pack gives no reason. */
export const NO_EVENTS_TEXT = "No scheduled release or tracked company result reacted today";

/** A move as the pack gives it: "+12.0 bp", "−2.00%". */
export function moveText(m: ExplainerMove | null | undefined): string {
  if (!m || typeof m.move !== "number") return NA;
  return m.units === "bp" ? `${delta(m.move, 1)} bp` : `${delta(m.move, 2)}%`;
}

/** "+2.4 usual daily swings", or null when the pack has no swing for it. */
export function swingsText(m: ExplainerMove | null | undefined): string | null {
  if (!m || typeof m.swings !== "number") return null;
  return `${delta(m.swings, 1)} usual daily ${Math.abs(m.swings) === 1 ? "swing" : "swings"}`;
}

/** Which way today's reading points this step, as a sentence; null with no reading. */
export function usuallyText(expected: string | null | undefined): string | null {
  if (!expected) return null;
  if (expected === "no fixed direction") return "This step has no fixed direction.";
  if (expected === "little change") return "Today’s reading points to little change.";
  return `Today’s reading points ${expected}.`;
}

/** A step's verdict in words; the caveat goes with every chain that shows one. */
export function verdictText(verdict: string | undefined, reason: string | null | undefined, flatSwings = 0.5): string {
  switch (verdict) {
    case "fits": return "fits the usual direction";
    case "against": return "went the other way";
    case "flat": return `flat: under ${plainNumber(flatSwings)} of a usual daily swing`;
    case "not_judged": return reason ? `not judged: ${reason}` : "not judged";
    default: return "not judged";
  }
}

/**
 * The events this one shares its session with, by name. Their moves cannot
 * be told apart, so the page says so.
 */
export function sharedText(e: EventExplainer, all: EventExplainer[]): string | null {
  const names = (e.shared_with ?? [])
    .map((id) => all.find((o) => o.id === id)?.name)
    .filter((n): n is string => typeof n === "string" && n.length > 0);
  if (names.length === 0) return null;
  return `The same session also reacted to ${andList(names)}, so the moves cannot be put down to this event alone.`;
}

/** The URL that opens an event in the panel. */
export const eventHref = (date: string, e: Pick<EventExplainer, "id">) => `/days/${date}?event=${encodeURIComponent(e.id)}`;
/** An id from the URL, only in the schema's form. */
export const isEventId = (v: string | undefined | null): v is string => typeof v === "string" && /^[a-z0-9-]{1,120}$/.test(v);
