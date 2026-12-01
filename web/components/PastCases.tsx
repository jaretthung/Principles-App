import type { CaseWindow, PastCase, PastCases as Cases, PriceHistory as History } from "@/lib/types";
import { delta, mediumDate } from "@/lib/format";
import {
  CAUSE_STATE_TEXT, PLOT, caseKey, caseTitle, causeState, endOf, eventLine, moveLine, outcomeLines,
  outcomeWords, pathOf, relationText, scaleFor, selectedIndex, sessionText, tickText, valueText,
  type CaseStudy, type Scale, type Unit,
} from "@/lib/past-cases";
import { PastCasesSync } from "./PastCasesSync";
import { PriceHistory } from "./PriceHistory";

const UNITS: { unit: Unit; label: string; axis: string }[] = [
  { unit: "pct", label: "% from the day before", axis: "% from the close before the day" },
  { unit: "swings", label: "Usual daily swings", axis: "Usual daily swings from the close before the day" },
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
export function PastCases({ cases, date, headingId, caseParam, studies, history, ticker }: {
  cases: Cases;
  /** The card's whole stored history, weekly, with every similar day marked. */
  history?: History | null;
  /** The card's instrument, for the long chart's title. */
  ticker?: string | null;
  /** The pack's day: how far back the event data reaches is counted from it. */
  date: string;
  headingId: string;
  caseParam?: string | null;
  /** Researched causes by caseKey, read from case_studies; absent until that read is wired. */
  studies?: ReadonlyMap<string, CaseStudy>;
}) {
  const items = cases.items;
  const rootId = `${headingId}-root`;
  const ruleBlock = (
    <details className="past-cases__rule">
      <summary>How these were chosen</summary>
      <p>{cases.rule}</p>
    </details>
  );

  if (items.length === 0) {
    return (
      <section className="evidence past-cases" aria-labelledby={headingId} data-testid="past-cases">
        <h3 id={headingId}>Similar past days</h3>
        <p className="quiet-line" data-testid="past-cases-note">{sentence(cases.note ?? "No similar past days were found")}</p>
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
        Past days when a move like today’s happened. Each is one case: not a rate and not a forecast.
      </p>
      {history && ticker && history.dates.length > 1 && (
        <PriceHistory history={history} ticker={ticker} items={items} headingId={`${headingId}-history`} />
      )}
      {ruleBlock}
      <p className="pc-sub">
        {items.length === 1 ? "The closest case" : `The ${items.length} closest cases`}, lined up on their own day from 5
        sessions before to 20 after, with today’s path on the same axes:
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
                      <title>{`${c.ticker}, ${mediumDate(c.date)}`}</title>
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
            Chart: each past case’s path from 5 sessions before its day to 20 after, and today’s path from 5 sessions
            before to today. The numbers are under each case below.
          </span>
          <span className="pc-key"><span className="pc-swatch pc-swatch--today" aria-hidden="true" />Today</span>
          <span className="pc-key" data-testid="pc-chosen-key">
            <span className="pc-swatch pc-swatch--sel" aria-hidden="true" />
            {items.map((c, i) => (
              <span key={i} className="pc-chosen" data-i={i}>{c.ticker}, {mediumDate(c.date)} (chosen below)</span>
            ))}
          </span>
          <span className="pc-key"><span className="pc-swatch pc-swatch--other" aria-hidden="true" />Other cases</span>
          {items.some((c) => c.market_day) && (
            <span className="pc-key pc-key--bench"><span className="pc-swatch pc-swatch--bench" aria-hidden="true" />The market, on a market day</span>
          )}
          <span className="pc-legend__x">Sessions from each case’s day.</span>
        </figcaption>
      </figure>

      <fieldset className="pc-list">
        <legend>Choose a case to see it on the chart</legend>
        <ul>
          {items.map((c, i) => (
            <li key={caseKey(c)}>
              <label className="pc-pick" data-testid="case-pick">
                <input type="radio" name="case" value={caseKey(c)} data-i={i} defaultChecked={i === sel} />
                <span className="pc-pick__name">{c.ticker} <time dateTime={c.date}>{mediumDate(c.date)}</time></span>
                <span className="pc-pick__move num">{pctMove(c)}</span>
                <span className="pc-pick__rel">{relationText(c)}{c.market_day ? ", market day" : ""}</span>
              </label>
            </li>
          ))}
        </ul>
      </fieldset>

      {items.map((c, i) => (
        <CaseDetail key={caseKey(c)} c={c} i={i} date={date} label={cases.label} headingId={`${headingId}-case-${i}`} study={studies?.get(caseKey(c))} />
      ))}

      <PastCasesSync rootId={rootId} />
    </section>
  );
}

const pctMove = (c: PastCase) => `${delta(c.move.return * 100, 1)}%`;

function CaseDetail({ c, i, date, label, headingId, study }: {
  c: PastCase; i: number; date: string; label: string; headingId: string; study?: CaseStudy;
}) {
  const ev = eventLine(c.event, c.date, date);
  const cause = causeState(c, study);
  const w = c.window;
  return (
    <section className="pc-detail" data-i={i} aria-labelledby={headingId} data-testid="case-detail" data-case={caseKey(c)}>
      <h4 id={headingId}>{caseTitle(c)}</h4>
      <p className="pc-detail__label">{label}. {capitalise(relationText(c))}.</p>
      <p>{capitalise(moveLine(c))}.</p>
      {c.benchmark_gap && c.benchmark_check?.lines && c.benchmark_check.lines.length > 0 && (
        <div className="pc-gap" data-testid="case-benchmark-gap">
          {c.benchmark_check.lines.map((l, k) => <p key={k}>{l}</p>)}
        </div>
      )}
      <dl className="pc-facts">
        <div>
          <dt>That day</dt>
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
            <ul className="pc-next">
              {outcomeLines(c).map(({ h, text }) => (
                <li key={h}><span className="pc-next__h">{h} {h === 1 ? "session" : "sessions"} on:</span> <span className="num">{text}</span></li>
              ))}
            </ul>
            {outcomeWords(c)}
            {!w.complete && <> Only {w.sessions_after} {w.sessions_after === 1 ? "session" : "sessions"} so far, so the line stops there.</>}
          </dd>
        </div>
        <div>
          <dt>Why it moved</dt>
          <dd data-testid="case-cause" data-state={cause.state}>
            {cause.state === "pack" ? <CauseText value={cause.cause} />
              : cause.state === "researched" ? <><span className="pc-detail__label">{CAUSE_STATE_TEXT.researched}</span>{" "}<CauseText value={cause.study.research} /></>
              : CAUSE_STATE_TEXT[cause.state]}
          </dd>
        </div>
      </dl>
      <details className="pc-numbers">
        <summary>The path in numbers<span className="visually-hidden">, {caseTitle(c)}</span></summary>
        <table>
          <caption className="visually-hidden">{caseTitle(c)}: the path by session</caption>
          <thead>
            <tr>
              <th scope="col">Session</th>
              <th scope="col" className="n">% from the day before</th>
              <th scope="col" className="n">Usual daily swings</th>
              {c.market_day && w.benchmark_pct && <th scope="col" className="n">{c.move.benchmark ?? "Market"}, %</th>}
            </tr>
          </thead>
          <tbody>
            {w.offsets.map((o, k) => (
              <tr key={o}>
                <th scope="row">{sessionText(o)}</th>
                <td className="n">{valueText(w.pct[k], "pct")}</td>
                <td className="n">{valueText(w.swings[k], "swings")}</td>
                {c.market_day && w.benchmark_pct && <td className="n">{valueText(w.benchmark_pct[k], "pct")}</td>}
              </tr>
            ))}
          </tbody>
        </table>
      </details>
    </section>
  );
}

/** A cause from the pack or the research table: plain text when it is text; its shape is not fixed yet. */
function CauseText({ value }: { value: unknown }) {
  if (typeof value === "string" && value.trim()) return <>{value}</>;
  if (value && typeof value === "object" && typeof (value as { text?: unknown }).text === "string") {
    return <>{(value as { text: string }).text}</>;
  }
  return <>Researched; the write-up is not in a form this page can show yet.</>;
}
