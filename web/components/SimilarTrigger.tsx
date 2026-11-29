import type { SimilarTrigger as Trigger } from "@/lib/types";
import { mediumDate, num } from "@/lib/format";
import { RangeRows, SMALL_N, casesOf } from "./RangeRows";

const capitalise = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/**
 * Past days that matched a plain rule, and what the subject did next, beside
 * every ordinary day. On a volume card the rule is about price: it appears
 * only when the price also moved hard, so the heading says so.
 */
export function SimilarTrigger({
  trigger, subject, check, headingId,
}: { trigger: Trigger; subject: string; check: string; headingId: string }) {
  const dates = [...trigger.dates].sort();
  const n = dates.length;
  const cases = casesOf(trigger.outcomes);
  const first = dates[0];
  const last = dates[n - 1];

  return (
    <section className="evidence" aria-labelledby={headingId} data-testid="similar-trigger">
      <h4 id={headingId}>{check === "volume" ? "The price also moved sharply" : "Past days like this"}</h4>
      <p>
        {capitalise(trigger.rule)}: {num(n, 0)} {n === 1 ? "day" : "days"}
        {first ? <> since {first.slice(0, 4)}</> : null}
        {last ? <>, most recent {mediumDate(last)}</> : null}.
      </p>
      {cases < SMALL_N && (
        <p className="small-n" data-testid="small-n">
          Only {num(cases, 0)} past {cases === 1 ? "case" : "cases"}. Too few to lean on.
        </p>
      )}
      <p>What {subject} did next, compared with all days:</p>
      <RangeRows outcomes={trigger.outcomes} analogsLabel="Days like this" />
      {n > 0 && (
        <details className="more">
          <summary>Show the {num(n, 0)} {n === 1 ? "day" : "days"}</summary>
          <ul className="date-list">
            {dates.map((dt) => <li key={dt}><time dateTime={dt}>{mediumDate(dt)}</time></li>)}
          </ul>
        </details>
      )}
    </section>
  );
}
