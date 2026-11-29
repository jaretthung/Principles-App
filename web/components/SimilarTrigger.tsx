import type { Outcomes, SimilarTrigger as Trigger } from "@/lib/types";
import { mediumDate, num, pct, roseOn } from "@/lib/format";
import { RangeRows, SMALL_N, casesOf } from "./RangeRows";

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
  trigger, subject, check, headingId, context = false, flagMeasures,
}: {
  trigger: Trigger;
  subject: string;
  check: string;
  headingId: string;
  /** The rule matches today's move, but the card flagged something else. */
  context?: boolean;
  flagMeasures?: string;
}) {
  const dates = [...trigger.dates].sort();
  const cases = Math.max(casesOf(trigger.outcomes), dates.length);
  const listed = dates.length;
  const complete = listed === cases;
  const last = dates[listed - 1];
  const small = cases < SMALL_N;
  const horizons = horizonsOf(trigger.outcomes);

  const dateList = (
    <ul className="date-list">
      {dates.map((dt) => <li key={dt}><time dateTime={dt}>{mediumDate(dt)}</time></li>)}
    </ul>
  );

  return (
    <section className="evidence" aria-labelledby={headingId} data-testid="similar-trigger">
      <h4 id={headingId}>
        {check === "volume"
          ? `The price also moved sharply${context ? ", for context" : ""}`
          : context ? "Past days with a move like today’s, for context" : "Past days like this"}
      </h4>
      {context && (
        <p className="evidence__context" data-testid="trigger-context">
          {flagMeasures ? <>What was flagged: {flagMeasures}. </> : null}These past days match today’s one-day move,
          which is not what was flagged.
        </p>
      )}
      <p>
        {capitalise(trigger.rule)}: {num(cases, 0)} past {cases === 1 ? "day" : "days"}
        {complete && dates[0] ? <> since {dates[0].slice(0, 4)}</> : null}
        {last ? <>, most recent {mediumDate(last)}</> : null}.
      </p>

      {small ? (
        <>
          <p className="small-n" data-testid="small-n">
            Only {num(cases, 0)} past {cases === 1 ? "case" : "cases"}. Too few to lean on, so no range is drawn.
          </p>
          {trigger.cases && trigger.cases.length > 0 ? (
            <>
              <p>What {subject} did next, case by case:</p>
              <ul className="cases" data-testid="trigger-cases">
                {[...trigger.cases].sort((a, b) => a.date.localeCompare(b.date)).map((c) => (
                  <li key={c.date}>
                    <time dateTime={c.date}>{mediumDate(c.date)}</time>:{" "}
                    {horizons.map((h, i) => (
                      <span key={h}>{i > 0 ? ", " : ""}{after(h)} {pct(c.returns[h] ?? null)}</span>
                    ))}.
                  </li>
                ))}
              </ul>
            </>
          ) : (
            <>
              <p>{complete ? `The ${num(listed, 0)} past ${listed === 1 ? "day" : "days"}:` : `The ${num(listed, 0)} most recent:`}</p>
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
                {complete ? `Show the ${num(listed, 0)} days` : `Show the ${num(listed, 0)} most recent days`}
              </summary>
              {dateList}
            </details>
          )}
        </>
      )}
    </section>
  );
}
