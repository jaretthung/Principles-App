import { Fragment } from "react";
import { hrefFor } from "@/lib/entities";
import Link from "next/link";
import { LinkPending } from "@/components/LinkPending";
import { EventLink } from "@/components/EventLink";
import type { BriefStatus, Card, EventExplainer, NewsCoverage } from "@/lib/types";
import { COUNTED_DAYS, DRIVER_FIT_DAYS, cardAnchor, cardId, cardName, describe, flagIsOf, relationOf, subjectName, typeset } from "@/lib/describe";
import { num, rarity, z, type Rarity } from "@/lib/format";
import { candidatesOf, causeLine, moveText, plainText, rarityBadge, type CauseLine } from "@/lib/summary";
import { explanationFor } from "@/lib/explanation";

import { Explanation } from "./Explanation";
import { SimilarTrigger } from "./SimilarTrigger";
import { PastCases } from "./PastCases";
import { drawsHistory, marksOn, type CaseStudy } from "@/lib/past-cases";
import { SplitBar } from "./SplitBar";
import { Segments } from "./Segments";
import { LastCard, type AfterCards } from "@/components/LastCard";
import { NameCause, WhatYouWrote } from "./NameCause";
import { OtherDays } from "./OtherDays";
import { PractiseAgain } from "./PractiseAgain";
import { WrittenWhy } from "./WrittenBrief";
import { YourCall, type YourCallProps } from "./YourCall";
import { WhyGate } from "./WhyGate";
import { NewsCitation, ProvisionalMark, citationOf, provisionalText } from "./NewsCoverage";
import { relationLabel, sourcesCited, type WrittenCard, type WrittenSource } from "@/lib/written";
import { RETIMED_LABEL, causeFitText, etDateTime, neverServedText, type Retime } from "@/lib/retime";
import { Term } from "@/components/Term";
import { Candidates } from "@/components/Candidates";
import { WhyLink } from "@/components/WhyLink";
import { caveatOf } from "@/lib/glossary";
import { Beside, LatelyFacts, OtherMarkets } from "@/components/CardFacts";
import { beside, breadthOf, cardSpans, type FactsPack } from "@/lib/card-facts";
import { CLOCK_ONLY, FIVE_MINUTES, cameOut, movedAt, movedSoFar, type NamedLine } from "@/lib/when-moved";
import { spyGapText } from "@/lib/benchmark";
import { cardIs, namedOn, type Named } from "@/lib/names";
import type { OtherDays as OtherDaysRead } from "@/lib/stock-cards";

const SHOWN_MEMBERS = 8;

/** A related move by name: "Nvidia (NVDA)", a pair by both of its names, a topic or an event as it is stored. */
const memberName = (subject: string, named: Named) =>
  /^(topic|event|market):/.test(subject) ? subjectName(subject)
    : subject.includes("|") ? subject.split("|").map(named).join(" and ")
    : named(subjectName(subject));

export interface CardProps {
  card: Card;
  rank: number;
  status: BriefStatus;
  written?: { card: WrittenCard; sources: WrittenSource[]; /** What stands in place of a cause in a brief written by code (lib/written.ts noCause). */ none?: string | null };
  withheld?: boolean;
  /** The pack's news section: a news-spike card cites where its coverage numbers come from. */
  news?: NewsCoverage | null;
}

/** A news-spike card's figures are GDELT's; its terms ask for a citation wherever they are shown. */
const citesNews = (card: Card, news: NewsCoverage | null | undefined) => card.check === "news_spike" && citationOf(news) !== null;

/** How rare the card's move was: its badge, and the sentence that stands under that badge on the open card. */
function rarityOf(card: Card): Rarity {
  const lead = card.lead;
  const detail = lead.detail ?? {};
  return rarity({
    percentile: lead.percentile,
    n_history: lead.n_history,
    n_as_extreme: lead.n_as_extreme,
    history_since: typeof detail.history_since === "string" ? detail.history_since : null,
    daysNoun: COUNTED_DAYS[lead.check],
    badged: true,
  });
}

/**
 * The card's own URL: the day page with this card open in the detail panel.
 * `at` is the path the day is shown at: its date, or the front door for the newest day.
 */
export const cardHref = (date: string, card: Card, at = hrefFor({ kind: "day", date })) => `${at}?card=${encodeURIComponent(cardId(card))}`;

