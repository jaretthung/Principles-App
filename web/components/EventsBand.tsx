import { hrefFor } from "@/lib/entities";
import Link from "next/link";
import { LinkPending } from "@/components/LinkPending";
import type { EventExplainer, EventExplainers } from "@/lib/types";
import { delta, monthDay, num, whenBeside } from "@/lib/format";
import type { Called } from "@/lib/names";
import {
  DIRECTION_WORDS, NO_EVENTS_TEXT, capFirst, eventHref, headlineOutcome, headlineRow, heldBackMovesText, moveText, readEvent, rowState,
  storedName,
  withUnits, type EventReading,
} from "@/lib/events";
import {
  DISAGREE_TEXT, SURPRISE_BASIS, SURPRISE_LEGEND, TICKS_LEGEND, anyDrawn, anyItem, anyTicks, basesDisagree, surpriseRows, type SurpriseRow, type surprisesOf,
} from "@/lib/surprises";
import { LINKS_ERROR_TEXT, LINKS_OLDER_TEXT, SIDES_RELEASE, testedCount, type PrincipleLine, type ReleaseLinksView } from "@/lib/release-links";
import { SwingNote } from "./SwingNote";
import { PrinciplesGate } from "./WhyGate";
import { SharedMarkets } from "./SharedMarkets";
import { sharedMarkets } from "@/lib/shared-markets";
import { Term } from "@/components/Term";
import { RowsTable } from "./RowsTable";

/** When it came out. The list holds what the page's session reacted to, so results of the evening before stand in it. */
const whenIn = (e: EventExplainer, date: string) => whenBeside(e.when?.trim() || null, e.date, date);

/**
 * Events today: each event that moved prices today, what came out and how it
 * read against its basis (the pack's words), opening into the panel. The day's
 * moves are shown here once: every event on the day shares them, so they
 * never sit under one event.
 *
 * A release with surprises shows each of its series against the naive proxy, sized in that series' own typical
 * surprises on one scale shared by every release row (lib/surprises.ts). Every other row is its name, its time and
 * one line; the rest is in the event's panel.
 */
