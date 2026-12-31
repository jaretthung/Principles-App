import type { CaseWindow, PastCase, PastCases as Cases, PriceHistory as History } from "@/lib/types";
import { delta, mediumDate } from "@/lib/format";
import {
  PLOT, caseKey, caseTitle, casesLine, causeState, drawsHistory, endOf, eventLine, fundLine, moveLine, noneLine,
  outcomeLines, outcomeWords, pathOf, relationText, scaleFor, selectedIndex, sessionText, tickText, valueText,
  type CaseStudy, type Scale, type Unit,
} from "@/lib/past-cases";
import { ADDS_UP_TEXT } from "@/lib/swings";
import { PAST_CASES_FAILED, failed } from "@/lib/summary";
import { PastCasesSync } from "./PastCasesSync";
import { PriceHistory } from "./PriceHistory";
import { RowsTable } from "./RowsTable";
import { CaseCause } from "./CaseCause";
import { SwingNote } from "./SwingNote";

const UNITS: { unit: Unit; label: string; axis: string }[] = [
  { unit: "pct", label: "% from the day before", axis: "% from the close before the day" },
  { unit: "swings", label: "Times one day’s usual swing", axis: "Times one day’s usual swing, from the close before the day" },
];

const capitalise = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
const sentence = (s: string) => (/[.!?]$/.test(s) ? capitalise(s) : `${capitalise(s)}.`);
const vals = (w: CaseWindow, unit: Unit) => (unit === "pct" ? w.pct : w.swings);
const pctOf = (o: number, s: Scale) => ((s.x(o) / PLOT) * 100).toFixed(2);
const topOf = (v: number, s: Scale) => ((s.y(v) / PLOT) * 100).toFixed(2);

/**
 * Similar past days, one case each: every case's price path lined up on its
 * own day (sessions −5…+20), with today's path to now on the same axes.
 *
 * The list of cases is the control: native radios, so it works by keyboard
 * and, through CSS :has(), with no script at all. The chart follows it. A
 * small client part adds the pointer shortcut (click a line) and keeps the
 * choice in the URL (?case=TICKER-YYYY-MM-DD). The unit switch is CSS too.
 */
