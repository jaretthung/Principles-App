import type { BriefStatus, Card } from "@/lib/types";
import { COUNTED_DAYS, cardAnchor, cardId, cardName, describe, relationOf, subjectName, typeset } from "@/lib/describe";
import { num, rarity, z } from "@/lib/format";
import { CANDIDATE_LABEL, candidateText, causeLine, moveText, rarityBadge, type CauseLine } from "@/lib/summary";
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
 * One event, closed by default to a scannable block: name, the move, how
 * rare it was, the gist, and a one-line cause. "Show the evidence" opens
 * everything the card has: what happened, rarity, why, related moves, the
 * split and the similar-trigger ranges. A plain <details>, so it works
 * without JavaScript; OpenOnJump opens it when a link points inside.
 *
 * With a written brief, its title, what-happened and explanation take those
 * places, joined by card id; the evidence is the same either way.
 * When the brief was withheld, the "why" says so.
 */
export function CardView({
  card, rank, status, written, withheld = false,
}: {
  card: Card; rank: number; status: BriefStatus;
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

  const move = moveText(lead);
  const badge = rarityBadge(r, lead.n_history);
  const line = causeLine(card, written?.card, withheld);
  const candidate = candidateText(card);
  const name = cardName(card);

  return (
    <article className="card" id={id} aria-labelledby={`${id}-title`} data-card-id={cardId(card)}>
      {/* Closed, the card is one scannable block: who, how much, how rare, the gist, and why. */}
      <div className="card__top">
        <div className="card__head">
          <span className="card__rank"><span className="visually-hidden">Rank </span>{rank}</span>
          <span className="chip">{card.label}</span>
          <h3 id={`${id}-title`}>{name}</h3>
        </div>
        {(move || badge) && (
          <p className="card__figures" data-testid="card-figures">
            {move && <span className="card__move" data-testid="card-move">{move}</span>}
            {badge && <span className="badge" data-kind={r.kind} data-testid="rarity-badge">{badge}</span>}
          </p>
        )}
      </div>

      <p className="card__takeaway" data-testid="card-takeaway">
        {written ? <Segments segs={written.card.title} sources={written.sources} /> : describe(lead, name)}
      </p>

      <CauseLineView line={line} sources={written?.sources ?? []} />

      <details className="card__more" data-testid="card-more">
        <summary>
          Show the evidence<span className="visually-hidden"> for {name}</span>
        </summary>
        <div className="card__body">
          {written ? (
            <>
              <p className="card__what" data-testid="what-happened">
                <Segments segs={written.card.what_happened} sources={written.sources} />
              </p>
              <p className="card__rarity"><span className="card__z"><RobustZ /> {z(lead.z)}.</span></p>
            </>
          ) : (
            <p className="card__rarity">
              {r.text}.{" "}
              <span className="card__z"><RobustZ /> {z(lead.z)}.</span>
            </p>
          )}

          {candidate && (
            <p className="cause-candidate" data-testid="cause-candidate">
              <span className="cause-candidate__label">{CANDIDATE_LABEL}:</span> {candidate}
            </p>
          )}

          {written ? (
            <WrittenWhy card={written.card} sources={written.sources} headingId={`${id}-why`} />
          ) : (
            <Explanation value={withheld ? { state: "held_back" } : explanationFor(cardId(card), status)} headingId={`${id}-why`} about={name} />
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
              subject={name}
              check={card.check}
              headingId={`${id}-trigger`}
              context={relationOf(card, card.similar_trigger) === "context"}
              flagMeasures={typeset(card.flag_measures)}
            />
          )}
        </div>
      </details>
    </article>
  );
}

/**
 * Why, in one line: a reported cause (solid rule), or a reading or a
 * candidate under its label (dashed rule), or plainly none yet.
 */
function CauseLineView({ line, sources }: { line: CauseLine; sources: WrittenSource[] }) {
  return (
    <p className={`card__cause card__cause--${line.kind}`} data-testid="cause-line" data-kind={line.kind}>
      {line.kind === "none" ? (
        <span className="card__cause-label">{line.label}</span>
      ) : (
        <>
          <span className="card__cause-label">{line.label}:</span>{" "}
          {line.kind === "candidate" ? line.text : <Segments segs={line.segs} sources={sources} />}
        </>
      )}
    </p>
  );
}

/** The term, linked to its one definition, in the glance table's footnote. */
function RobustZ() {
  return <a href={`#${ROBUST_Z_ID}`} className="term">Robust z</a>;
}
