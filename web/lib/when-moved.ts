/**
 * When in the day a card's move came, and which scheduled releases came out between the last close and this one: the
 * clock beside the move, with no cause named. Shown before the reader's call, so companies' results are a count here
 * and never a name (one can be the card's own).
 *
 * The timing is the pack's (analyst stats/timing.py) or, where a later run timed the card again, that one (lib/retime.ts):
 * one set of words for both. `reached.p50` is the end of the first five-minute bar at which half of the move was in
 * place, or "overnight"; the move can have gone back since, so it is "first in place". An own-way card times what its
 * usual link to its driver does not account for, not the whole move.
 *
 * Everything else says nothing: a check that is not timed by design, a change over more than one session, a price held
 * back, a timing this page can't read. Keyed on the stored status and check, never on a reason's words.
 */
import type { CalendarEvent, Card, DataPack } from "./types";
import type { FactsPack } from "./card-facts";
import { cardSpans, todayOf } from "./card-facts";
import { monthDay, num, pct } from "./format";
import { whenText } from "./past-cases";
import { isResults } from "./reactions";
import type { CardTiming } from "./retime";

const text = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v.trim() : null);

/** "9:40 a.m." from "2026-11-24T09:40:00-05:00" or "9:40": New York's wall clock as stored, never rounded. */
export function clockOf(at: string): string | null {
  const m = /(?:T|^)(\d{1,2}):(\d{2})/.exec(at);
  if (!m || Number(m[1]) > 23 || Number(m[2]) > 59) return null;
  const h = Number(m[1]);
  return `${h % 12 === 0 ? 12 : h % 12}:${m[2]} ${h < 12 ? "a.m." : "p.m."}`;
}

const PHASE_TEXT: Record<string, string> = {
  first_30_minutes: "in the first 30 minutes",
  rest_of_morning: "later in the morning",
  afternoon: "in the afternoon",
  last_30_minutes: "in the last 30 minutes",
};

export interface MovedAt {
  text: string;
  /** A time was given, so what came out in the stretch can be set beside it. */
  timed: boolean;
}

/** The one sentence on when the card's move came, or null where there is nothing this page can say. */
export function movedAt(card: Card, timing: CardTiming | null | undefined, pack?: FactsPack): MovedAt | null {
  if (!timing || timing.applicable === false) return null;
  const name = text(card.ticker), own = card.check === "own_way";
  if (!name || !(own || card.check === "size" || card.check === "streak")) return null;
  const driver = own ? text(card.lead.detail?.driver) : null;
  if (own && !driver) return null;
  if (cardSpans(card, pack)?.change || pack?.held?.has(name) || (driver && pack?.held?.has(driver))) return null;
  const rest = `The part of ${name}’s move beyond its usual link to ${driver}`;
  if (timing.status === "small_move") {
    return { timed: false, text: own
      ? `${rest} ended the day too close to zero to say when it came.`
      : `${name} ended that day too close to where it started to say when the move came.` };
  }
  if (timing.status === "unavailable") {
    return { timed: false, text: "When in the day it moved is not known: the prices within the day are missing or could not be used." };
  }
  const half = timing.status === "ok" ? text(timing.reached?.p50) : null;
  if (!half) return null;
  if (half === "overnight") {
    return { timed: true, text: own
      ? `${rest}: half of it was already in place at the open: it came overnight.`
      : `Half of ${name}’s move that day was already in place at the open: it came overnight.` };
  }
  const at = clockOf(half);
  if (!at) return null;
  const phase = PHASE_TEXT[timing.reached_phase?.p50 ?? ""];
  return { timed: true, text: `${own ? `${rest}: half of it` : `Half of ${name}’s move that day`} was first in place by ${at} ET${phase ? `, ${phase}` : ""}.` };
}

/** The day's stretches in their order (analyst stats/timing.py, PHASES). A stored day may hold them in any. */
const STRETCHES = ["overnight", "first_30_minutes", "rest_of_morning", "afternoon", "last_30_minutes"] as const;
/** The clock time in minutes, "2026-11-24T09:30:00-05:00" or null, and back as "10:00 a.m.", noon by its name. */
const minutes = (at: unknown): number | null => {
  const m = /T(\d{2}):(\d{2})/.exec(text(at) ?? "");
  return m ? Number(m[1]) * 60 + Number(m[2]) : null;
};
const clock = (m: number) => (m === 720 ? "noon" : clockOf(`${Math.floor(m / 60)}:${String(m % 60).padStart(2, "0")}`)!);

