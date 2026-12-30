import type { Outcomes, SimilarTrigger as Trigger } from "@/lib/types";
import { mediumDate, num, pct, roseOn } from "@/lib/format";
import { RangeRows, SMALL_N, casesOf } from "./RangeRows";
import { Term } from "@/components/Term";

/** A matching day fewer trading days than this after the last one counted is not counted (analyst analogs.similar_move). */
export const APART_DAYS = 20;

const capitalise = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
const horizonsOf = (o: Outcomes) => Object.keys(o).sort((a, b) => Number(a) - Number(b));
const after = (h: string) => `after ${num(Number(h), 0)} trading ${h === "1" ? "day" : "days"}`;

/**
 * Past days that matched a plain rule, and what the subject did next, beside
 * every ordinary day. On a volume card the rule is about price: it appears
 * only when the price also moved hard, so the heading says so.
 *
 * With fewer than ten past cases a range invites over-reading, so none is
 * drawn: the cases are shown one by one when the pack carries their returns,
 * and otherwise as dates with a plain count of how many rose.
 */
export function SimilarTrigger({
  trigger, subject, check, headingId, context = false, flagMeasures, marked,
}: {
  trigger: Trigger;
  subject: string;
  check: string;
  headingId: string;
  /** The rule matches today's move, but the card flagged something else. */
  context?: boolean;
  flagMeasures?: string;
  /** How many matching days the card's long chart marks: every one of them, where this block counts only those well apart. */
  marked?: number;
}) {
  const dates = [...trigger.dates].sort();
  const cases = trigger.n_matches ?? Math.max(casesOf(trigger.outcomes), dates.length);
  const listed = dates.length;
  const complete = listed === cases;
  const last = dates[listed - 1];
  const first = trigger.first_date ?? (complete ? dates[0] : undefined);
  const small = cases < SMALL_N;
  const horizons = horizonsOf(trigger.outcomes);
  // Two true counts of one rule: the chart marks every matching day, this block counts those well apart.
  const since = first ? ` since ${first.slice(0, 4)}` : "";
  const day = (n: number) => (n === 1 ? "day" : "days");
  const latest = !last ? "" : cases === 1 ? `, on ${mediumDate(last)}` : `, the latest of them on ${mediumDate(last)}`;
  const leftOut = `day less than ${APART_DAYS} trading days after one already counted is left out, because days that close together are not separate cases.`;
  const rule = `${capitalise(trigger.rule)}:`;
  const counted =
    marked !== undefined && marked > cases
      ? `${rule} ${num(marked, 0)} past days${since}. ${num(cases, 0)} ${cases === 1 ? "is" : "are"} counted here${latest}: a ${leftOut}`
      : marked === cases
        ? `${rule} ${num(cases, 0)} past ${day(cases)}${since}${latest.replace("the latest of them", "the latest")}.`
        : `${rule} ${num(cases, 0)} past ${day(cases)} counted${since}${latest}. A ${leftOut}`;
  // The sentence on all days leaves out a horizon without its figure.
  const compared = horizons.filter((h) => Number.isFinite(trigger.outcomes[h]!.ordinary.share_up));

  const dateList = (
    <ul className="date-list">
      {dates.map((dt) => <li key={dt}><time dateTime={dt}>{mediumDate(dt)}</time></li>)}
    </ul>
  );

  return (
    <section className="evidence" aria-labelledby={headingId} data-testid="similar-trigger">
      <h3 id={headingId}>
        {check === "volume"
          ? `What usually followed days the price also moved sharply${context ? ", for context" : ""}`
          : context ? "What usually followed days with a move like this day’s, for context" : "What usually followed days like this"}
      </h3>
      {context && (
        <p className="evidence__context" data-testid="trigger-context">
          {flagMeasures ? <>What was flagged: {flagMeasures}. </> : null}These past days match this day’s one-day move,
          which is not what was flagged.
        </p>
      )}
      <p data-testid="trigger-count">{counted}</p>

      {small ? (
        <>
          <p className="small-n" data-testid="small-n">
            Only {num(cases, 0)} past {cases === 1 ? "case" : "cases"}. <Term id="too-few">Too few</Term> to lean on, so no range is drawn.
          </p>
          {trigger.cases && trigger.cases.length > 0 ? (
            <>
              <p>What {subject} did next, case by case:</p>
              <ul className="cases" data-testid="trigger-cases">
                {[...trigger.cases].sort((a, b) => a.date.localeCompare(b.date)).map((c) => (
                  <li key={c.date}>
                    <time dateTime={c.date} className="cases__date">{mediumDate(c.date)}</time>
                    <span className="cases__returns">
                      {horizons.map((h) => (
                        <span key={h}>
                          <span className="cases__h"><span className="visually-hidden">after </span>{num(Number(h), 0)} {h === "1" ? "day" : "days"}</span>{" "}
                          <span className="num">{pct(c.returns[h] ?? null)}</span>
                        </span>
                      ))}
                    </span>
                  </li>
                ))}
              </ul>
              {trigger.cases.some((c) => horizons.some((h) => c.returns[h] === null || c.returns[h] === undefined)) && (
                <p className="footnote">n/a: that many trading days had not yet passed.</p>
              )}
              {compared.length > 0 && (
                <p className="footnote" data-testid="trigger-all-days">
                  For comparison, all days rose{" "}
                  {compared.map((h, i) => {
                    const o = trigger.outcomes[h]!.ordinary;
                    const sep = i === 0 ? "" : i === compared.length - 1 ? " and " : ", ";
                    return <span key={h}>{sep}{pct(o.share_up, { digits: 0, sign: false })} of the time after {num(Number(h), 0)} {h === "1" ? "day" : "days"}</span>;
                  })}.
                </p>
              )}
            </>
          ) : (
            <>
              <p>{complete ? `The ${num(listed, 0)} past ${listed === 1 ? "day" : "days"}:` : `The latest ${num(listed, 0)} counted:`}</p>
              {dateList}
              <p>What {subject} did next:</p>
              <ul className="plain-list" data-testid="trigger-counts">
                {horizons.map((h) => {
                  const { analogs, ordinary } = trigger.outcomes[h]!;
                  return (
                    <li key={h}>
                      {capitalise(after(h))}: {roseOn(analogs.share_up, analogs.n)}. All days: {roseOn(ordinary.share_up, ordinary.n)}.
                    </li>
                  );
                })}
              </ul>
            </>
          )}
        </>
      ) : (
        <>
          <p>What {subject} did next, compared with all days:</p>
          <RangeRows outcomes={trigger.outcomes} analogsLabel="Days like this" />
          {listed > 0 && (
            <details className="more">
              <summary>
                {complete ? `Show the ${num(listed, 0)} days` : `Show the latest ${num(listed, 0)} counted`}
              </summary>
              {dateList}
            </details>
          )}
        </>
      )}
    </section>
  );
}
