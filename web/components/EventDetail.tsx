import type { EventExplainer, EventExplainers } from "@/lib/types";
import { mediumDate } from "@/lib/format";
import {
  CONSENSUS_TODAY_TEXT, DIRECTION_WORDS, GUIDANCE_NOTE, PENDING_TEXT, PROXY_TODAY_TEXT, REFUSED_TEXT, TONE_TODAY_TEXT, USUALLY_SMALL_TEXT, basisTag, capFirst, dollars,
  moveText, previousText, readEvent, rowState, sharedText, swingsText, usuallyText, verdictText, withUnits,
  type EventReading,
} from "@/lib/events";
import { sourcesCited, type Quoted, type Segment, type WrittenSource } from "@/lib/written";
import { Segments } from "./Segments";
import { CitedSources } from "./WrittenBrief";

/** A citation to source `n`, as the renderer writes one, so Segments links it the same way. */
const cite = (n: number): Segment => ({ text: `[${n}]`, format: "source", value: n, path: "source" });
const JUDGED = ["fits", "against", "flat"];

/**
 * One event in the panel: what the news said (brief-draft/5, when the written
 * brief passed), what it is, how it came out against its basis (the pack's
 * words, or a consensus code accepted), what usually follows step by step with
 * today's move beside each step, and the caveat with the verdicts. Code reads
 * no expectation into a proxy, and never decides beat or miss.
 */
export function EventDetail({ e, section, reading, sources = [] }: {
  e: EventExplainer; section: EventExplainers;
  /** The event as read with the written brief; the pack's own reading without one. */
  reading?: EventReading;
  /** The written brief's sources, for its citations. */
  sources?: WrittenSource[];
}) {
  const state = rowState(e);
  const g = e.glossary;
  const shared = sharedText(e, section.items);
  const r = reading ?? readEvent(e, section);
  const tag = basisTag(r, e);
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
          {r.words && <NewsSaid r={r} sources={sources} />}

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

          {e.chain && (
            <section aria-labelledby="event-chain" data-testid="event-chain">
              <h3 id="event-chain">The usual chain, in general</h3>
              {/* The size guard: once, at the top of the chain, as the pack gives it. */}
              {r.guard?.text?.trim() && <p className="event-guard" data-testid="event-guard">{r.guard.text.trim()}</p>}
              <p data-testid="event-rule">If {e.chain.if} ({e.chain.note ?? "usually, not always"}):</p>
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
                {r.steps.map((s, i) => (
                  <li key={i} data-testid="event-step" data-verdict={s.instrument ? s.verdict : undefined}>
                    <span className="event-step__text">{s.text}</span>
                    {s.instrument && (
                      <span className="event-step__today">
                        {usuallyText(s.expected) && <>{usuallyText(s.expected)} </>}
                        {s.observed ? (
                          <>
                            {s.instrument_name ?? s.instrument} moved <span className="num">{moveText(s.observed)}</span>
                            {swingsText(s.observed) && <> (<span className="num">{swingsText(s.observed)}</span>)</>}: {" "}
                          </>
                        ) : state === "pending" ? <>No move yet: </> : <>No move for {s.instrument_name ?? s.instrument}: </>}
                        <strong className="event-step__verdict">{verdictText(s.verdict, s.verdict_reason, r.flatSwings)}</strong>
                        {/* What the verdict is read against, with every judged verdict. */}
                        {tag && JUDGED.includes(s.verdict ?? "") && <span className="event-step__basis" data-testid="event-step-basis"> ({tag})</span>}.
                      </span>
                    )}
                  </li>
                ))}
              </ol>
              <p className="event-caveat" data-testid="event-caveat">{capFirst(e.chain.caveat ?? section.caveat)}.</p>
              {state === "pending" && <p className="quiet-line" data-testid="event-pending">{PENDING_TEXT}</p>}
            </section>
          )}

          {e.positioning && (
            <section aria-labelledby="event-before" data-testid="event-positioning">
              <h3 id="event-before">Before the report</h3>
              <p>
                Over the {e.positioning.sessions} sessions before it, the stock moved{" "}
                <span className="num">{moveText(e.positioning)}</span>
                {typeof e.positioning.swings === "number" && <> (<span className="num">{swingsText(e.positioning)}</span> over that span)</>}.
              </p>
            </section>
          )}

          {shared && <p className="notice" data-testid="event-shared">{shared}</p>}
        </>
      )}
    </article>
  );
}

/**
 * brief-draft/5: the writer's words on the event, every sentence citing a
 * source, then those sources. Its numbers are never read from here.
 */
