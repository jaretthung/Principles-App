import { SwingNote } from "./SwingNote";
import type React from "react";
import Link from "next/link";
import { LinkPending } from "@/components/LinkPending";
import type { Card, EventExplainer, EventExplainers } from "@/lib/types";
import { cardOfInstrument } from "@/lib/day-links";
import { cardHref } from "./CardView";
import { mediumDate } from "@/lib/format";
import { nameWithTicker, type Called } from "@/lib/names";
import {
  CONSENSUS_TODAY_TEXT, DIRECTION_WORDS, GUIDANCE_NOTE, PENDING_TEXT, PROXY_TODAY_TEXT, REFUSED_TEXT, TONE_TODAY_TEXT, USUALLY_SMALL_TEXT, basisTag, capFirst, dollars,
  moveText, previousText, readEvent, readingAfter, rowState, sharedText, stepVerdictText, storedName, WORDS_HELD_TEXT, swingsText, usuallyText, verdictText, withUnits,
  type EventReading,
} from "@/lib/events";
import { PANEL_CASE, caseFor, saidStep } from "@/lib/step-practice";
import { STAND_IN_NOTE } from "@/lib/surprises";
import { sourcesCited, type Quoted, type Segment, type WrittenSource } from "@/lib/written";
import { Segments } from "./Segments";
import { CitedSources } from "./WrittenBrief";
import { WhyGate } from "./WhyGate";
import { SameRelease } from "./SameRelease";
import type { SameRelease as OtherReleaseDays } from "@/lib/same-release-shape";
import { DAY_KEY } from "@/lib/hide-why";
import { RowsTable } from "./RowsTable";

/** A citation to source `n`, as the renderer writes one, so Segments links it the same way. */
const cite = (n: number): Segment => ({ text: `[${n}]`, format: "source", value: n, path: "source" });
const JUDGED = ["fits", "against", "flat"];
const NO_WAY_VERDICT = verdictText("not_judged", "no fixed direction");

/**
 * One event in the panel: what the news said (brief-draft/5, when the written
 * brief passed), what it is, how it came out against its basis (the pack's
 * words, or a consensus code accepted), what usually follows step by step with
 * today's move beside each step, and the caveat with the verdicts. Code reads
 * no expectation into a proxy, and never decides beat or miss.
 *
 * In practice mode why it mattered and the chain (today's moves read against it) wait with the day's story
 * (DAY_KEY): they say what today's moves are taken to mean. What the release is, how it came out and what the news
 * said happened stay in view: those are the facts a reader has before a call. A day with no cards holds nothing back.
 */
