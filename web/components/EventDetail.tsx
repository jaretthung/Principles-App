import type { EventExplainer, EventExplainers } from "@/lib/types";
import { mediumDate } from "@/lib/format";
import {
  PENDING_TEXT, PROXY_TODAY_TEXT, USUALLY_SMALL_TEXT, capFirst, dollars, moveText, previousText, rowState, sharedText,
  swingsText, usuallyText, verdictText, withUnits,
} from "@/lib/events";

/**
 * One event in the panel: what it is, how it came out against its basis (the
 * pack's words), what usually follows step by step with today's move beside
 * each step, and the caveat with the verdicts. Code reads no expectation into
 * a proxy, and never decides beat or miss.
 */
export function EventDetail({ e, section }: { e: EventExplainer; section: EventExplainers }) {
  const state = rowState(e);
  const g = e.glossary;
  const shared = sharedText(e, section.items);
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
            <Outcome e={e} />
          </section>

          {e.chain && (
            <section aria-labelledby="event-chain" data-testid="event-chain">
              <h3 id="event-chain">The usual chain, in general</h3>
              {/* The size guard: once, at the top of the chain, as the pack gives it. */}
              {e.guard?.text?.trim() && <p className="event-guard" data-testid="event-guard">{e.guard.text.trim()}</p>}
              <p data-testid="event-rule">If {e.chain.if} ({e.chain.note ?? "usually, not always"}):</p>
              {e.expectations?.basis === "proxy" && (
                <p className="event-caveat" data-testid="event-proxy-note">
                  {PROXY_TODAY_TEXT}
                </p>
              )}
              <ol className="event-steps">
                {e.chain.steps.map((s, i) => (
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
                        <strong className="event-step__verdict">{verdictText(s.verdict, s.verdict_reason, section.flat_swings)}</strong>.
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

/** The numbers as first printed, the basis they are read against, and the pack's reading. */
function Outcome({ e }: { e: EventExplainer }) {
  const o = e.outcome;
  const ex = e.expectations;
  const d = e.direction;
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
          {o.eps_note && <p className="quiet-line">{o.eps_note}</p>}
          {o.revenue_note && <p className="quiet-line">Revenue: {o.revenue_note}.</p>}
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
      {ex && ex.basis === "proxy" && (
        <p data-testid="event-basis">
          Read against a proxy, {withUnits(ex.value, ex.units)} ({ex.proxy_rule}): a {ex.note}.
        </p>
      )}
      {ex && ex.basis === "none" && ex.note && <p className="quiet-line" data-testid="event-basis">Not read against anything: {ex.note}.</p>}
      {d?.label && (
        <p data-testid="event-direction">
          <strong>{capFirst(d.label)}</strong>{d.reading && d.reading !== d.label ? <>: {d.reading}</> : null}
          {d.threshold && <span className="quiet-line"> ({d.threshold})</span>}.
        </p>
      )}
    </>
  );
}