export interface SoFar { heading: string; cells: { at: string; text: string }[]; note: string | null }

/**
 * How far the move had come at the end of each stretch: the parts added up in the day's order, from one timing only.
 * Nothing at all unless every part is there and they end at the timing's own move, which on a size or a streak card is
 * also the percent the card gives. An own-way card's timing leaves out its fit's small daily constant, so its close is
 * not quite the flag's own figure (HD: 6.26% against 6.07%): it stops half an hour short, in one decimal, and says why.
 */
export function movedSoFar(card: Card, timing: CardTiming | null | undefined, pack?: FactsPack): SoFar | null {
  if (timing?.status !== "ok" || !movedAt(card, timing, pack)?.timed) return null;
  const move = timing.move, parts = STRETCHES.map((s) => timing.shares?.[s]);
  if (typeof move !== "number" || !Number.isFinite(move) || !parts.every((p): p is number => typeof p === "number" && Number.isFinite(p))) return null;
  const open = minutes(timing.session?.open), close = minutes(timing.session?.close);
  if (open === null || close === null || !(open + 30 < 720 && 720 < close - 30)) return null;
  let sum = 0;
  const reached = parts.map((p) => (sum += p) * move), own = card.check === "own_way";
  if (pct(reached[4]) !== pct(move) || (!own && pct(move) !== pct(todayOf(card)))) return null;
  const at = ["At the open", `At ${clock(open + 30)}`, "At noon", `At ${clock(close - 30)}`, "At the close"];
  const cells = reached.map((v, i) => ({ at: at[i]!, text: own ? `about ${pct(v, { digits: 1 })}` : pct(v) }));
  return own ? {
    heading: "The size of that part during the day:", // the sentence above it names the part
    cells: cells.slice(0, 4),
    note: `Up to ${clock(close - 30)} only. The whole day’s figure is worked out slightly differently, so the gap between the two is not what the last half hour did.`,
  } : { heading: `How far ${card.ticker} had moved since the last close:`, cells, note: null };
}

/** Where an event falls: between the two closes, outside them, or unknown, with no time on one of the two days. */
type Place = "in" | "out" | "untimed";
interface Stretch { day: string; before: string; from: string; to: string }

/** The two closes, as New York's wall clock ("2026-11-23T16:00"); null when the pack doesn't give both. */
function stretchOf(session: DataPack["session"]): Stretch | null {
  const from = text(session?.prior_close)?.slice(0, 16), to = text(session?.close)?.slice(0, 16);
  return from && to && from < to ? { day: to.slice(0, 10), before: from.slice(0, 10), from, to } : null;
}

/** An event's own clock time as "09:15", for order and for the closes; null for a word ("bmo") or none. */
const hhmm = (e: CalendarEvent, results: boolean) =>
  whenText(e.time_et, results)?.startsWith("at ") ? e.time_et!.trim().padStart(5, "0") : null;

function placeOf(e: CalendarEvent, d: string, results: boolean, s: Stretch): Place {
  if (!d || d < s.before || d > s.day) return "out";
  // A weekend or holiday between the two days lies wholly inside, whatever its time.
  if (d !== s.before && d !== s.day) return "in";
  const said = whenText(e.time_et, results);
  if (!said) return "untimed";
  const at = hhmm(e, results);
  // At the close itself is after it, as in the reactions (analyst stats/events.py timing()).
  if (at) return `${d}T${at}` >= s.from && `${d}T${at}` < s.to ? "in" : "out";
  return (said === "after the close") === (d === s.before) ? "in" : "out";
}

/** An event of the day's calendar and where it falls. */
interface Placed { e: CalendarEvent; results: boolean; place: Place; day: string; order: string; /** From the day's own list. */ own: boolean }

/**
 * The day's calendar, each event with its place, in clock order; null when the pack has no lists or no closes to place
 * them by. A day whose calendar was missing arrives with its lists empty, the coming days' as well: nothing known, which
 * is not nothing scheduled, so that is null too. The card's count and the parts of "Events and reactions" both read it.
 * One of the day's own list with no date is that day's: the list says so.
 */
