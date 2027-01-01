/**
 * The markets that more than one of the day's releases gives a usual direction, with each one's direction side by side.
 * An event's own panel sets one release against the market's move, and there the move can "fit"; the release beside it,
 * out at the same minute, can point the other way. The directions are those each panel prints: the same reading
 * (lib/events.ts readEvent) of the same steps. No count, no order by fit, no verdict: the day has one move for each
 * market, and nothing here says what was behind it.
 */
import { moveText, rowState, swingsText, type EventReading } from "./events";
import { nameWithTicker, type Called } from "./names";
import type { EventExplainer, EventExplainers } from "./types";

/**
 * Where a step has no direction once each has been given its own (lib/events.ts directed): none could be read from the
 * event's result (a mixed report, a Fed tone not accepted). And the words for a step that has none by rule.
 */
export const NO_READING = "no direction could be read from its result";
const NO_WAY = "no fixed direction";

export interface SharedMarket {
  instrument: string;
  /** "2-year Treasury yield", "iShares 20+ Year Treasury Bond (TLT)". */
  name: string;
  /** Its one move of the day in words, or that its price is held back, or that the day has none. */
  move: string;
  /** The move is given in usual daily swings too. */
  sized: boolean;
  /** In clock order. `counts`: a direction, "little change" with them. */
  events: { e: EventExplainer; says: string; counts: boolean }[];
  /** Every direction given is the same one. */
  agree: boolean;
}

const ways = (says: string) => says === "up" || says === "down";

/** Only what this day's prices reacted to, and never a company's results: their sector step has no direction. */
const takesPart = (e: EventExplainer) => rowState(e) === "reacted" && (e.kind === "release" || e.kind === "fomc");
const clock = (e: EventExplainer) => `${e.date?.slice(0, 10) ?? ""}T${e.time_et && /^\d{1,2}:\d{2}$/.test(e.time_et) ? e.time_et.padStart(5, "0") : "99"}`;

/** The markets with "up" or "down" from two events or more, in the order of the day's moves; empty when there is none. */
export function sharedMarkets(section: EventExplainers, readingOf: (e: EventExplainer) => EventReading, held: ReadonlySet<string>, called: Called): SharedMarket[] {
  const events = section.items.filter(takesPart).sort((a, b) => clock(a).localeCompare(clock(b)));
  const found = new Map<string, { stored: string | null; events: SharedMarket["events"] }>();
  for (const e of events) {
    for (const s of readingOf(e).steps) {
      if (!s.instrument) continue;
      const m = found.get(s.instrument) ?? { stored: null, events: [] };
      m.stored ??= s.instrument_name ?? null;
      const says = s.expected || NO_READING;
      m.events.push({ e, says, counts: says !== NO_READING && says !== NO_WAY });
      found.set(s.instrument, m);
    }
  }
  const rows = section.day_moves?.rows ?? [];
  const place = (x: string) => { const i = rows.findIndex((r) => r.instrument === x); return i < 0 ? rows.length : i; };
  return [...found].filter(([, m]) => m.events.filter((x) => ways(x.says)).length > 1)
    .sort(([a], [b]) => place(a) - place(b))
    .map(([instrument, m]) => {
      const row = rows.find((r) => r.instrument === instrument);
      const isHeld = held.has(instrument), swings = isHeld ? null : swingsText(row);
      return {
        instrument, name: nameWithTicker(instrument, called(instrument, m.stored)),
        sized: !!swings, move: isHeld ? "its price is held back until confirmed" : typeof row?.move === "number" ? `${moveText(row)}${swings ? `, ${swings}` : ""}` : "no move in this day’s data",
        events: m.events, agree: new Set(m.events.filter((x) => x.counts).map((x) => x.says)).size === 1,
      };
    });
}

/** The words around the list: "release", or "event" where the Fed's decision is among them. */
export function sharedWords(markets: readonly SharedMarket[]) {
  const one = markets.some((m) => m.events.some((x) => x.e.kind !== "release")) ? "event" : "release";
  return {
    title: `Markets with a usual direction from more than one ${one}`,
    lead: `Each market has one move for the day. Under it stands the usual direction for each ${one}’s result: usual, not certain.`,
    differ: `The usual directions differ. The day’s move alone cannot show which ${one} was behind it, if any was.`,
    agree: `The usual directions agree. The day’s move alone cannot show how much came from each ${one}, if any did.`,
  };
}
