import type { ReactNode } from "react";
import Link from "next/link";
import { WhyGate } from "./WhyGate";
import { DAY_KEY } from "@/lib/hide-why";
import {
  CAUSE_TYPE_TEXT, FIT_WARNINGS, noCause, relationLabel, sourceDate, sourcesCited, writtenByCode,
  type Basis, type Cause, type Relation, type Rendered, type WrittenCard,
} from "@/lib/written";
import { mediumDate } from "@/lib/format";
import { Segments } from "./Segments";
import { JumpLink } from "./JumpLink";
import { LinkPending } from "./LinkPending";
import { Term } from "@/components/Term";

/** Where the story leads: to the day's cards, and, once all of them are open, to the day before too. */
export interface DayJump {
  to: string; text: string;
  /** The link to the cards goes once they are all open: it would lead back to what the reader has just read. */
  givesWay?: boolean;
  /** None on the oldest day; then nothing gives way either. */
  earlier?: { href: string; text: string };
}

/**
 * The top of the day: who wrote the brief (when code wrote it in the model's place), the headline and summary, what
 * drove the day, then a way straight to the cards.
 *
 * Practice mode holds the day's story back with the cards' causes: a headline can name the cause ("Chip stocks fell
 * after new export rules"). It opens on its own Show, or once every card of the day (`dayCards`) is open. Two
 * exceptions, both keyed on stored facts, never on how the text reads:
 *  - written_by "code": code writes the headline and summary from pack facts only (pinned by the analyst's
 *    tests/test_code_written_text.py) and stores no cause, so nothing waits;
 *  - a day with no cards has nothing to practise on, so nothing waits.
 * The region is named "The day's story", never by its headline, so a hidden headline is not read out as its name.
 */
export function BriefTop({ brief, jump, date, canCall = true, dayCards = [] }: {
  brief: Rendered; jump?: DayJump; date: string;
  /** Whether this reader can record a call: the practice-mode bar promises one only then. */
  canCall?: boolean;
  /** The day's card ids: the story opens once all of them are open; none, and it is never held back. */
  dayCards?: readonly string[];
}) {
  const byCode = writtenByCode(brief);
  const none = noCause(brief);
  const headline = (
    <h2 id="brief-headline" className="brief__headline" tabIndex={-1}><Segments segs={brief.headline} sources={brief.sources} /></h2>
  );
  const summary = brief.summary.length > 0 && (
    <p className="brief__summary"><Segments segs={brief.summary} sources={brief.sources} /></p>
  );
  const cause = (
    <section className="day-cause" aria-labelledby="day-cause-title" data-testid="day-cause" data-basis={brief.day_cause.basis}>
      <h3 id="day-cause-title" className="day-cause__head">{brief.day_cause.label}</h3>
      {/* No timing line: the day's cause is never timed against one instrument, so it would show every day. */}
      <CauseBody cause={brief.day_cause} sources={brief.sources} timed={false} none={none} />
    </section>
  );
  return (
    <section className="brief" id="brief" aria-label="The day’s story" data-testid="brief">
      {byCode && <p className="brief__by-code" data-testid="written-by-code">{byCode}</p>}
      {dayCards.length === 0 || none ? (
        <>{headline}{summary}{cause}</>
      ) : (
        // The gate takes no box of its own (CSS), so with practice mode off the story lays out exactly as before.
        <WhyGate date={date} revealKey={DAY_KEY} bar="day" canCall={canCall} dayCards={dayCards}
          focusId="brief-headline" className="why-gate--story">
          {headline}
          {summary}
          {cause}
        </WhyGate>
      )}
      {jump && (
        <p className="brief__jump" data-testid="brief-jump">
          <span className={jump.earlier && jump.givesWay ? "brief__jump-first" : undefined}><JumpLink to={jump.to}>{jump.text}</JumpLink></span>
          {/* Shown by CSS, in practice mode, once every card of the day is open: the tiles say so before the first paint. */}
          {jump.earlier && (
            <span className="brief__earlier" data-testid="brief-earlier">
              <Link href={jump.earlier.href} prefetch={false}>{jump.earlier.text}<LinkPending /></Link>
            </span>
          )}
        </p>
      )}
    </section>
  );
}

