import type { BriefStatus, Card, Verdict } from "@/lib/types";
import { COUNTED_DAYS, cardAnchor, cardId, describe, relationOf, subjectName, typeset } from "@/lib/describe";
import { num, rarity, z } from "@/lib/format";
import { explanationFor } from "@/lib/explanation";
import { Explanation } from "./Explanation";
import { SimilarTrigger } from "./SimilarTrigger";
import { SplitBar } from "./SplitBar";
import { Segments } from "./Segments";
import { WrittenWhy } from "./WrittenBrief";
import { ROBUST_Z_ID } from "./Glance";
import type { WrittenCard, WrittenSource } from "@/lib/written";

const SHOWN_MEMBERS = 8;

/**
 * One event. Reads in a fixed order: what happened, how rare it was, why
 * (Phase 2), then what backs it up.
 *
 * With a written brief, its title, what-happened and explanation take those
 * places, joined by card id; the evidence below is the same either way.
 * When the brief was withheld, the "why" says so.
 */
export function CardView({
  card, rank, status, verdict, tests, written, withheld = false,
}: {
  card: Card; rank: number; status: BriefStatus; verdict: Verdict; tests: number;
  written?: { card: WrittenCard; sources: WrittenSource[] };
  withheld?: boolean;
}) {
  const id = cardAnchor(card);
  const lead = card.lead;
  const detail = lead.detail ?? {};
  const r = rarity({
    percentile: lead.percentile,
    n_history: lead.n_history,
    n_as_extreme: lead.n_as_extreme,
    history_since: typeof detail.history_since === "string" ? detail.history_since : null,
    daysNoun: COUNTED_DAYS[lead.check],
  });
  const others = card.members.filter((m) => m !== lead.subject);

  return (
    <article className="card" id={id} aria-labelledby={`${id}-title`} data-card-id={cardId(card)}>
      <div className="card__head">
        <span className="card__rank"><span className="visually-hidden">Rank </span>{rank}</span>
        <span className="chip">{card.label}</span>
        <h3 id={`${id}-title`}>
          {written ? <Segments segs={written.card.title} sources={written.sources} /> : subjectName(card.subject)}
        </h3>
      </div>

      {written ? (
        <>
          <p className="card__what" data-testid="what-happened">
            <Segments segs={written.card.what_happened} sources={written.sources} />
          </p>
          <p className="card__rarity"><span className="card__z"><RobustZ /> {z(lead.z)}.</span></p>
        </>
      ) : (
        <>
          <p>{describe(lead)}</p>
          <p className="card__rarity">
            {r.text}.{" "}
            <span className="card__z"><RobustZ /> {z(lead.z)}.</span>
          </p>
        </>
      )}

      {verdict === "quiet" && (
        <p className="card__chance-note" data-testid="card-chance-note">
          With {num(tests, 0)} tests a day, a few moves this rare turn up by chance alone.
        </p>
      )}

      {written ? (
        <WrittenWhy card={written.card} sources={written.sources} headingId={`${id}-why`} />
      ) : (
        <Explanation value={withheld ? { state: "held_back" } : explanationFor(cardId(card), status)} headingId={`${id}-why`} about={subjectName(card.subject)} />
      )}

      {others.length > 0 && (
        <div className="members">
          <p className="members__label">
            Grouped with {num(others.length, 0)} related {others.length === 1 ? "move" : "moves"}: {card.grouped_because}.
          </p>
          <ul aria-label="Related moves">
            {others.slice(0, SHOWN_MEMBERS).map((m) => <li key={m}>{subjectName(m)}</li>)}
          </ul>
          {others.length > SHOWN_MEMBERS && (
            <details>
              <summary>Show {num(others.length - SHOWN_MEMBERS, 0)} more<span className="visually-hidden"> related moves</span></summary>
              <ul aria-label="More related moves">
                {others.slice(SHOWN_MEMBERS).map((m) => <li key={m}>{subjectName(m)}</li>)}
              </ul>
            </details>
          )}
        </div>
      )}

      {card.split && (
        <SplitBar
          split={card.split}
          headingId={`${id}-split`}
          context={relationOf(card, card.split) === "context"}
          flagMeasures={typeset(card.flag_measures)}
          otherMethodAbove={card.check === "own_way"}
        />
      )}

      {card.similar_trigger && (
        <SimilarTrigger
          trigger={card.similar_trigger}
          subject={subjectName(card.subject)}
          check={card.check}
          headingId={`${id}-trigger`}
          context={relationOf(card, card.similar_trigger) === "context"}
          flagMeasures={typeset(card.flag_measures)}
        />
      )}
    </article>
  );
}

/** The term, linked to its one definition, in the glance table's footnote. */
function RobustZ() {
  return <a href={`#${ROBUST_Z_ID}`} className="term">Robust z</a>;
}