export function EventsBand({ section, date, at, readings, surprises, links = { state: "none" }, held, called = storedName, dayCards }: {
  section: EventExplainers; date: string;
  /** The path the day is shown at (see eventHref). */
  at?: string;
  /** Each event as read with the written brief (brief-draft/5), by id; the pack's own reading without one. */
  readings?: Map<string, EventReading>;
  /** The pack's surprises and their history (lib/surprises.ts); absent on packs before stage 1. */
  surprises?: ReturnType<typeof surprisesOf>;
  /** Which principles each release tested, from tonight's library board. */
  links?: ReleaseLinksView;
  /** Tickers whose price is held back today (lib/events.ts heldToday): their day's-moves rows are left out. */
  held?: ReadonlySet<string>;
  /** What each instrument is called (lib/names.ts); without it, only what the row stores. */
  called?: Called;
  /** The day's card ids: what gives the chains away waits with the day's story (components/SharedMarkets.tsx). */
  dayCards?: readonly string[];
}) {
  const items = section.items;
  // One quiet line where the band would be, so an absent band is never read as missing data.
  if (items.length === 0) {
    return <p className="quiet-line events-none" data-testid="events-none">{NO_EVENTS_TEXT}.</p>;
  }
  const rowsOf = new Map(items.map((e) => [e.id, e.status === "pass" && e.kind === "release" && surprises ? surpriseRows(e.event_key, surprises) : []]));
  const allRows = [...rowsOf.values()].flat();
  const releases = items.some((e) => e.status === "pass" && e.kind === "release");
  const linesOf = (e: (typeof items)[number]) =>
    links.state === "links" && rowState(e) !== "withheld" ? links.byKey.get(e.event_key) ?? [] : [];
  // The board's today-size rule, once in each release's gate whose line says today's figure decided: each gate opens on
  // its own, so a reader who opens only one of them still finds the rule beside its line.
  const sizeText = links.state === "links" ? links.sizeText : null;
  const moves = section.day_moves;
  // A row whose price is held back today is left out and named with the pack's own list, whatever the pack says of it.
  const rows = (moves?.rows ?? []).filter((r) => !held?.has(r.instrument));
  const dropped = (moves?.rows ?? []).filter((r) => held?.has(r.instrument)).map((r) => ({ instrument: r.instrument, instrument_name: r.instrument_name }));
  const heldMoves = heldBackMovesText(dropped.length > 0 ? [...(Array.isArray(moves?.held_back) ? moves.held_back : []), ...dropped] : moves?.held_back, called);
  return (
    <section className="events-band" aria-labelledby="events-title" data-testid="events-band">
      <div className="events-band__head">
        <h2 id="events-title">Events on {monthDay(date)}</h2>
        <p className="events-band__sub">{capFirst(section.label)}.</p>
        {/* Wherever a surprise figure prints, the line says what it is measured against (not a consensus), drawn or not. */}
        {anyItem(allRows) && (
          <p className="events-band__legend" data-testid="surprise-legend">
            <Term id="surprise">Surprise</Term> {anyDrawn(allRows) ? SURPRISE_LEGEND : SURPRISE_BASIS}
            {anyTicks(allRows) && <> <span data-testid="surprise-legend-ticks">{TICKS_LEGEND}</span></>}
          </p>
        )}
        {releases && links.state === "error" && <p className="events-band__legend" data-testid="links-error">{LINKS_ERROR_TEXT}</p>}
        {releases && links.state === "older" && <p className="events-band__legend" data-testid="links-older">{LINKS_OLDER_TEXT}</p>}
      </div>
      <ul className="events-list" data-testid="events-list">
        {items.map((e) => {
          const state = rowState(e);
          const r = readings?.get(e.id) ?? readEvent(e, section);
          const rows = rowsOf.get(e.id) ?? [];
          const lines = linesOf(e);
          return (
            <li key={e.id} className="event-row" data-state={state} data-testid="event-row" data-event={e.id}>
              <p className="event-row__head">
                <Link id={`event-${e.id}`} className="event-row__name" href={eventHref(date, e, at)} scroll={false} prefetch={false} data-panel-link="">{e.name}<LinkPending /></Link>
                {" "}
                <span className="event-row__when">
                  {"· "}{whenIn(e, date)}
                  {state === "pending" && <>, reacts next trading day</>}
                </span>
              </p>
              {state === "withheld" ? (
                <p className="event-row__line">Not shown: {e.withheld_reason ?? "it did not pass the checks"}.</p>
              ) : rows.length > 0 ? (
                <ReleaseBody e={e} r={r} rows={rows} />
              ) : (
                <OneLine e={e} r={r} />
              )}
              {lines.length > 0 && (
                <Principles date={date} eventKey={e.event_key} lines={lines} sizeText={lines.some((l) => l.sides) ? sizeText : null} />
              )}
            </li>
          );
        })}
      </ul>
      {(section.more_earnings ?? 0) > 0 && (
        <p className="quiet-line" data-testid="more-earnings">
          {num(section.more_earnings!, 0)} more company {section.more_earnings === 1 ? "result" : "results"} on this day, not listed.
        </p>
      )}
      <SharedMarkets markets={sharedMarkets(section, (e) => readings?.get(e.id) ?? readEvent(e, section), held ?? new Set(), called)} date={date} at={at} dayCards={dayCards} />
      {moves && (rows.length > 0 || heldMoves) && (
        <details className="events-moves" data-testid="day-moves">
          <summary>{capFirst(moves.label)}</summary>
          {rows.length > 0 && (
            <RowsTable
              caption={`${capFirst(moves.label)}${moves.window ? `, ${moves.window}` : ""}`}
              heads={["Instrument", "Move", "Times its usual daily swing"]}
              rows={rows.map((r) => ({
                key: r.instrument,
                name: called(r.instrument, r.instrument_name) ? `${called(r.instrument, r.instrument_name)} (${r.instrument})` : r.instrument,
                cells: [moveText(r), typeof r.swings === "number" ? delta(r.swings, 1) : "n/a"],
              }))}
            />
          )}
          {/* Under the table: what it leaves out, and why, so a missing row is never read as no move. */}
          {heldMoves && <p className="quiet-line" data-testid="day-moves-held">{heldMoves}</p>}
          {rows.length > 0 && <SwingNote />}
          {moves.window && <p className="quiet-line">From the {moves.window}.</p>}
        </details>
      )}
    </section>
  );
}

/**
 * Any row without surprise rows: one line. A release from a pack with no surprises keeps its outcome (first print,
 * previous); FOMC says the tone code accepted; earnings say the result and any guidance, the estimate's value going
 * to the panel.
 */
function OneLine({ e, r }: { e: EventExplainer; r: EventReading }) {
  const label = r.direction?.label;
  const outcome = headlineOutcome(e, r.consensus, { estimate: e.kind !== "earnings" });
  if (e.kind === "fomc" && r.tone && label) {
    return (
      <p className="event-row__line">
        <span className="event-row__label" data-testid="event-label">{capFirst(label)}</span>
        <span className="event-row__sourced" data-testid="event-sourced">, as the news read the Fed’s tone</span>
      </p>
    );
  }
  const sourced = r.guidance ? `guidance ${DIRECTION_WORDS[r.guidance.direction]!.toLowerCase()}`
    : r.tone ? `tone, as the news read it: ${DIRECTION_WORDS[r.tone.direction]!.toLowerCase()}` : null;
  if (!label && !outcome && !sourced) return null;
  return (
    <p className="event-row__line">
      {label && <span className="event-row__label" data-testid="event-label">{capFirst(label)}</span>}
      {label && outcome && ": "}
      {outcome && <span className="event-row__outcome" data-testid="event-outcome">{outcome}</span>}
      {/* What code accepted from the news (brief-draft/5): a company's guidance, the Fed's tone. */}
      {sourced && <span className="event-row__sourced" data-testid="event-sourced">{label || outcome ? `; ${sourced}` : capFirst(sourced)}</span>}
      {r.basis === "proxy" && e.expectations?.note && <span className="event-row__basis"> ({e.expectations.note})</span>}
    </p>
  );
}

