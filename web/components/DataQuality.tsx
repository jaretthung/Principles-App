import type { DataQualityRow } from "@/lib/types";
import { pct } from "@/lib/format";
import { named } from "@/lib/provenance";

/**
 * The suspicious-move screen's reasons, by the key the analyst stores (stats/quality.py REASON_PHRASES): the part each
 * writes, matched whole, and the page's words for it. Only the screen joins reasons, its parts with "; ".
 */
export const SCREEN: Readonly<Record<string, { part: RegExp; words: string }>> = {
  suspect_move_size: { part: /^move beyond \d+% for an? [a-z_]+$/, words: "a bigger one-day move than the checks accept without a second source" },
  suspect_split_ratio: { part: /^price ratio matches a common split$/, words: "a move the size a stock split would make, so the price may not be adjusted for one" },
  suspect_stale_volume: { part: /^stale price with zero volume$/, words: "the same price as the day before, with no trades recorded" },
};
/**
 * Every other reason, by its key: the phrase its stored sentence begins with, and words true of every case the key
 * covers (a payout is held for a dozen reasons; a re-fetch can fail with the history fetched). Null where the group's
 * own lead has said it already.
 */
export const HOLDS: Readonly<Record<string, { begins: string; words: string | null }>> = {
  no_close: { begins: "no close today", words: null },
  refetch_failed: { begins: "history not re-fetched after a split or dividend", words: "it had a split or dividend, and its price history has not been brought into line with it yet" },
  held_back_by_saving_run: { begins: "held back by the run that saved the day", words: "held back when this day was saved; no reason was recorded" },
  payout_not_applied: { begins: "payout not applied", words: "how a dividend or split belongs in its price history is not settled yet" },
  payout_not_confirmed: { begins: "payout not confirmed", words: "a dividend is listed for it, but its price history does not confirm it yet" },
  close_not_confirmed: { begins: "close not confirmed", words: "a later read of its price history gave a different close from the one stored, for this day or the trading day before; which is right is not confirmed yet" },
};

/**
 * Which of the two lists the row's keys are from, when they account for its stored sentence; else null, and the
 * sentence is shown as stored. The analyst gives a sentence with one known part and one new part the known key alone,
 * so by the keys alone the page would drop the new part, and could show a figure it should not.
 * A row stored before 2026-12-05 has no keys field: there no close, by its beginning, and the screen's reasons, by the
 * same whole parts, are read from the sentence. No other reason is, so the rest of those rows are shown as stored.
 */
function known(r: DataQualityRow): { from: "screen" | "holds"; keys: string[] } | null {
  const reason = typeof r.reason === "string" ? r.reason : "";
  const parts = reason.split("; ");
  const read = () => reason.startsWith(HOLDS.no_close!.begins) ? ["no_close"] : parts.map((p) => Object.keys(SCREEN).find((k) => SCREEN[k]!.part.test(p)) ?? "");
  const keys = r.reason_keys === undefined ? read() : Array.isArray(r.reason_keys) ? r.reason_keys : [];
  const [only] = keys;
  if (keys.length === 1 && Object.hasOwn(HOLDS, only!)) return reason.startsWith(HOLDS[only!]!.begins) ? { from: "holds", keys } : null;
  const screen = keys.length === parts.length && keys.every((k, i) => Object.hasOwn(SCREEN, k) && SCREEN[k]!.part.test(parts[i]!));
  return screen ? { from: "screen", keys } : null;
}

/** The page's words for the row, or its stored sentence, whole. */
function holdText(r: DataQualityRow): string | null {
  const k = known(r);
  if (!k) return r.reason;
  return k.from === "holds" ? HOLDS[k.keys[0]!]!.words : k.keys.map((key) => SCREEN[key]!.words).join("; and ");
}

/**
 * Moves held back from the checks, shown above the cards because they change what the cards mean.
 * Three groups share the box, each with its own lead, so a lead never contradicts the reason beside it:
 *  - no close: no close came that evening. Keyed on the reason, not on `return: null`: a day re-analysed after the
 *    close arrived later keeps the reason with a number. The row names the stock and shows no figure either way;
 *  - a suspect move: a number, and every part of the reason is one the suspicious-move screen writes, so the figure is
 *    shown;
 *  - anything else: left out for another reason (a price on the wrong basis, or a reason this page does not know),
 *    shown with its reason and no figure, since a figure on a wrong price basis is not a move to show. A reason the
 *    analyst adds or rewords lands here, in the stored words: the safe failure.
 */
export function DataQuality({ rows, names }: { rows: DataQualityRow[]; names?: Record<string, unknown> | null }) {
  if (!rows.length) return null;
  const missing = rows.filter((r) => known(r)?.keys[0] === "no_close");
  const suspect = rows.filter((r) => typeof r.return === "number" && known(r)?.from === "screen");
  const other = rows.filter((r) => !missing.includes(r) && !suspect.includes(r));
  const item = (r: DataQualityRow) => {
    const why = holdText(r);
    return (
      <li key={r.ticker}>
        {named(r.ticker, names)}
        {why && <>: <span className="dq__reason">{why}</span></>}
      </li>
    );
  };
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
                <span className="num">{r.ticker} {pct(r.return)}</span>: {holdText(r)}
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}