export function PastCases({ cases, date, headingId, caseParam, studies, history, ticker, named: nameOf = (t) => t }: {
  cases: Cases;
  /** The card's whole stored history, weekly, with every similar day marked. */
  history?: History | null;
  /** The card's own stored instrument, for the long chart's title and to tell its own cases from the others'. */
  ticker?: string | null;
  /** How the page writes a ticker (lib/names.ts, namedOn). */
  named?: (ticker: string) => string;
  /** The pack's day: how far back the event data reaches is counted from it. */
  date: string;
  headingId: string;
  caseParam?: string | null;
  /** Researched causes by caseKey, read from case_studies (lib/case-studies.ts). */
  studies?: ReadonlyMap<string, CaseStudy>;
}) {
  const items = cases.items;
  // The card's head has just named its own company or fund: its past cases keep the ticker, and the others get names.
  const named = (t: string) => (t === ticker ? t : nameOf(t));
  const rootId = `${headingId}-root`;
  const ruleBlock = cases.rule && (
    <details className="past-cases__rule">
      <summary>How these were chosen</summary>
      <p>{cases.rule}</p>
    </details>
  );

  if (items.length === 0) {
    return (
      <section className="evidence past-cases" aria-labelledby={headingId} data-testid="past-cases">
        <h3 id={headingId}>Similar past days</h3>
        <p className="quiet-line" data-testid="past-cases-note">
          {failed(cases) ? PAST_CASES_FAILED : noneLine(cases, ticker) ?? sentence(cases.note ?? "No similar past days were found")}
        </p>
        {ruleBlock}
      </section>
    );
  }

  const sel = selectedIndex(items, caseParam);
  const windows = items.map((c) => c.window);
  const scales = Object.fromEntries(UNITS.map(({ unit }) => [
    unit,
    scaleFor([...windows, cases.today], unit, items.filter((c) => c.market_day).map((c) => c.window.benchmark_pct ?? [])),
  ])) as Record<Unit, Scale>;
  // Benchmark paths share the % scale only: they have no swings of their own.
  const summaryId = `${headingId}-summary`;

  return (
    <section className="evidence past-cases" aria-labelledby={headingId} data-testid="past-cases" id={rootId}>
      <h3 id={headingId}>Similar past days</h3>
      <p>
        {casesLine(items, ticker, date)} {items.length === 1 ? "It" : "Each"} is one case: not a rate and not a forecast.
      </p>
      <p>
        {items.length === 1 ? "It is" : "They are"} not picked for being closest in size: days with a known event are preferred, then the
        largest moves.
      </p>
      {/* Open from the server when the address names one of these cases: a link to a case must not land on a closed line. */}
      <details className="fold" data-testid="past-cases-fold" open={items.some((c) => caseKey(c) === caseParam) || undefined}>
        <summary>
          {items.length === 1
            ? "See the case: any event that day, its path, and what came next"
            : `See the ${items.length} cases: any event on those days, their paths, and what came next`}
        </summary>
        {ticker && drawsHistory(history, ticker) && (
          <PriceHistory history={history} ticker={ticker} items={items} headingId={`${headingId}-history`} />
        )}
        {ruleBlock}
        <p className="pc-sub">
          {items.length === 1 ? "The one case shown, lined up on its own day" : `The ${items.length} cases shown, lined up on their own day`} from 5
          trading days before to 20 after, with the path up to {mediumDate(date)} on the same axes:
        </p>

        <fieldset className="choice past-cases__units">
          <legend>Measure the paths in</legend>
          {UNITS.map(({ unit, label }) => (
            <label key={unit} className="choice__item">
              <input type="radio" name={`${headingId}-unit`} value={unit} defaultChecked={unit === "pct"} data-unit={unit} />
              {label}
            </label>
          ))}
        </fieldset>

        <figure className="pc-chart">
          {UNITS.map(({ unit, axis }) => {
            const s = scales[unit];
            return (
              <div key={unit} className="pc-chart__frame" data-unit={unit}>
                <p className="pc-chart__axis" aria-hidden="true">{axis}</p>
                <div className="pc-chart__plot">
                  <div className="pc-chart__y" aria-hidden="true">
                    {s.ticks.map((t) => (
                      <span key={t} style={{ top: `${topOf(t, s)}%` }}>{tickText(t, unit)}</span>
                    ))}
                  </div>
                  <svg
                    viewBox={`0 0 ${PLOT} ${PLOT}`} preserveAspectRatio="none" className="pc-chart__svg"
                    role="img" aria-labelledby={summaryId} data-testid="past-cases-chart"
                  >
                    {s.ticks.map((t) => (
                      <line key={t} className={t === 0 ? "pc-zero" : "pc-grid"} x1={0} x2={PLOT} y1={s.y(t)} y2={s.y(t)} />
                    ))}
                    <line className="pc-day" x1={s.x(0)} x2={s.x(0)} y1={0} y2={PLOT} />
                    {items.map((c, i) => (
                      <path key={i} className="pc-line" d={pathOf(c.window.offsets, vals(c.window, unit), s)} />
                    ))}
                    {items.map((c, i) => (
                      <g key={i} className="pc-sel" data-i={i}>
                        {unit === "pct" && c.market_day && c.window.benchmark_pct && (
                          <path className="pc-bench" d={pathOf(c.window.offsets, c.window.benchmark_pct, s)} />
                        )}
                        <path className="pc-line pc-line--sel" d={pathOf(c.window.offsets, vals(c.window, unit), s)} />
                      </g>
                    ))}
                    <path className="pc-today" d={pathOf(cases.today.offsets, vals(cases.today, unit), s)} />
                    {items.map((c, i) => {
                      const end = endOf(c.window.offsets, vals(c.window, unit));
                      return end ? (
                        <path key={i} className="pc-end" data-i={i} d={`M${s.x(end.o).toFixed(1)},${s.y(end.v).toFixed(1)}l0,0`} />
                      ) : null;
                    })}
                    {/* Wide, invisible strokes: a pointer shortcut to the same choice as the list. */}
                    {items.map((c, i) => (
                      <path key={i} className="pc-hit" data-pick={i} d={pathOf(c.window.offsets, vals(c.window, unit), s)}>
                        <title>{`${named(c.ticker)}, ${mediumDate(c.date)}`}</title>
                      </path>
                    ))}
                  </svg>
                  <div className="pc-chart__x" aria-hidden="true">
                    {s.xTicks.map((o) => (
                      <span key={o} style={{ left: `${pctOf(o, s)}%` }}>{sessionText(o)}</span>
                    ))}
                  </div>
                </div>
              </div>
            );
          })}
          <figcaption className="pc-legend">
            <span id={summaryId} className="visually-hidden">
              Chart: each past case’s path from 5 trading days before its day to 20 after, and the path of the 5 trading days
              up to {mediumDate(date)}. The numbers are under each case below.
            </span>
            <span className="pc-key"><span className="pc-swatch pc-swatch--today" aria-hidden="true" />{mediumDate(date)}, this card’s day</span>
            <span className="pc-key" data-testid="pc-chosen-key">
              <span className="pc-swatch pc-swatch--sel" aria-hidden="true" />
              {items.map((c, i) => (
                <span key={i} className="pc-chosen" data-i={i}>{named(c.ticker)}, {mediumDate(c.date)} (chosen below)</span>
              ))}
            </span>
            <span className="pc-key"><span className="pc-swatch pc-swatch--other" aria-hidden="true" />Other cases</span>
            {items.some((c) => c.market_day) && (
              <span className="pc-key pc-key--bench"><span className="pc-swatch pc-swatch--bench" aria-hidden="true" />The market, on a market day</span>
            )}
            <span className="pc-legend__x">Sessions from each case’s day.</span>
          </figcaption>
        </figure>
        <SwingNote paths />

        <fieldset className="pc-list">
          <legend>Choose a case to see it on the chart</legend>
          <ul>
            {items.map((c, i) => (
              <li key={caseKey(c)}>
                <label className="pc-pick" data-testid="case-pick">
                  <input type="radio" name="case" value={caseKey(c)} data-i={i} defaultChecked={i === sel} />
                  <span className="pc-pick__top">
                    <span className="pc-pick__name">{named(c.ticker)} <time dateTime={c.date}>{mediumDate(c.date)}</time></span>{" "}
                    <span className="pc-pick__move num">{pctMove(c)}</span>
                  </span>{" "}
                  <span className="pc-pick__rel">{relationText(c)}{c.market_day ? ", market day" : ""}</span>
                </label>
              </li>
            ))}
          </ul>
        </fieldset>

        {items.map((c, i) => (
          <CaseDetail key={caseKey(c)} c={c} i={i} date={date} label={cases.label} headingId={`${headingId}-case-${i}`} study={studies?.get(caseKey(c))} named={named} />
        ))}
      </details>

      <PastCasesSync rootId={rootId} />
    </section>
  );
}

