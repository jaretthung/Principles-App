import Link from "next/link";
import type { EventExplainers } from "@/lib/types";
import { num } from "@/lib/format";
import {
  DIRECTION_WORDS, NO_EVENTS_TEXT, capFirst, eventHref, headlineOutcome, moveText, readEvent, rowState, swingsText, type EventReading,
} from "@/lib/events";

/**
 * Events today: each event that moved prices today, what came out and how it
 * read against its basis (the pack's words), opening into the panel. The day's
 * moves are shown here once: every event on the day shares them, so they
 * never sit under one event.
 */
export function EventsBand({ section, date, at, readings }: {
  section: EventExplainers; date: string;
  /** The path the day is shown at (see eventHref). */
  at?: string;
  /** Each event as read with the written brief (brief-draft/5), by id; the pack's own reading without one. */
  readings?: Map<string, EventReading>;
}) {
  const items = section.items;
  // One quiet line where the band would be, so an absent band is never read as missing data.
  if (items.length === 0) {
    return <p className="quiet-line events-none" data-testid="events-none">{capFirst(section.note ?? NO_EVENTS_TEXT)}.</p>;
  }
  return (
    <section className="events-band" aria-labelledby="events-title" data-testid="events-band">
      <div className="events-band__head">
        <h2 id="events-title">Events today</h2>
        <p className="events-band__sub">{capFirst(section.label)}.</p>
      </div>
      <ul className="events-list" data-testid="events-list">
          {items.map((e) => {
            const state = rowState(e);
            const r = readings?.get(e.id) ?? readEvent(e, section);
            const outcome = headlineOutcome(e, r.consensus);
            const label = r.direction?.label;
            const sourced = r.guidance ? `guidance ${DIRECTION_WORDS[r.guidance.direction]!.toLowerCase()}`
              : r.tone ? `tone, as the news read it: ${DIRECTION_WORDS[r.tone.direction]!.toLowerCase()}` : null;
            return (
              <li key={e.id} className="event-row" data-state={state} data-testid="event-row" data-event={e.id}>
                <Link id={`event-${e.id}`} className="event-row__name" href={eventHref(date, e, at)} scroll={false} data-panel-link="">{e.name}</Link>
                <span className="event-row__when">
                  {e.when ?? "time not given"}
                  {state === "pending" && <>, reacts next session</>}
                </span>
                {state === "withheld" ? (
                  <span className="event-row__line">Not shown: {e.withheld_reason ?? "it did not pass the checks"}.</span>
                ) : (label || outcome || sourced) && (
                  <span className="event-row__line">
                    {label && <span className="event-row__label" data-testid="event-label">{capFirst(label)}</span>}
                    {label && outcome && ": "}
                    {outcome && <span className="event-row__outcome" data-testid="event-outcome">{outcome}</span>}
                    {sourced && (
                      /* What code accepted from the news (brief-draft/5): a company's guidance, the Fed's tone. */
                      <span className="event-row__sourced" data-testid="event-sourced">{label || outcome ? `; ${sourced}` : capFirst(sourced)}</span>
                    )}
                    {r.basis === "proxy" && e.expectations?.note && (
                      <span className="event-row__basis"> ({e.expectations.note})</span>
                    )}
                  </span>
                )}
              </li>
            );
          })}
      </ul>
      {(section.more_earnings ?? 0) > 0 && (
        <p className="quiet-line" data-testid="more-earnings">
          {num(section.more_earnings!, 0)} more company {section.more_earnings === 1 ? "result" : "results"} today, not listed.
        </p>
      )}
      {section.day_moves && section.day_moves.rows.length > 0 && (
        <details className="events-moves" data-testid="day-moves">
          <summary>{capFirst(section.day_moves.label)}</summary>
          <table>
            <caption className="visually-hidden">
              {capFirst(section.day_moves.label)}{section.day_moves.window ? `, ${section.day_moves.window}` : ""}
            </caption>
            <thead>
              <tr>
                <th scope="col">Instrument</th>
                <th scope="col" className="n">Move</th>
                <th scope="col" className="n">Usual daily swings</th>
              </tr>
            </thead>
            <tbody>
              {section.day_moves.rows.map((r) => (
                <tr key={r.instrument}>
                  <th scope="row">{r.instrument_name && r.instrument_name !== r.instrument ? `${r.instrument_name} (${r.instrument})` : r.instrument}</th>
                  <td className="n num">{moveText(r)}</td>
                  <td className="n num">{swingsText(r)?.replace(/ usual daily swings?$/, "") ?? "n/a"}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {section.day_moves.window && <p className="quiet-line">From the {section.day_moves.window}.</p>}
        </details>
      )}
    </section>
  );
}