export function EventDetail({ e, section, reading, sources = [], date, dayCards = [], canCall = true, cards = [], at, called = storedName, practise, noCause = false, other = null }: {
  e: EventExplainer; section: EventExplainers;
  /** The event as read with the written brief; the pack's own reading without one. */
  reading?: EventReading;
  /** The written brief's sources, for its citations. */
  sources?: WrittenSource[];
  /** The day and its card ids, for practice mode's day gate. */
  date?: string;
  dayCards?: readonly string[];
  canCall?: boolean;
  /** The day's cards, for a step's link to its instrument's own card, and the path the day is shown at. */
  cards?: readonly Card[];
  at?: string;
  /** What each step's instrument is called (lib/names.ts); without it, only what the step stores. */
  called?: Called;
  /** The event's practice page: beside "Show the explanation" while the chain is held back, then above it; none, no link. */
  practise?: string;
  /** No story of the day waits (nothing written, held back, or written by code), so the bar names none (components/WhyGate.tsx). */
  noCause?: boolean;
  /** The other days its release stood on: last, after this day has been worked through, so nothing above it moves. */
  other?: OtherReleaseDays | null;
}) {
  const state = rowState(e);
  const g = e.glossary;
  const shared = sharedText(e, section.items);
  const r = reading ?? readEvent(e, section);
  const tag = basisTag(r, e);
  // Which result the steps are written for, beside this one: null where the page cannot know, and nothing changes there.
  const which = caseFor(r);
  const gated = !!date && dayCards.length > 0;
  const why = !!r.words && r.words.why_it_mattered.map((x) => x.text).join("").trim() !== "";
  // The first part held back carries the bar; the rest wait quietly with it.
  const hold = (node: React.ReactNode, bar: boolean) => gated ? (
    <WhyGate date={date!} revealKey={DAY_KEY} dayCards={dayCards} canCall={canCall} noCause={noCause}
      bar={bar ? "event" : undefined} practise={bar ? practise : undefined} holds={why ? "why" : "chain"} focusId={bar ? (why ? "event-news" : "event-chain") : undefined}>
      {node}
    </WhyGate>
  ) : node;
  return (
    <article className="event-detail" aria-labelledby="panel-title" data-testid="event-detail" data-event={e.id} data-state={state}>
      <h2 id="panel-title" tabIndex={-1}>{e.name}</h2>
      <p className="event-detail__when">
        {e.date ? mediumDate(e.date) : null}{e.date && e.when ? ", " : null}{e.when}
      </p>

      {state === "withheld" ? (
        <p className="notice" data-testid="event-withheld">Not shown: {e.withheld_reason ?? "it did not pass the checks"}.</p>
      ) : (
        <>
          {r.words && <NewsSaid r={r} sources={sources} hold={(node) => hold(node, true)} gated={gated} />}
          {r.wordsHeld && <p className="quiet-line" data-testid="event-words-held">{WORDS_HELD_TEXT}</p>}

          {g && (
            <section aria-labelledby="event-what" data-testid="event-what">
              <h3 id="event-what">What it is</h3>
              <p>{g.what}</p>
              <dl className="event-facts">
                <div><dt>Who publishes it</dt><dd>{g.who}</dd></div>
                <div><dt>When</dt><dd>{g.when}</dd></div>
                <div><dt>Why it matters</dt><dd>{g.why}</dd></div>
                {g.watch.length > 0 && (
                  <div>
                    <dt>What markets look at first</dt>
                    <dd><ul className="event-watch">{g.watch.map((w) => <li key={w}>{w}</li>)}</ul></dd>
                  </div>
                )}
              </dl>
              {g.usually_small && <p className="quiet-line" data-testid="usually-small">{USUALLY_SMALL_TEXT}</p>}
            </section>
          )}

          <section aria-labelledby="event-outcome" data-testid="event-outcome-detail">
            <h3 id="event-outcome">How it came out</h3>
            <Outcome e={e} r={r} sources={sources} />
          </section>

          {e.chain && hold(<>
            {/* Waits with the chain, whose bar has its own link meanwhile: one in view at a time, and the day's cards opened first take neither away. */}
            {practise && <p className="event-practise"><Link href={practise} prefetch={false} data-testid="practise-line">Name the usual moves</Link></p>}
            <section aria-labelledby="event-chain" data-testid="event-chain">
              <h3 id="event-chain" tabIndex={-1}>The usual chain, in general</h3>
              {/* The size guard: once, at the top of the chain, as the pack gives it. */}
              {r.guard?.text?.trim() && <p className="event-guard" data-testid="event-guard">{r.guard.text.trim()}</p>}
              <p data-testid="event-rule">If {e.chain.if} ({e.chain.note ?? "usually, not always"}):</p>
              {which && <p data-testid="event-case">{PANEL_CASE[which]}</p>}
              {r.basis === "proxy" && (
                <p className="event-caveat" data-testid="event-proxy-note">
                  {PROXY_TODAY_TEXT}
                </p>
              )}
              {r.basis === "consensus" && (
                <p className="event-caveat" data-testid="event-consensus-note">{CONSENSUS_TODAY_TEXT}</p>
              )}
              {r.basis === "tone" && (
                <p className="event-caveat" data-testid="event-tone-note">{TONE_TODAY_TEXT}</p>
              )}
              <ol className="event-steps">
                {r.steps.map((s, i) => {
                  const card = date ? cardOfInstrument(s.instrument, cards) : null;
                  const name = s.instrument ? called(s.instrument, s.instrument_name) : null;
                  const named = s.instrument ? nameWithTicker(s.instrument, name) : null;
                  // The link says the ticker where its sentence has said the name, and the name where it has not.
                  const said = !!s.observed || s.held_back === true || state !== "pending";
                  const verdict = stepVerdictText(s, r.guard, r.flatSwings);
                  // "Not judged: no fixed direction" says it already.
                  const usual = s.held_back !== true && verdict === NO_WAY_VERDICT ? null : usuallyText(s.expected);
                  const turned = which === "opposite" || which === "neither";
                  const move = s.instrument && (
                    <>
                      {/* A price held back is not "no move": it moved, and is not shown until confirmed. Keyed on the
                          flag only, never on the step's reason. */}
                      {s.held_back === true ? (
                        <>
                          The price of {name ? `${name} (${s.instrument})` : s.instrument} is held back until confirmed, so this step is{" "}
                          <strong className="event-step__verdict">not judged</strong>.
                        </>
                      ) : (
                        <>
                          {s.observed ? (
                            <>
                              {named} moved <span className="num">{moveText(s.observed)}</span>
                              {swingsText(s.observed) && <>, <span className="num">{swingsText(s.observed)}</span></>}: {" "}
                            </>
                          ) : state === "pending" ? <>No move yet: </> : <>No move for {named}: </>}
                          <strong className="event-step__verdict">{verdict}</strong>
                          {/* What the verdict is read against, with every judged verdict. */}
                          {tag && JUDGED.includes(s.verdict ?? "") && <span className="event-step__basis" data-testid="event-step-basis"> ({tag})</span>}.
                        </>
                      )}
                      {card && (
                        <>
                          {" "}
                          <Link className="across" href={cardHref(date!, card, at)} scroll={false} prefetch={false} data-panel-link="" data-testid="step-card"
                            aria-label={name ? (said ? `Card for ${s.instrument}, ${name}` : `Card for ${name}, ${s.instrument}`) : undefined}>
                            Card for {said ? s.instrument : name ?? s.instrument}<LinkPending />
                          </Link>
                        </>
                      )}
                    </>
                  );
                  return (
                  <li key={i} data-testid="event-step" data-verdict={s.instrument ? (s.held_back === true ? "not_judged" : s.verdict) : undefined}>
                    {turned && move ? (
                      // Written for another result: this result's direction and move first, the stored sentence behind them.
                      <>
                        {usual && <span className="event-step__text">{usual} </span>}
                        <span className="event-step__today">{move} </span>
                        <span className="event-step__today">{saidStep(r.steps, i, which)}</span>
                      </>
                    ) : (
                      // The steps are a chain of reasons: each stands first, then its direction and its move.
                      <>
                        <span className="event-step__text">{saidStep(r.steps, i, which)}</span>
                        {move && <span className="event-step__today">{usual && <>{usual} </>}{move}</span>}
                      </>
                    )}
                  </li>
                  );
                })}
              </ol>
              <p className="event-caveat" data-testid="event-caveat">{capFirst(e.chain.caveat ?? section.caveat)}.</p>
              {r.steps.some((s) => s.held_back !== true && swingsText(s.observed)) && <SwingNote />}
              {state === "pending" && <p className="quiet-line" data-testid="event-pending">{PENDING_TEXT}</p>}
            </section></>,
            !why,
          )}

          {e.positioning && !r.positionHeld && (
            <section aria-labelledby="event-before" data-testid="event-positioning">
              <h3 id="event-before">Before the report</h3>
              <p>
                Over the {e.positioning.sessions} trading days before it, the stock moved{" "}
                <span className="num">{moveText(e.positioning)}</span>
                {swingsText(e.positioning) && <>, <span className="num">{swingsText(e.positioning, `its usual swing over ${e.positioning.sessions} trading days`)}</span></>}.
              </p>
            </section>
          )}

          {shared && <p className="notice" data-testid="event-shared">{shared}</p>}
          {other && <SameRelease other={other} headingId="event-again" />}
        </>
      )}
    </article>
  );
}