/** Name, the move as one figure, and how rare it was: the tile and the panel share these. */
function Figures({ card, r, rarityOnly = false }: { card: Card; r: Rarity; rarityOnly?: boolean }) {
  // On two lines a name keeps its figure: "SPY −4.42%," then "TLT −4.25%", joined by a no-break space.
  const move = rarityOnly ? null : moveText(card.lead)?.replace(/ (?=[+\u2212]\d)/g, "\u00a0");
  // An own-way card without its leftover shows the whole move: a count of the leftover beside it would be read as the move's.
  const other = !!move && card.check === "own_way" && !Number.isFinite(card.lead.detail?.residual);
  const badge = other ? null : rarityBadge(r, card.lead.n_history);
  if (!move && !badge) return null;
  return (
    <p className="card__figures" data-testid="card-figures">
      {move && <span className="card__move" data-testid="card-move">{move}</span>}
      {badge && <span className="badge" data-kind={r.kind} data-testid="rarity-badge">{badge}</span>}
    </p>
  );
}

/** A size card's sentence ("TXN fell 11.25%.") only repeats its figure, so it goes wherever the figure shows. */
const figureSaysIt = (card: Card) => card.check === "size" && moveText(card.lead) !== null;

/** Where the cause was reported, by publisher, as plain text: the tile's only link is its name. */
function reportedBy(card: WrittenCard, sources: WrittenSource[]): string | null {
  const cited = sourcesCited([card.reported, card.channel, card.reading], sources);
  const names = [...new Set(cited.map((c) => c.source.publisher?.trim()).filter((p): p is string => !!p))];
  if (names.length === 0) return cited.length > 0 ? `${num(cited.length, 0)} ${cited.length === 1 ? "source" : "sources"}` : null;
  const shown = names.slice(0, 2);
  const more = names.length - shown.length;
  return `From ${shown.join(more > 0 ? ", " : " and ")}${more > 0 ? ` and ${num(more, 0)} more` : ""}`;
}

/**
 * One flagged move as a tile: name, the gist, a one-line cause and where it
 * was reported, then the move and how rare it was. The name is a link to the card's own URL, and its hit
 * area covers the tile; nothing else in the tile is interactive, so the
 * tile reads as one control and never nests links.
 */
export function CardTile({ card, rank, written, withheld = false, date, at, news, pack }: CardProps & { date: string; at?: string; pack?: FactsPack }) {
  const is = pack ? cardIs(card, pack) : null;
  const spans = cardSpans(card, pack);
  const id = cardAnchor(card);
  const r = rarityOf(card);
  const name = cardName(card);
  const line = causeLine(card, written?.card, withheld, written?.none, { named: namedOn(pack), date });
  const relation = relationLabel(written?.card.relation_to_day);
  const from = written && (line.kind === "reported" || line.kind === "reading") ? reportedBy(written.card, written.sources) : null;
  return (
    <article className="tile card" id={id} aria-labelledby={`${id}-title`} data-card-id={cardId(card)}>
      <div className="card__head">
        <span className="card__rank"><span className="visually-hidden">Rank </span>{rank}</span>
        <span className="chip">{card.label}</span>
      </div>
      <h3 id={`${id}-title`} className="tile__name">
        <Link className="tile__link" href={cardHref(date, card, at)} scroll={false} prefetch={false} data-panel-link="">{name}<LinkPending /></Link>
      </h3>
      {is?.name && <p className="tile__called" data-testid="tile-called">{is.name}</p>}
      {is?.what && <p className="tile__is" data-testid="tile-is">{is.what}</p>}
      {/* The writer's title may name the cause, so in practice mode, until this card is revealed, the tile
          shows the pack's own sentence instead (CSS: html[data-hide-why] .tile:not([data-revealed])). */}
      {written && <p className="card__takeaway card__takeaway--written" data-testid="card-takeaway">{plainText(written.card.title)}</p>}
      {!figureSaysIt(card) && (
        <p className={`card__takeaway${written ? " card__takeaway--pack" : ""}`} data-testid={written ? "card-takeaway-pack" : "card-takeaway"}>
          {describe(card.lead, name)}
        </p>
      )}
      {spans?.change && <p className="card__spans" data-testid="tile-spans">{spans.change}</p>}
      {/* Where code wrote the brief no card has a cause: the day's story says so, once for all of them. */}
      {line.kind !== "by_code" && <CauseLineView line={line} />}
      {(from || relation) && (
        <p className="card__sources tile__from">
          {from && <span data-testid="tile-sources">{from}</span>}{from && relation && " "}
          {relation && <span className="tile__relation" data-testid="tile-relation">{relation}</span>}
        </p>
      )}
      {/* Plain text here: the tile's name is its one link. The panel links it. */}
      {card.check === "news_spike" && (citationOf(news) || provisionalText(news)) && (
        <p className="card__sources" data-testid="tile-news-citation">
          <NewsCitation news={news} link={false} /> <ProvisionalMark news={news} />
        </p>
      )}
      <Figures card={card} r={r} />
      {spans?.size && rarityBadge(r, card.lead.n_history) && <p className="card__spans" data-testid="tile-spans-size">{spans.size}</p>}
    </article>
  );
}

