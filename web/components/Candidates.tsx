import Link from "next/link";
import { LinkPending } from "@/components/LinkPending";
import type { CandidateItem, Card, EventExplainer } from "@/lib/types";
import { eventOfCandidate } from "@/lib/day-links";
import { eventHref } from "@/lib/events";
import { num } from "@/lib/format";
import { namedOn } from "@/lib/names";
import { CANDIDATES_FAILED, CANDIDATE_LABEL, byKind, candidateSentence, candidatesOf, timeKnown } from "@/lib/summary";

/**
 * What else there was on the card's day: what happened, apart from what only moved as well. A result is something a
 * move can follow from; another company's fall may have the same cause as the card's. Each list says what its items
 * share and no more, and one with nothing in it is left out: no event listed is not a day without one. An item of a
 * kind this page does not know stands after both, called neither.
 */
export function Candidates({ card, date, at, pack, events, headingId }: {
  card: Card;
  date: string;
  /** The path the day is shown at (see cardHref). */
  at: string;
  /** The day's pack, for the names. */
  pack: unknown;
  /** The day's events, for an item's link to its panel. */
  events: readonly EventExplainer[];
  headingId: string;
}) {
  const cands = candidatesOf(card);
  if (!cands) return null;
  const words = { named: namedOn(pack), date };
  const { events: happened, moves, others } = byKind(cands.items);
  const list = (items: CandidateItem[], labelledBy?: string) => (
    <ul aria-labelledby={labelledBy}>
      {items.map((it, k) => {
        const e = eventOfCandidate(it, events);
        return (
          <li key={k} data-kind={it.kind}>
            <span className="candidates__label">{typeof it.label === "string" && it.label ? it.label : CANDIDATE_LABEL}:</span>{" "}
            {candidateSentence(it, words)}.
            {e && (
              <>
                {" "}
                <Link className="across" href={eventHref(date, e, at)} scroll={false} prefetch={false} data-panel-link="" data-testid="candidate-event"
                  aria-label={`About this event: ${typeof it.name === "string" && it.name.trim() ? it.name.trim() : e.name}`}>
                  About this event<LinkPending />
                </Link>
              </>
            )}
          </li>
        );
      })}
    </ul>
  );
  return (
    <section className="candidates" aria-labelledby={headingId} data-testid="cause-candidates">
      <h4 id={headingId}>Also on this day</h4>
      {cands.items.length === 0 && <p className="quiet-line">{cands.failed ? CANDIDATES_FAILED : "No same-day candidates were found."}</p>}
      {happened.length > 0 && (
        <div className="candidates__part" data-testid="candidates-events">
          <h5 id={`${headingId}-events`}>Events around that time</h5>
          <p className="quiet-line">
            From the close before to this day’s close.{happened.every(timeKnown) ? null : " Where an event’s time isn’t known, it may fall outside that."}
          </p>
          {list(happened, `${headingId}-events`)}
        </div>
      )}
      {moves.length > 0 && (
        <div className="candidates__part" data-testid="candidates-moves">
          <h5 id={`${headingId}-moves`}>Also moved that day</h5>
          <p className="quiet-line">They moved on the same day. That alone doesn’t show that one moved the other.</p>
          {list(moves, `${headingId}-moves`)}
        </div>
      )}
      {others.length > 0 && list(others, headingId)}
      {cands.more > 0 && (
        <p className="quiet-line">{num(cands.more, 0)} more found, not listed: {cands.more === 1 ? "an event or a move" : "events or moves"}.</p>
      )}
      {cands.peers && <p className="quiet-line" data-testid="peer-note">{cands.peers}</p>}
    </section>
  );
}
