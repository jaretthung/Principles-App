import type { DataQualityRow } from "@/lib/types";
import { pct } from "@/lib/format";
import { named } from "@/lib/provenance";

/**
 * Moves held back from the checks, shown above the cards because they change what the cards mean.
 * Three groups share the box, each with its own lead, so a lead never contradicts the reason beside it:
 *  - no close: the run's reason says no close came today (analyst jobs.NO_CLOSE). Keyed on the reason, not
 *    on `return: null`: a day re-analysed after the close arrived later keeps the reason with a number. The
 *    row names the stock and shows no figure either way;
 *  - a suspect move: a number, and every part of the reason is one the suspicious-move screen writes
 *    (analyst stats/quality.py suspect_moves, parts joined with "; "), so the figure is shown;
 *  - anything else: left out for another reason (a failed split re-fetch, a price-basis reason, a reason
 *    this page does not recognise), shown with its reason and no figure, since a figure on a wrong price
 *    basis is not a move to show. If the analyst ever rewords a reason, its rows land here: the safe failure.
 * No new read: all three come from the pack's data_quality rows as stored.
 */
export const NO_CLOSE_PREFIX = "no close today";
/** The parts of a reason the suspicious-move screen writes (stats/quality.py), each matched whole. */
const SCREEN_PARTS = [/^move beyond \d+% for an? [a-z_]+$/, /^price ratio matches a common split$/, /^stale price with zero volume$/];
export const isScreenReason = (reason: unknown): boolean =>
  typeof reason === "string" && reason.split("; ").every((part) => SCREEN_PARTS.some((re) => re.test(part)));

export function DataQuality({ rows, names }: { rows: DataQualityRow[]; names?: Record<string, unknown> | null }) {
  if (!rows.length) return null;
  const missing = rows.filter((r) => typeof r.reason === "string" && r.reason.startsWith(NO_CLOSE_PREFIX));
  const suspect = rows.filter((r) => !missing.includes(r) && typeof r.return === "number" && isScreenReason(r.reason));
  const other = rows.filter((r) => !missing.includes(r) && !suspect.includes(r));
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