/**
 * brief-draft/5: the writer's words on the event, every sentence citing a
 * source, then those sources. Its numbers are never read from here.
 */
function NewsSaid({ r, sources, hold, gated }: {
  r: EventReading; sources: WrittenSource[];
  /** Holds why it mattered back with the day's story (EventDetail). */
  hold: (node: React.ReactNode) => React.ReactNode;
  gated: boolean;
}) {
  const w = r.words!;
  const quoted = [r.consensus, r.guidance, r.tone].filter((q): q is NonNullable<typeof q> => q != null).map((q) => [cite(q.source)]);
  const cited = sourcesCited([w.what_happened, w.why_it_mattered, ...quoted], sources);
  const why = w.why_it_mattered.map((s) => s.text).join("").trim() !== "";
  // A source cited only by why it mattered waits with it (its title can say why); the others are about the release.
  const inView = new Set(sourcesCited([w.what_happened, ...quoted], sources).map((c) => c.n));
  const held = gated ? new Set(cited.map((c) => c.n).filter((n) => !inView.has(n))) : undefined;
  return (
    <section aria-labelledby="event-news" className="event-written" data-testid="event-written">
      <h3 id="event-news" tabIndex={-1}>What the news said</h3>
      <p data-testid="event-what-happened"><Segments segs={w.what_happened} sources={sources} /></p>
      {why && hold(
        <p data-testid="event-why"><strong>Why it mattered: </strong><Segments segs={w.why_it_mattered} sources={sources} /></p>,
      )}
      {cited.length > 0 && <CitedSources cited={cited} label="Sources" held={held} />}
    </section>
  );
}