function placed(pack: Calendar): { stretch: Stretch; all: Placed[] } | null {
  const s = stretchOf(pack.session);
  if (!s || !Array.isArray(pack.events_today) || !Array.isArray(pack.events_prior)) return null;
  if (![pack.events_prior, pack.events_today, pack.events_next].some((l) => Array.isArray(l) && l.length > 0)) return null;
  const listed = [...pack.events_prior.map((e) => ({ e, own: false })), ...pack.events_today.map((e) => ({ e, own: true }))];
  const all = listed.map(({ e, own }) => {
    const results = isResults(text(e.event_key) ?? "", e), day = text(e.date)?.slice(0, 10) ?? (own ? s.day : "");
    const at = hhmm(e, results) ?? (text(e.time_et)?.toLowerCase() === "bmo" ? "09:29" : "23:59");
    return { e, results, place: placeOf(e, day, results, s), day, order: `${day}T${at}`, own };
  });
  return { stretch: s, all: all.sort((a, b) => a.order.localeCompare(b.order)) };
}
type Calendar = Pick<DataPack, "session" | "events_today" | "events_prior" | "events_next">;

/** A sentence that names releases: what stands before them, and each with its own words after its name. */
export interface NamedLine { before: string; named: { e: CalendarEvent; name: string; after: string }[] }
export interface CameOut {
  /** The releases with a known place between the closes; or, with none named, that there was none. */
  releases: NamedLine | null;
  /** Those with no time given, which may lie outside. */
  untimed: NamedLine | null;
  /** Companies' results, counted: what stands before the link to all of them, and after it. */
  results: { before: string; after: string } | null;
}

/** What came out between the last close and this one, for a card: the releases by name, the companies' results as a count. */
export function cameOut(pack: Calendar): CameOut | null {
  const p = placed(pack);
  if (!p) return null;
  const of = (results: boolean, place: Place) => p.all.filter((x) => x.results === results && x.place === place);
  const nameOf = (e: CalendarEvent) => text(e.name) ?? text(e.event_key) ?? "A release";
  const other = (day: string) => (day === p.stretch.day ? "" : ` (${monthDay(day)})`);

  const timed = of(false, "in").map(({ e, day }) => {
    const said = hhmm(e, false) ? `${clockOf(hhmm(e, false)!)} ET` : whenText(e.time_et);
    return { e, name: nameOf(e), after: `${said ? `, ${said}` : ""}${other(day)}` };
  });
  const noTime = of(false, "untimed").map(({ e, day }) => ({ e, name: nameOf(e), after: other(day) }));
  const n = of(true, "in").length, more = of(true, "untimed").length;
  const companies = (k: number) => (k === 1 ? "1 company’s results" : `${num(k, 0)} companies’ results`);
  const noTimeGiven = (k: number) => `from that day or the day before, ${k === 1 && n > 0 ? "has" : "have"} no time given`;
  return {
    releases: timed.length ? { before: "Scheduled releases between the last close and this one: ", named: timed }
      : noTime.length ? null : { before: "No scheduled release between the last close and this one in this day’s data.", named: [] },
    untimed: noTime.length ? { before: `${UNPLACED}: `, named: noTime } : null,
    results: n > 0 ? { before: `${companies(n)} also came out in this stretch: see `, after: more > 0 ? `. ${num(more, 0)} more, ${noTimeGiven(more)}.` : "." }
      : more > 0 ? { before: `${companies(more)}, ${noTimeGiven(more)}: see `, after: "." } : null,
  };
}

const UNPLACED = "With no time given, so perhaps outside that stretch";

/** One part of the day's calendar, under the words that say where it falls. */
export interface CalendarPart { heading: string; events: CalendarEvent[] }

/**
 * The day's calendar in its parts, the releases first in each; null where it cannot be placed (see placed), and
 * the day's own list stands as it is. What an earlier day's list holds from before the last close is left out. Only an
 * event of this day or later is ever called "after": one of the day's own list from before the stretch, which no pack
 * should hold, has a part of its own, last, and is counted nowhere.
 */
export function calendarParts(pack: Calendar): CalendarPart[] | null {
  const p = placed(pack);
  if (!p) return null;
  const part = (heading: string, has: (x: Placed) => boolean): CalendarPart => {
    const found = p.all.filter(has);
    return { heading, events: [...found.filter((x) => !x.results), ...found.filter((x) => x.results)].map((x) => x.e) };
  };
  return [
    part("Between the last close and this one", (x) => x.place === "in"),
    part("After this day’s close", (x) => x.place === "out" && x.day >= p.stretch.day),
    part(UNPLACED, (x) => x.place === "untimed"),
    part("Before the last close", (x) => x.own && x.place === "out" && x.day < p.stretch.day),
  ].filter((x) => x.events.length > 0);
}

export const FIVE_MINUTES = "Prices are read every five minutes, so times within five minutes of each other cannot be put in order.";
export const CLOCK_ONLY = "The clock can rule a cause out; it cannot prove one.";
