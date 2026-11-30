import Link from "next/link";
import type { BriefStatus, Card } from "@/lib/types";
import { COUNTED_DAYS, cardAnchor, cardId, cardName, describe, relationOf, subjectName, typeset } from "@/lib/describe";
import { num, rarity, z, type Rarity } from "@/lib/format";
import { CANDIDATE_LABEL, candidateSentence, candidatesOf, causeLine, moveText, plainText, rarityBadge, type CauseLine } from "@/lib/summary";
import { explanationFor } from "@/lib/explanation";

import { Explanation } from "./Explanation";
import { SimilarTrigger } from "./SimilarTrigger";
import { SplitBar } from "./SplitBar";
import { Segments } from "./Segments";
import { WrittenWhy } from "./WrittenBrief";
import { ROBUST_Z_ID } from "./Glance";
import { YourCall, type YourCallProps } from "./YourCall";
import { WhyGate } from "./WhyGate";
import type { WrittenCard, WrittenSource } from "@/lib/written";

const SHOWN_MEMBERS = 8;

export interface CardProps {
  card: Card;
  rank: number;
  status: BriefStatus;
  written?: { card: WrittenCard; sources: WrittenSource[] };
  withheld?: boolean;
}

function rarityOf(card: Card): Rarity {
  const lead = card.lead;
  const detail = lead.detail ?? {};
  return rarity({
    percentile: lead.percentile,
    n_history: lead.n_history,
    n_as_extreme: lead.n_as_extreme,
    history_since: typeof detail.history_since === "string" ? detail.history_since : null,
    daysNoun: COUNTED_DAYS[lead.check],
  });
}

/** The card's own URL: the day page with this card open in the detail panel. */
export const cardHref = (date: string, card: Card) => `/days/${date}?card=${encodeURIComponent(cardId(card))}`;

/** Name, the move as one figure, and how rare it was: the tile and the panel share these. */
function Figures({ card, r }: { card: Card; r: Rarity }) {
  const move = moveText(card.lead);
  const badge = rarityBadge(r, card.lead.n_history);
  if (!move && !badge) return null;
  return (
    <p className="card__figures" data-testid="card-figures">
      {move && <span className="card__move" data-testid="card-move">{move}</span>}
      {badge && <span className="badge" data-kind={r.kind} data-testid="rarity-badge">{badge}</span>}
    </p>
  );
}

/**
 * One flagged move as a tile: name, the move, how rare, the gist and a
 * one-line cause. The name is a link to the card's own URL, and its hit
 * area covers the tile; nothing else in the tile is interactive, so the
 * tile reads as one control and never nests links.
 */
export function CardTile({ card, rank, written, withheld = false, date }: CardProps & { date: string }) {
  const id = cardAnchor(card);
  const r = rarityOf(card);
  const name = cardName(card);
  const line = causeLine(card, written?.card, withheld);
  return (
    <article className="tile card" id={id} aria-labelledby={`${id}-title`} data-card-id={cardId(card)}>
      <div className="card__head">
        <span className="card__rank"><span className="visually-hidden">Rank </span>{rank}</span>
        <span className="chip">{card.label}</span>
      </div>
      <h3 id={`${id}-title`} className="tile__name">
        <Link className="tile__link" href={cardHref(date, card)} scroll={false} data-panel-link="">{name}</Link>
      </h3>
      <Figures card={card} r={r} />
      <p className="card__takeaway" data-testid="card-takeaway">
        {written ? plainText(written.card.title) : describe(card.lead, name)}
      </p>
      <CauseLineView line={line} />
    </article>
  );
}

/**
 * Everything a card has, in the detail panel: what happened and how rare,
 * why (the brief's cause, then same-day candidates under their label),
 * what moved with it, where the move came from, and what followed similar
 * days. The headings start at h2, the panel's own.
 */
export function CardDetail({ card, rank, status, written, withheld = false, date, call }: CardProps & { date: string; call?: YourCallProps }) {
  const id = `detail-${cardId(card)}`;
  const lead = card.lead;
  const r = rarityOf(card);
  const name = cardName(card);
  const others = card.members.filter((m) => m !== lead.subject);
  const cands = candidatesOf(card);
  const robustZ = <a href={`/days/${date}?ref=glance#${ROBUST_Z_ID}`} className="term" data-panel-link="">Robust z</a>;

  return (
    <article className="detail-card card" aria-labelledby="panel-title" data-card-id={cardId(card)}>
      <div className="card__head">
        <span className="card__rank"><span className="visually-hidden">Rank </span>{rank}</span>
        <span className="chip">{card.label}</span>
      </div>
      <h2 id="panel-title" tabIndex={-1}>{name}</h2>
      <Figures card={card} r={r} />

      {written ? (
        <>
          <p className="card__takeaway" data-testid="card-takeaway"><Segments segs={written.card.title} sources={written.sources} /></p>
          <p className="card__what" data-testid="what-happened">
            <Segments segs={written.card.what_happened} sources={written.sources} />
          </p>
          <p className="card__rarity"><span className="card__z">{robustZ} {z(lead.z)}.</span></p>
        </>
      ) : (
        <>
          <p className="card__what" data-testid="what-happened">{describe(lead, name)}</p>
          <p className="card__rarity">
            {r.text}.{" "}
            <span className="card__z">{robustZ} {z(lead.z)}.</span>
          </p>
        </>
      )}

      {/* Your call: a guess before the explanation, which can wait behind it. */}
      {call && <YourCall {...call} />}

      <WhyGate date={date} revealKey={cardId(card)}>
        {written ? (
          <WrittenWhy card={written.card} sources={written.sources} headingId={`${id}-why`} />
        ) : (
          <Explanation value={withheld ? { state: "held_back" } : explanationFor(cardId(card), status)} headingId={`${id}-why`} about={name} />
        )}

        {cands && (
          <section className="candidates" aria-labelledby={`${id}-cands`} data-testid="cause-candidates">
            <h3 id={`${id}-cands`}>Also on this day</h3>
            {cands.items.length === 0 && <p className="quiet-line">No same-day candidates were found.</p>}
            {cands.items.length > 0 && <ul>
              {cands.items.map((it, k) => (
                <li key={k} data-kind={it.kind}>
                  <span className="candidates__label">{typeof it.label === "string" && it.label ? it.label : CANDIDATE_LABEL}:</span>{" "}
                  {candidateSentence(it)}.
                </li>
              ))}
            </ul>}
            {cands.more > 0 && <p className="quiet-line">{num(cands.more, 0)} more found, not listed.</p>}
            {cands.peerNote && <p className="quiet-line" data-testid="peer-note">{cands.peerNote}</p>}
          </section>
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

        {/* Room after this for the price chart with past cases marked, when the pack carries it. */}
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
      </WhyGate>
    </article>
  );
}

/**
 * Why, in one line: a reported cause (solid rule), or a reading or a
 * candidate under its label (dashed rule), or plainly none yet. Plain text:
 * the tile's only link is its name.
 */
function CauseLineView({ line }: { line: CauseLine }) {
  return (
    <p className={`card__cause card__cause--${line.kind}`} data-testid="cause-line" data-kind={line.kind}>
      {line.kind === "none" ? (
        <span className="card__cause-label">{line.label}</span>
      ) : (
        <>
          <span className="card__cause-label">{line.label}:</span>{" "}
          {line.kind === "candidate" ? line.text : plainText(line.segs)}
        </>
      )}
    </p>
  );
}