/** Shown in place of the prose when the written brief failed a check. */
export function BriefWithheld() {
  return (
    <div className="notice brief-withheld" data-testid="brief-withheld">
      <p>
        <strong>The written brief for this day was <Term id="withheld">withheld</Term>.</strong> It did not pass the checks against the numbers,
        so only the statistics are shown. They are unaffected.
      </p>
    </div>
  );
}

/**
 * What to watch next, then the sources: the end of the written brief. In practice mode both wait with the day's
 * story (BriefTop), quietly: its bar is at the top. What to watch next stays in view when code wrote it from pack
 * facts (written_by "code"); a source's title can name a cause, so the sources always wait. A day with no cards
 * holds nothing back.
 */
export function BriefEnd({ brief, date = "", dayCards = [] }: { brief: Rendered; date?: string; dayCards?: readonly string[] }) {
  const watch = brief.watch_next.length > 0 && (
    <section className="brief-end" aria-labelledby="watch-title" data-testid="watch-next">
      <h2 id="watch-title">What to watch next</h2>
      <p><Segments segs={brief.watch_next} sources={brief.sources} /></p>
    </section>
  );
  const sources = brief.sources.length > 0 && (
    <section className="brief-end" aria-labelledby="sources-title" data-testid="brief-sources">
      <h2 id="sources-title">Sources</h2>
      {/* In the order a reader first meets them, so a citation's number is its place here. */}
      <ol className="brief-sources">
        {brief.sources.map((s, i) => {
          const d = sourceDate(s);
          return (
            <li key={i} id={`source-${i + 1}`}>
              {s.publisher ? <>{s.publisher}, </> : null}
              {/* A title is a quotation: shown as given, in quotation marks. */}
              <a href={s.url} rel="noopener noreferrer">“{s.title}”</a>
              {d ? <>, {mediumDate(d.date)}{d.fromLink ? " (date from the link)" : ""}</> : null}
              {s.synthetic === true && <> <span className="tag" data-testid="synthetic-source">Synthetic example</span></>}
              {/* brief-draft/4: what it reports, in our words; not a quote, so no quotation marks. */}
              {s.gist?.trim() && <p className="source-gist" data-testid="source-gist">{s.gist}</p>}
            </li>
          );
        })}
      </ol>
    </section>
  );
  if (!watch && !sources) return null;
  if (dayCards.length === 0) return <>{watch}{sources}</>;
  const held = (node: ReactNode) => <WhyGate date={date} revealKey={DAY_KEY} dayCards={dayCards}>{node}</WhyGate>;
  return brief.written_by === "code"
    ? <>{watch}{sources && held(sources)}</>
    : held(<>{watch}{sources}</>);
}

/** A shape per basis, beside its words; the words carry the meaning. */
export function BasisMark({ basis }: { basis: Basis }) {
  return (
    <svg className={`basis-mark basis-mark--${basis}`} viewBox="0 0 12 12" width="12" height="12" aria-hidden="true" focusable="false">
      {basis === "reported" && <circle cx="6" cy="6" r="5" />}
      {basis === "inferred" && (
        <>
          <circle cx="6" cy="6" r="4.5" fill="none" strokeWidth="1.5" />
          <path d="M6 1.5 A4.5 4.5 0 0 1 6 10.5 Z" />
        </>
      )}
      {basis === "unexplained" && <circle cx="6" cy="6" r="4.5" fill="none" strokeWidth="1.5" />}
    </svg>
  );
}

const has = (segs: unknown[]) => segs.length > 0;

/**
 * A cause, the day's or a card's. What a source reported and the writer's own
 * reading never share a block: the reported block has a solid rule, the
 * reading a dashed one under its label, so inference is never taken for a
 * sourced cause. The channel (how the cause reached the price) goes with the
 * reported block only when a source states it. A card says when its cause's
 * timing was not confirmed; the day's cause (`timed` false) never does.
 * In a brief written by code there is none to tell: one sentence says so (`none`), under neither "found" nor "our reading".
 */