/**
 * A release with surprises: the lead (a consensus code accepted comes first, as the market trades against it; else
 * the pack's reading against the proxy), then one row per series against the proxy. When the two stored directions
 * differ, one fixed sentence says so.
 */
function ReleaseBody({ e, r, rows }: { e: EventExplainer; r: EventReading; rows: SurpriseRow[] }) {
  const label = r.direction?.label;
  const head = headlineRow(e);
  const disagree = r.basis === "consensus" && basesDisagree(r.direction?.word, e.direction?.word);
  return (
    <>
      {label && (
        <p className="event-row__line">
          <span className="event-row__label" data-testid="event-label">{capFirst(label)}</span>
          {r.consensus && (
            <span data-testid="event-consensus-lead">
              {" "}(consensus {withUnits(r.consensus.value, r.consensus.units)}{head ? ` for ${head.name}` : ""})
            </span>
          )}
        </p>
      )}
      {disagree && <p className="event-row__line event-row__note" data-testid="event-disagree">{DISAGREE_TEXT}</p>}
      <ul className="srows" data-testid="surprise-rows">
        {rows.map((s) => (s.kind === "missing" ? (
          <li key={s.series} className="srow srow--missing" data-series={s.series} data-testid="surprise-missing">{s.text}.</li>
        ) : (
          <li key={s.series} className="srow" data-series={s.series} data-tone={s.tone} data-testid="surprise-row">
            <span className="visually-hidden">{s.sentence}</span>
            <span className="srow__text" aria-hidden="true">
              {s.text}{s.unsized && <span className="srow__unsized" data-testid="surprise-unsized">; {s.unsized}</span>}
            </span>
            {/* A series with no size and no sized history has nothing to draw: no empty track. */}
            <span className="srow__track">{(s.x !== null || s.ticks.length > 0) && <SurpriseTrack row={s} />}</span>
            <span className="srow__badge" aria-hidden="true">
              {s.badge && <span className="badge" data-testid="surprise-size">{s.badge}</span>}
            </span>
          </li>
        )))}
      </ul>
    </>
  );
}

/** The shared scale: centre at the proxy, ±4 typical surprises, earlier releases as faint ticks, today as the dot. */
function SurpriseTrack({ row }: { row: Extract<SurpriseRow, { kind: "item" }> }) {
  return (
    <svg className="srow__svg" aria-hidden="true" focusable="false">
      <line x1="0" x2="100%" y1="50%" y2="50%" className="srow__axis" />
      <line x1="50%" x2="50%" y1="10%" y2="90%" className="srow__centre" />
      {row.ticks.map((x, i) => <line key={i} x1={`${x}%`} x2={`${x}%`} y1="25%" y2="75%" className="srow__tick" data-testid="surprise-tick" />)}
      {row.x !== null && (
        <svg x={`${row.x}%`} y="50%" width="1" height="1" overflow="visible" data-testid="surprise-dot">
          {/* Past the scale: the dot sits at the end and a break follows it, as on the strip. */}
          {row.beyond !== 0 && (
            <g className="srow__break" transform={row.beyond < 0 ? "scale(-1 1)" : undefined} data-testid="surprise-beyond">
              <line x1="8" y1="5" x2="11" y2="-5" />
              <line x1="12" y1="5" x2="15" y2="-5" />
            </g>
          )}
          <circle r="5" className="srow__dot" />
        </svg>
      )}
    </svg>
  );
}

/**
 * The principles a release tested, in the library's words, with what tonight's board says of each. In practice mode
 * they wait behind the count, which is a fact: printing the claim beside the release would hand over the direction
 * for the cards below. The same reveal as the cards' (lib/hide-why.ts), so it opens without the page's code too.
 */
function Principles({ date, eventKey, lines, sizeText }: { date: string; eventKey: string; lines: PrincipleLine[]; sizeText: string | null }) {
  const id = `tested-${eventKey.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`;
  return (
    <PrinciplesGate date={date} revealKey={`release:${eventKey}`} count={testedCount(lines.length)} focusId={id}>
      <ul className="event-tested" id={id} tabIndex={-1} data-testid="event-tested">
        {lines.map((l) => (
          <li key={l.claim} data-fired={l.fired ? "" : undefined}>
            Principle tested: <Link href={hrefFor({ kind: "principle", id: l.claim })}>{l.statement.replace(/\.$/, "")}</Link>. {l.result}.
            {l.sides && <> <Term id="sides">Sides differ</Term>: <span data-testid="sides-differ">{SIDES_RELEASE}</span></>}
          </li>
        ))}
      </ul>
      {sizeText && <p className="quiet-line" data-testid="today-size-text">{sizeText}</p>}
    </PrinciplesGate>
  );
}