/**
 * Everything a card has, in the detail panel, in the order of a lesson: the
 * facts of the move, then history (the base rates), then your call, then why it
 * moved, then the evidence. The reader predicts before reading the answer.
 * The head is built from pack facts only; the writer's title, which may name
 * the cause, opens the "Why it moved" section. The headings start at h2, the
 * panel's own.
 *
 * In practice mode (on unless turned off) "Why it moved" and the evidence wait
 * behind the gate under the call until the reader records a call or shows them.
 * Once they show, the tile's cause line stands under the move too, with a link down to "Why it moved".
 */
/**
 * When in the day the move came, and what came out between the two closes (lib/when-moved.ts). A card timed again from
 * bars published after the brief (lib/retime.ts) says that later timing, dated, in place of the pack's own.
 */
function WhenMoved({ card, pack, retime, date, at, events }: {
  card: Card; pack?: FactsPack; retime?: Retime | null; date: string; at: string; events: readonly EventExplainer[];
}) {
  if (retime?.outcome === "never_served") {
    return <p className="card__later" data-testid="card-retime" data-outcome="never_served">{neverServedText(retime)}</p>;
  }
  const later = retime ? movedAt(card, retime.timing, pack) : null;
  const moved = later ?? movedAt(card, card.timing, pack);
  if (!moved) return null;
  const out = moved.timed && pack ? cameOut(pack) : null;
  const soFar = movedSoFar(card, later ? retime!.timing : card.timing, pack);
  // Each release's name opens its panel, where it has one.
  const line = ({ before, named }: NamedLine, testId: string) => (
    <p data-testid={testId}>
      {before}
      {named.map(({ e, name, after }, i) => (
        <Fragment key={i}>{i > 0 && "; "}<EventLink e={e} events={events} date={date} at={at}>{name}</EventLink>{after}</Fragment>
      ))}
      {named.length > 0 && "."}
    </p>
  );
  return (
    <div className="card__timing" data-testid="card-timing">
      {later && retime ? (
        <p className="card__later" data-testid="card-retime" data-outcome="retimed">
          <span className="card__later-label">
            <Term id="retimed">{RETIMED_LABEL}</Term>, on <time dateTime={retime.retimed_at}>{etDateTime(retime.retimed_at)}</time>.
          </span>{" "}
          {later.text}
        </p>
      ) : <p>{moved.text}</p>}
      {soFar && (
        <div className="so-far" data-testid="timing-so-far">
          <p>{soFar.heading}</p>
          <dl className="facts facts--small">
            {soFar.cells.map((c) => <div key={c.at}><dt>{c.at}</dt><dd>{c.text}</dd></div>)}
          </dl>
          {soFar.note && <p className="footnote">{soFar.note}</p>}
        </div>
      )}
      {moved.timed && (
        <>
          {out?.releases && line(out.releases, "timing-releases")}
          {out?.untimed && line(out.untimed, "timing-untimed")}
          {out?.results && (
            <p data-testid="timing-results">
              {out.results.before}
              <Link href={`${at}?ref=events`} scroll={false} prefetch={false} data-panel-link="">Events and reactions<LinkPending /></Link>
              {out.results.after}
            </p>
          )}
          <p className="quiet-line" data-testid="timing-limits">{FIVE_MINUTES} {CLOCK_ONLY}</p>
        </>
      )}
    </div>
  );
}

