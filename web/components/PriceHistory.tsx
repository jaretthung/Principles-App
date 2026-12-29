import type { PastCase, PriceHistory as History } from "@/lib/types";
import { delta, mediumDate } from "@/lib/format";
import { ITS_SWING } from "@/lib/swings";
import { PLOT, caseKey, historyPath, historyScale, markerCaseKey, ofLatest, shareText } from "@/lib/past-cases";

/**
 * The instrument's whole stored history, weekly, with every earlier day it
 * moved about as far the same way marked on the line. A marker that is one of
 * the cases listed below is filled and chooses that case when clicked (the
 * list stays the real control); the others are rings, with their date and
 * size on hover and in the table under the chart, so none is pointer-only.
 */
export function PriceHistory({ history, ticker, items, headingId }: {
  history: History;
  ticker: string;
  items: PastCase[];
  headingId: string;
}) {
  const closes = ofLatest(history.closes);
  const s = historyScale(history.dates, closes);
  const at = new Map(history.dates.map((d, i) => [d, i] as const));
  const index = new Map(items.map((c, i) => [caseKey(c), i] as const));
  const marks = history.markers
    .map((m) => {
      const i = at.get(m.point);
      const close = i === undefined ? undefined : closes[i];
      const key = markerCaseKey(m.case);
      return i === undefined || close === undefined ? null : { m, i, close, pick: key ? index.get(key) : undefined };
    })
    .filter((x): x is NonNullable<typeof x> => x !== null);
  const shown = marks.filter((k) => k.pick !== undefined);
  const others = marks.filter((k) => k.pick === undefined);
  const first = history.dates[0];
  const last = history.dates.length - 1;
  const lastClose = closes[last];
  const summaryId = `${headingId}-summary`;
  const fromYear = first ? first.slice(0, 4) : "";

  return (
    <figure className="pc-history" data-testid="price-history">
      <figcaption className="pc-history__title" id={headingId}>
        {ticker} since {fromYear}, each week’s close as a percent of the latest{ticker === "VIX" ? "" : ", with dividends and splits counted"}{s.log ? ", on a log scale so equal moves look equal" : ""}: every day it moved
        about as far the same way is marked.
      </figcaption>
      <div className="pc-chart__plot pc-history__plot">
        <div className="pc-chart__y" aria-hidden="true">
          {s.ticks.map((t) => (
            <span key={t} style={{ top: `${((s.y(t) / PLOT) * 100).toFixed(2)}%` }}>{shareText(t)}</span>
          ))}
        </div>
        <svg
          viewBox={`0 0 ${PLOT} ${PLOT}`} preserveAspectRatio="none" className="pc-chart__svg"
          role="img" aria-labelledby={`${headingId} ${summaryId}`} data-testid="price-history-chart"
        >
          {s.ticks.map((t) => <line key={t} className="pc-grid" x1={0} x2={PLOT} y1={s.y(t)} y2={s.y(t)} />)}
          <path className="pc-history__line" d={historyPath(closes, s)} />
          {others.map(({ m, i, close }) => (
            <path key={`${m.date}-o`} className="pc-hmark" d={`M${s.x(i).toFixed(1)},${s.y(close).toFixed(1)}l0,0`}>
              <title>{`${mediumDate(m.date)}: ${delta(m.z, 1)} times ${ITS_SWING}`}</title>
            </path>
          ))}
          {typeof lastClose === "number" && (
            <path className="pc-hnow" d={`M${s.x(last).toFixed(1)},${s.y(lastClose).toFixed(1)}l0,0`} />
          )}
          {shown.map(({ m, i, close, pick }) => (
            <g key={`${m.date}-c`}>
              <path className="pc-hmark pc-hmark--case" data-i={pick} d={`M${s.x(i).toFixed(1)},${s.y(close).toFixed(1)}l0,0`} />
              <path className="pc-hit pc-hit--mark" data-pick={pick} d={`M${s.x(i).toFixed(1)},${s.y(close).toFixed(1)}l0,0`}>
                <title>{`${mediumDate(m.date)}: ${delta(m.z, 1)} times ${ITS_SWING}. Choose this case.`}</title>
              </path>
            </g>
          ))}
        </svg>
        <div className="pc-chart__x" aria-hidden="true">
          {s.years.map(({ i, year }) => (
            <span key={year} style={{ left: `${((s.x(i) / PLOT) * 100).toFixed(2)}%` }}>{year}</span>
          ))}
        </div>
      </div>
      <p className="pc-legend">
        <span className="pc-key"><span className="pc-dot pc-dot--case" aria-hidden="true" />A case listed below (click to choose it)</span>
        <span className="pc-key"><span className="pc-dot pc-dot--other" aria-hidden="true" />Another similar day, not researched</span>
        <span className="pc-key"><span className="pc-dot pc-dot--now" aria-hidden="true" />The latest close{history.dates[last] ? `, ${mediumDate(history.dates[last]!)}` : ""}</span>
        <span id={summaryId} className="visually-hidden">
          {marks.length} similar {marks.length === 1 ? "day is" : "days are"} marked, {shown.length} of them listed below as cases.
          Every marked day is in the table that follows.
        </span>
      </p>
      {marks.length > 0 && (
        <details className="pc-numbers">
          <summary>All {marks.length} similar {marks.length === 1 ? "day" : "days"} on this chart</summary>
          <table data-testid="history-markers">
            <caption className="visually-hidden">Every day {ticker} moved about as far the same way</caption>
            <thead>
              <tr>
                <th scope="col">Day</th>
                <th scope="col" className="n">Move, times its usual daily swing</th>
                <th scope="col">Listed below</th>
              </tr>
            </thead>
            <tbody>
              {[...marks].sort((a, b) => a.m.date.localeCompare(b.m.date)).map(({ m, pick }) => (
                <tr key={m.date}>
                  <th scope="row"><time dateTime={m.date}>{mediumDate(m.date)}</time></th>
                  <td className="n">{delta(m.z, 1)}</td>
                  <td>{pick !== undefined ? "Yes, as a case" : "No"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </details>
      )}
    </figure>
  );
}
