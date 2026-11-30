import type { DataQualityRow } from "@/lib/types";
import { pct } from "@/lib/format";

/** Moves held back from the checks. Shown above the cards because they change what the cards mean. */
export function DataQuality({ rows }: { rows: DataQualityRow[] }) {
  if (!rows.length) return null;
  return (
    <section className="notice" aria-labelledby="dq-title" data-testid="data-quality">
      <h2 id="dq-title">Held back until the data is confirmed</h2>
      <p>
        {rows.length === 1 ? "This move looks" : "These moves look"} like a data error, so the checks
        skipped {rows.length === 1 ? "it" : "them"}. The cards below do not include {rows.length === 1 ? "it" : "them"}.
      </p>
      <ul>
        {rows.map((r) => (
          <li key={r.ticker}>
            <span className="num">{r.ticker} {pct(r.return)}</span>: {r.reason}
          </li>
        ))}
      </ul>
    </section>
  );
}
