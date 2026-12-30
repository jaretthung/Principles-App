/**
 * The day's reaction rows (`pack.reactions`), put into one table per window. Events that came out between the same two
 * closes share one price move: a table under each name reads as if each had a move of its own.
 *
 * The rows carry no closes. analyst stats/events.py fixes a window by the event's `date` and `timing`, and for an event
 * during the session by its clock time too (its half hour starts there), so those are the key, never equal figures:
 *  - pre and post: same date and timing;
 *  - during: the same clock time as well, found by the event's id among the pack's events; none found stands alone, and
 *    so do results "during market hours", whose stored 12:00 is a code, not a time (lib/past-cases.ts, whenText);
 *  - unknown joins only unknown; a row without a timing or a date, and an event whose rows disagree, stand alone.
 * Equal figures are only a second lock: events with one window but different figures stay apart, since that is a fault
 * in the data and one table would hide it.
 */
import type { CalendarEvent, DataPack, Reaction } from "./types";
import { monthDay } from "./format";
import { whenText } from "./past-cases";

export interface ReactedEvent {
  key: string;
  /** The event as the pack lists it, today's or the day before's; none when it lists no such event. */
  event: CalendarEvent | null;
  /** The event's own day, "2026-11-23"; null when its rows give none. */
  date: string | null;
  timing: string | null;
  rows: Reaction[];
}
export interface ReactionTable {
  events: ReactedEvent[];
  rows: Reaction[];
}

const text = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v.trim() : null);
/** An event that is a company's results, not a release. */
export const isResults = (key: string, e: CalendarEvent | null) => e?.unit === "EPS" || key.startsWith("EARNINGS:");

/** When the event came out, in the page's words: its own time first, else what its rows' timing says. */
export function reactedWhen(e: ReactedEvent): string {
  const own = whenText(e.event?.time_et, isResults(e.key, e.event));
  if (own) return own.replace(/^at /, "");
  return e.timing === "pre" ? "before the open" : e.timing === "post" ? "after the close" : e.timing === "during" ? "during market hours" : "time not given";
}

/** The window's own fields as one key, or null for an event that stands alone. */
function windowOf(e: ReactedEvent): string | null {
  if (!e.date || !e.timing) return null;
  if (e.timing !== "during") return `${e.date} ${e.timing}`;
  const at = text(e.event?.time_et);
  return at && whenText(at, isResults(e.key, e.event))?.startsWith("at ") ? `${e.date} during ${at}` : null;
}

/** A table's figures as printed: a held-back price prints none, and an empty cell equals an empty cell. */
const figuresOf = (rows: Reaction[], held: ReadonlySet<string>) =>
  JSON.stringify(rows.map((r) => (held.has(r.ticker) ? [r.ticker] : [r.ticker, r.r_30m ?? null, r.r_close ?? null, r.r_next_day ?? null])).sort((a, b) => String(a[0]).localeCompare(String(b[0]))));

export function reactionTables(
  reactions: readonly Reaction[], events: readonly CalendarEvent[], held: ReadonlySet<string> = new Set(),
): ReactionTable[] {
  // One event's rows: its id, key and own day, so one release on two days is two events.
  const byEvent = new Map<string, Reaction[]>();
  for (const r of reactions) {
    const k = JSON.stringify([r.event_id ?? null, r.event_key || "Event", text(r.date)?.slice(0, 10) ?? null]);
    byEvent.set(k, [...(byEvent.get(k) ?? []), r]);
  }
  const tables: ReactionTable[] = [];
  const at = new Map<string, ReactionTable>();
  for (const [k, rows] of byEvent) {
    const [id, key, date] = JSON.parse(k) as [string | number | null, string, string | null];
    const timing = text(rows[0]!.timing);
    const e: ReactedEvent = {
      key, date, rows,
      event: (id === null ? undefined : events.find((x) => x.id === id)) ?? null,
      timing: rows.every((r) => text(r.timing) === timing) ? timing : null,
    };
    const window = windowOf(e);
    const lock = window && `${window} ${figuresOf(rows, held)}`;
    const table = lock ? at.get(lock) : undefined;
    if (table) { table.events.push(e); continue; }
    const made = { events: [e], rows };
    tables.push(made);
    if (lock) at.set(lock, made);
  }
  return tables;
}

/** What the events of one table share: said once above their names, and in the table's caption. */
export function sharedWords(t: ReactionTable): { sentence: string; caption: string } {
  const e = t.events[0]!, day = monthDay(e.date!);
  const [came, on] = e.timing === "pre" ? ["before the same open", `before the open on ${day}`]
    : e.timing === "post" ? ["after the same close", `after the close on ${day}`]
    : e.timing === "during" ? ["at the same time", `at ${reactedWhen(e)} on ${day}`]
    : ["on the same day, with no time given", `on ${day}, time not given`];
  return { sentence: `These came out ${came}, so these prices cannot tell them apart.`, caption: `Prices after what came out ${on}` };
}

/**
 * The evening before and the morning of one day are two windows that end at one close and start at one close: their
 * "At the close" figures are the same prices. Said under the second of the two, only where it stands right below the
 * first and every figure of the two columns is the same.
 */
export function sameCloseText(above: ReactionTable | undefined, t: ReactionTable, pack: Pick<DataPack, "date" | "session">, held: ReadonlySet<string> = new Set()): string | null {
  const day = pack.date.slice(0, 10), before = text(pack.session?.prior_date)?.slice(0, 10);
  if (!above || !before) return null;
  const is = (x: ReactionTable) => (x.events[0]!.timing === "pre" && x.events[0]!.date === day ? "morning"
    : x.events[0]!.timing === "post" && x.events[0]!.date === before ? "evening" : null);
  const a = is(above), b = is(t);
  if (!a || !b || a === b) return null;
  const closes = (x: ReactionTable) => x.rows.filter((r) => !held.has(r.ticker)).map((r) => [r.ticker, r.r_close ?? null] as const)
    .sort((x, y) => x[0].localeCompare(y[0]));
  const mine = closes(t);
  if (!mine.some(([, r]) => r !== null) || JSON.stringify(mine) !== JSON.stringify(closes(above))) return null;
  return "At the close these are the same prices as in the table above: both run from the last close to this one, so they cannot tell the two groups apart either.";
}