function NewsSaid({ r, sources }: { r: EventReading; sources: WrittenSource[] }) {
  const w = r.words!;
  const quoted = [r.consensus, r.guidance, r.tone].filter((q): q is NonNullable<typeof q> => q != null).map((q) => [cite(q.source)]);
  const cited = sourcesCited([w.what_happened, w.why_it_mattered, ...quoted], sources);
  const why = w.why_it_mattered.map((s) => s.text).join("").trim() !== "";
  return (
    <section aria-labelledby="event-news" className="event-written" data-testid="event-written">
      <h3 id="event-news">What the news said</h3>
      <p data-testid="event-what-happened"><Segments segs={w.what_happened} sources={sources} /></p>
      {why && (
        <p data-testid="event-why"><strong>Why it mattered: </strong><Segments segs={w.why_it_mattered} sources={sources} /></p>
      )}
      {cited.length > 0 && <CitedSources cited={cited} label="Sources" />}
    </section>
  );
}

/** A quote code accepted, word for word from its source, with its citation. */
function Quote({ q, sources }: { q: Quoted; sources: WrittenSource[] }) {
  return <><q className="event-quote">{q.quote.trim()}</q> <Segments segs={[cite(q.source)]} sources={sources} /></>;
}

/** The numbers as first printed, the basis they are read against, and the reading. */
function Outcome({ e, r, sources }: { e: EventExplainer; r: EventReading; sources: WrittenSource[] }) {
  const o = e.outcome;
  const ex = e.expectations;
  const d = r.direction;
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
        <table className="event-table" data-testid="event-rows">
          <caption className="visually-hidden">{e.name}: the numbers as first printed</caption>
          <thead>
            <tr>
              <th scope="col">Series</th>
              <th scope="col" className="n">First print</th>
              <th scope="col" className="n">Previous</th>
            </tr>
          </thead>
          <tbody>
            {o.rows.map((r) => (
              <tr key={r.series} data-headline={r.series === o.headline ? "" : undefined}>
                <th scope="row">{r.name}{r.series === o.headline && <span className="visually-hidden"> (the headline)</span>}</th>
                <td className="n num">{withUnits(r.first_print, r.units)}</td>
                <td className="n num">{previousText(r)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : (
        <p>{capFirst(o?.note ?? "No number is read by code for this event")}.</p>
      )}
      {/* Notes go after the list: a <dl> may hold only its term groups. */}
      {e.kind === "earnings" && o?.eps_note && <p className="quiet-line" data-testid="event-eps-note">{o.eps_note}</p>}
      {e.kind === "earnings" && o?.revenue_note && <p className="quiet-line">Revenue: {o.revenue_note}.</p>}
      {r.consensus && (
        <p data-testid="event-consensus">
          The consensus forecast was <span className="num">{withUnits(r.consensus.value, r.consensus.units)}</span>, as reported:{" "}
          <Quote q={r.consensus} sources={sources} />
        </p>
      )}
      {r.refused.map((k) => REFUSED_TEXT[k] && <p key={k} className="quiet-line" data-testid="event-refused">{REFUSED_TEXT[k]}</p>)}
      {ex && r.basis === "proxy" && (
        <p data-testid="event-basis">
          Read against a proxy, {withUnits(ex.value, ex.units)} ({ex.proxy_rule}): a {ex.note}.
        </p>
      )}
      {ex && r.basis === "none" && ex.note && <p className="quiet-line" data-testid="event-basis">Not read against anything: {ex.note}.</p>}
      {/* Like the consensus, the tone comes before the reading it is the basis of. */}
      {r.tone && (
        <p data-testid="event-tone">
          <strong>Tone, as the news read it: {DIRECTION_WORDS[r.tone.direction]}.</strong> <Quote q={r.tone} sources={sources} />
        </p>
      )}
      {d?.label && (
        <p data-testid="event-direction">
          <strong>{capFirst(d.label)}</strong>{d.reading && d.reading !== d.label ? <>: {d.reading}</> : null}
          {d.threshold && <span className="quiet-line"> ({d.threshold})</span>}.
        </p>
      )}
      {r.guidance && (
        <p data-testid="event-guidance">
          <strong>Guidance: {DIRECTION_WORDS[r.guidance.direction]}.</strong> <Quote q={r.guidance} sources={sources} />
        </p>
      )}
      {r.guidance && (
        <p className="quiet-line" data-testid="event-guidance-note">{GUIDANCE_NOTE}</p>
      )}
    </>
  );
}
