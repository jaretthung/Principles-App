import type { DataQualityRow } from "@/lib/types";
import { pct } from "@/lib/format";
import { named } from "@/lib/provenance";

/**
 * Moves held back from the checks, shown above the cards because they change what the cards mean.
 * Two different reasons share the box, and each gets its own lead:
 *  - no close: the provider had not sent a closing price when the run saved the day, so there was
 *    no move at all (the pack stores `return: null`); the row names the stock and shows no figure;
 *  - a suspect move: a close arrived but the move looks like a data error, so the figure is shown.
 * No new read: both come from the pack's data_quality rows as stored.
 */
export function DataQuality({ rows, names }: { rows: DataQualityRow[]; names?: Record<string, unknown> | null }) {
  if (!rows.length) return null;
  // A move needs a close: no number (null, as stored) means the close never came.
  const missing = rows.filter((r) => typeof r.return !== "number");
  const suspect = rows.filter((r) => typeof r.return === "number");
  return (
    <section className="notice" aria-labelledby="dq-title" data-testid="data-quality">
      <h2 id="dq-title">Held back until the data is confirmed</h2>
      {missing.length > 0 && (
        <div className="dq__group" data-testid="dq-missing">
          <p>
            {missing.length === 1
              ? "No closing price had arrived from the data provider when the evening run saved this day. Its close is added on the next run; this day’s cards and checks do not include it."
              : "No closing prices had arrived from the data provider when the evening run saved this day. Their closes are added on the next run; this day’s cards and checks do not include them."}
          </p>
          <ul>
            {missing.map((r) => (
              <li key={r.ticker}>
                {named(r.ticker, names)}
                {r.reason && <>: <span className="dq__reason">{r.reason}</span></>}
              </li>
            ))}
          </ul>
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
