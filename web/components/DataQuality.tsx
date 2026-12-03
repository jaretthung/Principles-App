import type { DataQualityRow } from "@/lib/types";
import { pct } from "@/lib/format";
import { named } from "@/lib/provenance";

/**
 * Moves held back from the checks, shown above the cards because they change what the cards mean.
 * Three groups share the box, each with its own lead, so a lead never contradicts the reason beside it:
 *  - no close: no number stored (`return: null`) and the run's reason says no close came today; the row
 *    names the stock and shows no figure;
 *  - any other row with no number: left out for a reason this page does not recognise (if the analyst ever
 *    rewords the no-close reason, those rows land here, which is the safe failure); the reason is the text;
 *  - a suspect move: a close arrived but the move looks like a data error, so the figure is shown.
 * No new read: all three come from the pack's data_quality rows as stored.
 */
export const NO_CLOSE_PREFIX = "no close today";

export function DataQuality({ rows, names }: { rows: DataQualityRow[]; names?: Record<string, unknown> | null }) {
  if (!rows.length) return null;
  const noNumber = rows.filter((r) => typeof r.return !== "number");
  const missing = noNumber.filter((r) => typeof r.reason === "string" && r.reason.startsWith(NO_CLOSE_PREFIX));
  const other = noNumber.filter((r) => !missing.includes(r));
  const suspect = rows.filter((r) => typeof r.return === "number");
  const item = (r: DataQualityRow) => (
    <li key={r.ticker}>
      {named(r.ticker, names)}
      {r.reason && <>: <span className="dq__reason">{r.reason}</span></>}
    </li>
  );
  return (
    <section className="notice" aria-labelledby="dq-title" data-testid="data-quality">
      <h2 id="dq-title">Held back until the data is confirmed</h2>
      {missing.length > 0 && (
        <div className="dq__group" data-testid="dq-missing">
          <p>
            {missing.length === 1
              ? "No closing price had arrived from the data provider when the evening run saved this day. The next run asks the provider for it again. This day’s cards and checks do not include it either way."
              : "No closing prices had arrived from the data provider when the evening run saved this day. The next run asks the provider for them again. This day’s cards and checks do not include them either way."}
          </p>
          <ul>{missing.map(item)}</ul>
        </div>
      )}
      {other.length > 0 && (
        <div className="dq__group" data-testid="dq-other">
          <p>{other.length === 1 ? "This name was left out of this day’s checks." : "These names were left out of this day’s checks."}</p>
          <ul>{other.map(item)}</ul>
        </div>
      )}
      {suspect.length > 0 && (
        <div className="dq__group" data-testid="dq-suspect">
          <p>
            {suspect.length === 1 ? "This move looks" : "These moves look"} like a data error, so the checks
            skipped {suspect.length === 1 ? "it" : "them"}. The cards below do not include {suspect.length === 1 ? "it" : "them"}.
          </p>
          <ul>
            {suspect.map((r) => (
              <li key={r.ticker}>
                <span className="num">{r.ticker} {pct(r.return)}</span>: {r.reason}
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}