function CauseBody({
  cause, sources, relation, timed = true, none = null,
}: { cause: Cause; sources: Rendered["sources"]; relation?: Relation; timed?: boolean; none?: string | null }) {
  if (none) return <p data-testid="no-cause">{none}</p>;
  const type = CAUSE_TYPE_TEXT[cause.cause_type];
  const rel = relationLabel(relation);
  const channelReported = cause.channel_sourced && has(cause.channel);
  const channelRead = !cause.channel_sourced && has(cause.channel);
  const reported = has(cause.reported) || channelReported;
  const reading = has(cause.reading) || channelRead;
  const fit = cause.cause_fit;
  const cited = sourcesCited([cause.reported, cause.channel, cause.reading], sources);
  const timing = timed && fit && FIT_WARNINGS.includes(fit.verdict) ? (
    <p className="cause-timing" data-testid="cause-timing">
      Timing of this cause not confirmed{fit.reason ? `: ${fit.reason}` : ""}.
    </p>
  ) : null;

  return (
    <>
      <div className="cause-meta">
        <p className="basis" data-testid="basis"><BasisMark basis={cause.basis} />{cause.basis_text}</p>
        {(type || rel) && (
          <ul className="cause-tags" aria-label="About this cause">
            {type && <li data-testid="cause-type"><span className="visually-hidden">Kind of cause: </span>{type}</li>}
            {rel && <li data-testid="relation-to-day">{rel}</li>}
          </ul>
        )}
      </div>
      {reported && (
        <div className="cause-reported" data-testid="reported">
          {has(cause.reported) && <p><Segments segs={cause.reported} sources={sources} /></p>}
          {channelReported && <p data-testid="channel"><Segments segs={cause.channel} sources={sources} /></p>}
        </div>
      )}
      {reported && timing}
      {reading && (
        <div className="cause-reading" data-testid="reading">
          <p className="cause-reading__label">{cause.reading_label}</p>
          {channelRead && <p data-testid="channel"><Segments segs={cause.channel} sources={sources} /></p>}
          {has(cause.reading) && <p><Segments segs={cause.reading} sources={sources} /></p>}
        </div>
      )}
      {!reported && timing}
      {cited.length > 0 && <CitedSources cited={cited} label={reported ? "What was reported" : "Sources"} />}
    </>
  );
}

/**
 * Cited sources: each linked, with its date when known and its gist in our
 * words when it has one (brief-draft/4). Under a cause and in an event's panel.
 */
export function CitedSources({ cited, label, held }: {
  cited: ReturnType<typeof sourcesCited>; label: string;
  /** Sources cited only by text that waits with the day's story: hidden with it in practice mode ([data-why-day]). */
  held?: ReadonlySet<number>;
}) {
  const isHeld = (n: number) => held?.has(n) === true;
  const allHeld = cited.length > 0 && cited.every(({ n }) => isHeld(n));
  return (
    <div className="cause-sources" data-testid="cause-sources" data-why-day={allHeld ? "" : undefined}>
      <p className="cause-sources__label">{label}</p>
      <ul>
        {cited.map(({ n, source }) => {
          const d = sourceDate(source);
          return (
            <li key={n} data-testid="cause-source" data-why-day={isHeld(n) && !allHeld ? "" : undefined}>
              <span className="cause-sources__n">[{n}]</span>{" "}
              {source.publisher ? `${source.publisher}: ` : ""}
              <a href={source.url} rel="noopener noreferrer">“{source.title}”</a>
              {d ? <>, {mediumDate(d.date)}{d.fromLink ? " (date from the link)" : ""}</> : null}
              {source.gist?.trim() && <span className="cause-sources__gist" data-testid="cause-source-gist">{source.gist}</span>}
            </li>
          );
        })}
      </ul>
    </div>
  );
}

/** The "why" on a card with a written brief: its basis in words, then the cause. */
export function WrittenWhy({ card, sources, headingId, heading = true, none = null }: {
  card: WrittenCard; sources: Rendered["sources"]; headingId: string;
  /** false: the card's panel gives the section its own visible "Why it moved" heading. */
  heading?: boolean;
  /** What stands in place of a cause in a brief written by code (lib/written.ts noCause). */
  none?: string | null;
}) {
  return (
    <div className="why" data-basis={card.basis} data-testid="written-why">
      {/* Out of context (a screen reader's list of headings) every card's "Why" would read the same. */}
      {/* The visible word is hidden from screen readers, which hear the whole name instead:
          a hidden suffix beside it would be read as "Why : …", with a stray space. */}
      {heading && (
        <h3 id={headingId} className="why__head">
          <span aria-hidden="true">Why</span>
          <span className="visually-hidden">{`Why: ${card.title.map((s) => s.text).join("")}`}</span>
        </h3>
      )}
      <CauseBody cause={card} sources={sources} relation={card.relation_to_day} none={none} />
    </div>
  );
}