/** A quote code accepted, word for word from its source, with its citation. */
function Quote({ q, sources }: { q: Quoted; sources: WrittenSource[] }) {
  return <><q className="event-quote">{q.quote.trim()}</q> <Segments segs={[cite(q.source)]} sources={sources} /></>;
}

/** The numbers as first printed, the basis they are read against, and the reading. */
export function Outcome({ e, r, sources, quotes = true }: {
  e: EventExplainer; r: EventReading; sources: WrittenSource[];
  /** False on the practice page: a quote from the news may say what the market did (app/days/[date]/practice). */
  quotes?: boolean;
}) {
  const o = e.outcome;
  const ex = e.expectations;
  const d = r.direction, after = d?.label ? readingAfter(d.label, d.reading) : null;
  return (
    <>
      {e.kind === "earnings" && o ? (
        <dl className="event-facts" data-testid="event-eps">
          <div><dt>EPS</dt><dd className="num">{typeof o.eps_actual === "number" ? dollars(o.eps_actual) : "not out yet"}</dd></div>
          {typeof o.eps_estimate === "number" && (
            <div>
              <dt>{capFirst(ex?.note ?? "Estimate")}</dt>
              <dd className="num">
                {dollars(o.eps_estimate)}
                {ex?.source && <> ({ex.source_url && /^https?:\/\//.test(ex.source_url) ? <a href={ex.source_url} rel="noopener noreferrer">{ex.source}</a> : ex.source})</>}
              </dd>
            </div>
          )}
        </dl>
      ) : o?.rows && o.rows.length > 0 ? (
        <RowsTable
          className="event-table" testId="event-rows" caption={`${e.name}: the numbers as first printed`}
          heads={["Series", "First print", "Previous"]}
          rows={o.rows.map((r) => ({
            key: r.series,
            name: <>{r.name}{r.series === o.headline && <span className="visually-hidden"> (the headline)</span>}</>,
            cells: [withUnits(r.first_print, r.units), previousText(r)],
          }))}
        />
      ) : (
        <p>{capFirst(o?.note ?? "No number is read by code for this event")}.</p>
      )}
      {/* Notes go after the list: a <dl> may hold only its term groups. */}
      {e.kind === "earnings" && o?.eps_note && <p className="quiet-line" data-testid="event-eps-note">{o.eps_note}</p>}
      {e.kind === "earnings" && o?.revenue_note && <p className="quiet-line">Revenue: {o.revenue_note}.</p>}
      {r.consensus && (
        <p data-testid="event-consensus">
          The consensus forecast was <span className="num">{withUnits(r.consensus.value, r.consensus.units)}</span>, as reported{quotes ? <>:{" "}
          <Quote q={r.consensus} sources={sources} /></> : "."}
        </p>
      )}
      {r.refused.map((k) => REFUSED_TEXT[k] && <p key={k} className="quiet-line" data-testid="event-refused">{REFUSED_TEXT[k]}</p>)}
      {ex && r.basis === "proxy" && (
        <p data-testid="event-basis">
          {/* The figure is named once, by the stored note ("simple stand-in, …", or "naive proxy, …" on older days), or
              by the page's own words where the note is missing: never both, and nothing matched on the note's text. */}
          Read against {withUnits(ex.value, ex.units)}{ex.proxy_rule?.trim() ? ` (${ex.proxy_rule.trim()})` : ""}: a{" "}
          {ex.note?.trim() || STAND_IN_NOTE}.
        </p>
      )}
      {ex && r.basis === "none" && ex.note && <p className="quiet-line" data-testid="event-basis">Not read against anything: {ex.note}.</p>}
      {/* Like the consensus, the tone comes before the reading it is the basis of. */}
      {r.tone && (
        <p data-testid="event-tone">
          <strong>Tone, as the news read it: {DIRECTION_WORDS[r.tone.direction]}.</strong>{quotes && <> <Quote q={r.tone} sources={sources} /></>}
        </p>
      )}
      {d?.label && (
        <p data-testid="event-direction">
          <strong>{capFirst(d.label)}</strong>{after && <>: {after}</>}
          {d.threshold && <span className="quiet-line"> ({d.threshold})</span>}.
        </p>
      )}
      {r.guidance && (
        <p data-testid="event-guidance">
          <strong>Guidance: {DIRECTION_WORDS[r.guidance.direction]}.</strong>{quotes && <> <Quote q={r.guidance} sources={sources} /></>}
        </p>
      )}
      {r.guidance && (
        <p className="quiet-line" data-testid="event-guidance-note">{GUIDANCE_NOTE}</p>
      )}
    </>
  );
}