const pctMove = (c: PastCase) => `${delta(c.move.return * 100, 1)}%`;

function CaseDetail({ c, i, date, label, headingId, study, named }: {
  c: PastCase; i: number; date: string; label: string; headingId: string; study?: CaseStudy; named: (ticker: string) => string;
}) {
  const ev = eventLine(c.event, c.date, date);
  const cause = causeState(study);
  const fund = fundLine(c);
  const w = c.window;
  const market = c.market_day ? w.benchmark_pct : null;
  return (
    <section className="pc-detail" data-i={i} aria-labelledby={headingId} data-testid="case-detail" data-case={caseKey(c)}>
      <h4 id={headingId}>{caseTitle(c, named)}</h4>
      <p className="pc-detail__label">{label}. {capitalise(relationText(c))}.</p>
      <p>{capitalise(moveLine(c))}.</p>
      {fund && <p data-testid="case-fund">{fund}</p>}
      {c.benchmark_gap && c.benchmark_check?.lines && c.benchmark_check.lines.length > 0 && (
        <div className="pc-gap" data-testid="case-benchmark-gap">
          {c.benchmark_check.lines.map((l, k) => <p key={k}>{l}</p>)}
        </div>
      )}
      <dl className="pc-facts">
        <div>
          <dt>Event that day</dt>
          <dd data-testid="case-event" data-kind={ev.kind}>
            {ev.text}
            {ev.kind === "event" && ev.earnings && (
              <span className="pc-earnings" data-testid="case-earnings">
                <span className="pc-earnings__eps">{ev.earnings.eps}</span>
                {ev.earnings.reaction && <span>{ev.earnings.reaction}</span>}
                {(ev.earnings.note || ev.earnings.source) && (
                  <span className="pc-detail__label">
                    {ev.earnings.note}
                    {ev.earnings.source && (
                      <> Source: {ev.earnings.source.url
                        ? <a href={ev.earnings.source.url} rel="noopener noreferrer">{ev.earnings.source.name}</a>
                        : ev.earnings.source.name}.</>
                    )}
                  </span>
                )}
              </span>
            )}
          </dd>
        </div>
        <div>
          <dt>What came next</dt>
          <dd data-testid="case-next">
            {/* The chart and its numbers start a day earlier, at the close before the case's day. */}
            <p className="pc-next__from">From that day’s close:</p>
            <ul className="pc-next">
              {outcomeLines(c).map(({ h, text }) => (
                <li key={h}><span className="pc-next__h">{h} trading {h === 1 ? "day" : "days"} on:</span> <span className="num">{text}</span></li>
              ))}
            </ul>
            {[c.outcome.swings_5, c.outcome.swings_20].some((v) => typeof v === "number") && (
              <p className="pc-next__from" data-testid="case-adds-up">{ADDS_UP_TEXT}</p>
            )}
            {outcomeWords(c)}
            {!w.complete && <> Only {w.sessions_after} trading {w.sessions_after === 1 ? "day" : "days"} so far, so the chart’s line stops there.</>}
          </dd>
        </div>
        <div>
          <dt>Why it moved</dt>
          <dd data-testid="case-cause" data-state={cause.state}>
            <CaseCause cause={cause} />
          </dd>
        </div>
      </dl>
      <details className="pc-numbers">
        <summary>The path in numbers<span className="visually-hidden">, {caseTitle(c, named)}</span></summary>
        <RowsTable
          nameLabel
          caption={`${caseTitle(c, named)}: the path by trading day`}
          heads={["Session", "% from the day before", "Times one day’s usual swing", ...(market ? [`${c.move.benchmark ?? "Market"}, %`] : [])]}
          rows={w.offsets.map((o, k) => ({
            key: String(o), name: sessionText(o),
            cells: [valueText(w.pct[k], "pct"), valueText(w.swings[k], "swings"), ...(market ? [valueText(market[k], "pct")] : [])],
          }))}
        />
      </details>
    </section>
  );
}