export function CardDetail({ card, rank, status, written, withheld = false, date, at = hrefFor({ kind: "day", date }), pack, call, caseParam, studies, news, retime, events = [], other, after }: CardProps & {
  date: string;
  /** The path the day is shown at (see cardHref). */
  at?: string;
  /** The day's pack: what the card is about, and the facts beside its move. */
  pack?: FactsPack;
  call?: YourCallProps;
  /** ?case=: the past case chosen on the chart. */
  caseParam?: string | null;
  /** The past cases' research, by case key (lib/case-studies.ts). */
  studies?: ReadonlyMap<string, CaseStudy>;
  /** This card timed again later, for this pack only (lib/retimes-read.ts). */
  retime?: Retime | null;
  /** The day's events, for a candidate's link to its panel. */
  events?: readonly EventExplainer[];
  /** The other days its stock or fund had a card; null or absent on a card about neither. */
  other?: OtherDaysRead | null;
  /** The day's cards, and where the day goes on once all of them are open; absent where there is nothing to go on to. */
  after?: { cards: readonly string[]; to: AfterCards };
}) {
  const id = `detail-${cardId(card)}`;
  const lead = card.lead;
  const r = rarityOf(card);
  const name = cardName(card);
  const others = card.members.filter((m) => m !== lead.subject);
  const named = namedOn(pack);
  const cands = candidatesOf(card);
  // The card is a view of its own, without the day's verdict line: how far one flag can be trusted is said here, in
  // the glossary entry's own words.
  const flagCaveat = <span data-testid="flag-caveat">{caveatOf("flag")}</span>;
  // The written cause checked again against the later timing: only beside a cause the reader can see.
  const fitAgain = written && retime?.outcome === "retimed" ? causeFitText(retime.cause_fit) : null;

  const is = pack ? cardIs(card, pack) : null;
  const spans = cardSpans(card, pack);
  // Under the sentence for the move; what its size was measured against goes under how rare it was.
  const spansChange = spans?.change ? <p className="card__spans" data-testid="card-spans">{spans.change}</p> : null;
  const rows = pack ? beside(card, pack) : [];
  const history = card.chart?.history;
  // One figure, one name: a size card's row may already print the flag's own z, as usual daily swings.
  const inSwings = card.check === "size" && rows.some((r) => r.key === "own" && r.z !== null && r.z === lead.z);
  const robustZ = inSwings ? null : <><span className="card__z"><Term id="robust-z">Robust z</Term> {z(lead.z)}.</span>{" "}</>;
  // The pair's sentence, its one hard word opening the glossary.
  const told = describe(lead, name), hard = card.check === "broken_pair" ? told.indexOf("correlation") : -1;
  const sentence = hard < 0 ? told : <>{told.slice(0, hard)}<Term id="correlation">correlation</Term>{told.slice(hard + "correlation".length)}</>;
  // What an own-way card's usual link is, once: after the cause, for the reason given there, and right above the time that uses the words.
  const linkedTo = card.check === "own_way" && typeof lead.detail?.driver === "string" ? lead.detail.driver : null;
  const usualLink = linkedTo ? (
    <p className="footnote" data-testid="card-link">
      Its <Term id="usual-link">usual link</Term> to {linkedTo} is worked out from how the two moved together over the {num(DRIVER_FIT_DAYS, 0)} trading
      days before.
    </p>
  ) : null;
  // The row gives the fund's return, tagged SPY; where the index itself did something else, it says so.
  const spyGap = pack && rows.some((r) => r.ticker === "SPY") ? spyGapText(pack.benchmark, pack.date) : null;
  // The row of moves already prints these checks' own figure; a volume or streak card's figure is another number.
  const inRow = rows.length > 0 && ["size", "own_way", "broken_pair"].includes(card.check);
  // Under the move's own size, how rare the flag was is said of what the flag is about. An own-way card's is always named: its sentence gives more than one size.
  const of = rows.length > 0 || card.check === "own_way" ? flagIsOf(lead) : null;
  const rarity = of ? `${of}: ${r.text.charAt(0).toLowerCase()}${r.text.slice(1)}` : r.text;
  // An own-way card's badge is about the part its link leaves over, not the move in the row above: it waits for the sentence that says so.
  const badgeAfter = inRow && card.check === "own_way";
  const figures = <Figures card={card} r={r} rarityOnly={inRow} />;
  const said = figureSaysIt(card);
  const whyId = `${id}-why`;
  const callId = `${id}-call`;
  const askId = `${id}-ask`;
  // No explanation on the card to promise: none written yet, one held back, or a brief written by code. A written brief
  // that found no cause is not among them: that is an answer, and practice mode holds it back.
  const nothing = !written || !!written.none;
  const elsewhere = <p className="card__answer-link"><WhyLink to={whyId}>See what else happened that day</WhyLink></p>;
  // The reader is asked for a cause first where the answer has something to set it beside: a cause the model looked for,
  // or, where code wrote the brief, what else is listed for the day. Not where nothing is written yet.
  const besides = (cands?.items.length ?? 0) > 0;
  const asks = !!written && (!written.none || besides);
  const line = causeLine(card, written?.card, withheld, written?.none, { named, date });
  const between = Boolean(pack || card.past_cases || card.similar_trigger || call);
  // How much of the move there is to explain comes before the guess, where the flag is the day's own move. An own-way
  // card's sentence already gives a leftover by another method; on the other checks the split is context: after it.
  const splitFirst = !!card.split && relationOf(card, card.split) === "explains_flag" && card.check !== "own_way";
  const split = card.split && (
    <SplitBar
      split={card.split}
      headingId={`${id}-split`}
      context={relationOf(card, card.split) === "context"}
      flagMeasures={typeset(card.flag_measures)}
      otherMethodAbove={card.check === "own_way"}
    />
  );
  // A call can be saved here only on the live site, by the owner, about a single fund or stock.
  const canRecord = Boolean(call && call.enabled && !call.readerOnly && call.target.instruments.length > 0);

  return (
    <article className="detail-card card" aria-labelledby="panel-title" data-card-id={cardId(card)}>
      <div className="card__head">
        <span className="card__rank"><span className="visually-hidden">Rank </span>{rank}</span>
        <span className="chip">{card.label}</span>
      </div>
      <h2 id="panel-title" tabIndex={-1}>{name}</h2>
      {is?.name && <p className="card__called" data-testid="card-called">{is.name}</p>}
      {is?.what && <p className="card__is" data-testid="card-is">{is.what}</p>}
      {is?.listedAs && <p className="card__is" data-testid="card-listed">Listed as {is.listedAs}</p>}

      <section className="card__numbers" aria-labelledby={`${id}-move`} data-testid="card-numbers">
        <h3 id={`${id}-move`}>The move</h3>
        {rows.length > 0 && <Beside rows={rows} />}
        {spyGap && <p className="card__is" data-testid="spy-gap">{spyGap}</p>}
        {!badgeAfter && figures}
        {written ? (
          <>
            <p className="card__what card__what--written" data-testid="what-happened">
              <Segments segs={written.card.what_happened} sources={written.sources} />
            </p>
            {/* The writer's words can say why ("…after new export rules"), so in practice mode, until this card is
                open, the pack's own sentence and rarity stand in, as on the tile (CSS: article[data-card-id]). */}
            {!said && <p className="card__what card__what--pack" data-testid="what-happened-pack">{sentence}</p>}
            {spansChange}
            {badgeAfter && figures}
            <p className="card__rarity">
              <span className="card__rarity--pack" data-testid="rarity-pack">{rarity}. </span>
              {robustZ}{flagCaveat}
            </p>
          </>
        ) : (
          <>
            {!said && <p className="card__what" data-testid="what-happened">{sentence}</p>}
            {spansChange}
            {badgeAfter && figures}
            <p className="card__rarity">
              {rarity}.{" "}
              {robustZ}{flagCaveat}
            </p>
          </>
        )}
        {spans?.size && <p className="card__spans" data-testid="card-spans-size">{spans.size}</p>}
        {citesNews(card, news) && <p className="card__sources" data-testid="card-news-citation"><NewsCitation news={news} />.</p>}
        {card.check === "news_spike" && provisionalText(news) && (
          <p className="card__sources" data-testid="card-news-provisional">
            <ProvisionalMark news={news} term /> {provisionalText(news)}
          </p>
        )}
        {/* The tile's cause line again, with the way down to the whole of it: what comes between can be screens long.
            It waits with the explanation (CSS: article[data-card-id]). Nothing between, and it would only say twice. */}
        {between && (
          <div className="card__answer" data-testid="card-answer">
            <CauseLineView line={line} />
            {line.kind === "by_code"
              // No why down there: the link names what is, or there is none.
              ? !!cands?.items.length && elsewhere
              // A candidate is no cause either: "Read why it moved" under one would make it one.
              : line.kind === "candidate" ? elsewhere : line.kind !== "none" && <p className="card__answer-link"><WhyLink to={whyId} /></p>}
          </div>
        )}
        {/* After the cause, which stays on a small phone's first screen: when the move came is what to hold the cause against. */}
        {usualLink}
        <WhenMoved card={card} pack={pack} retime={retime} date={date} at={at} events={events} />
      </section>

      {splitFirst && split}

      {/* What is of this one day stands together: the other markets, then the months up to it. */}
      {pack && <OtherMarkets pack={pack} id={id} breadth={breadthOf(card, pack)} told={rows.some((r) => r.z !== null)} />}
      {pack && <LatelyFacts card={card} date={pack.date} name={name} id={id} />}

      {/*
        History: a few past days one by one, then what followed all those
        counted. These are base rates, what a forecaster should use, so
        they come before the call and are never held back.
      */}
      {(card.past_cases || card.similar_trigger) && (
        <div className="card__history" data-testid="card-history">
          {card.past_cases && (
            <PastCases cases={card.past_cases} date={date} headingId={`${id}-past`} caseParam={caseParam} studies={studies}
              history={history} ticker={card.ticker} named={named} />
          )}
          {card.similar_trigger && (
            <SimilarTrigger
              trigger={card.similar_trigger}
              subject={name}
              check={card.check}
              headingId={`${id}-trigger`}
              context={relationOf(card, card.similar_trigger) === "context"}
              flagMeasures={typeset(card.flag_measures)}
              marked={card.past_cases?.items.length && drawsHistory(history, card.ticker) ? marksOn(history).length : undefined}
            />
          )}
        </div>
      )}

      {asks && <NameCause key={`${date} ${askId}`} id={askId} date={date} cardId={cardId(card)} />}
      {call && <div id={callId} className="card__call"><YourCall {...call} asked={asks} noCause={nothing} /></div>}

      {/* The answer. In practice mode its bar sits right under the call. */}
      <WhyGate date={date} revealKey={cardId(card)} bar={asks ? "ask" : canRecord && !call?.over ? "record" : "decide"} askId={askId} over={call?.over} noCause={nothing} focusId={whyId} callId={callId}>
        <section className="card__why" aria-labelledby={whyId} data-testid="card-why">
          <h3 id={whyId} className="card__why-head" tabIndex={-1}>Why it moved</h3>
          {asks && <WhatYouWrote date={date} cardId={cardId(card)} found={written.none ? "none given" : written.card.basis !== "unexplained"} besides={besides} />}
          {written && (
            <p className="card__takeaway" data-testid="card-takeaway"><Segments segs={written.card.title} sources={written.sources} /></p>
          )}
          {written ? (
            <WrittenWhy card={written.card} sources={written.sources} headingId={`${id}-why-written`} heading={false} none={written.none} />
          ) : (
            <Explanation value={withheld ? { state: "held_back" } : explanationFor(cardId(card), status)} headingId={`${id}-why-slot`} about={name} heading={false} />
          )}
          {fitAgain && <p className="card__later" data-testid="card-retime-fit">{fitAgain}</p>}

          <Candidates card={card} date={date} at={at} pack={pack} events={events} headingId={`${id}-cands`} />
          {other && card.ticker && <OtherDays days={other} ticker={card.ticker} name={is?.name ?? card.ticker} headingId={`${id}-other`} />}
        </section>
      </WhyGate>

      <WhyGate date={date} revealKey={cardId(card)}>
        {others.length > 0 && (
          <div className="members">
            <p className="members__label">
              Grouped with {num(others.length, 0)} related {others.length === 1 ? "move" : "moves"}: {card.grouped_because}.
            </p>
            <ul aria-label="Related moves">
              {others.slice(0, SHOWN_MEMBERS).map((m) => <li key={m}>{memberName(m, named)}</li>)}
            </ul>
            {others.length > SHOWN_MEMBERS && (
              <details>
                <summary>Show {num(others.length - SHOWN_MEMBERS, 0)} more<span className="visually-hidden"> related moves</span></summary>
                <ul aria-label="More related moves">
                  {others.slice(SHOWN_MEMBERS).map((m) => <li key={m}>{memberName(m, named)}</li>)}
                </ul>
              </details>
            )}
          </div>
        )}

        {!splitFirst && split}
        {/* The end of the card: past everything that opened with the explanation. */}
        <PractiseAgain date={date} cardId={cardId(card)} noCause={nothing} records={canRecord} />
      </WhyGate>
      {after && <LastCard date={date} cards={after.cards} at={at} to={after.to} />}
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
    <p className={`card__cause card__cause--${line.kind}`} data-testid="cause-line" data-kind={line.kind}
      data-event={line.kind === "candidate" && line.event ? "" : undefined}>
      {line.kind === "none" ? (
        <span className="card__cause-label">{line.label}</span>
      ) : line.kind === "by_code" ? line.text : (
        <>
          <span className="card__cause-label">{line.label}:</span>{" "}
          {line.kind === "candidate" ? line.text : plainText(line.segs)}
        </>
      )}
    </p>
  );
}
