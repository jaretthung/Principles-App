import type { GlanceRow, MacroGlance } from "@/lib/types";
import { bp, delta, level, num, pct } from "@/lib/format";

/** The funds a reader checks first, in this order, with a plain name. */
const FUNDS: [string, string][] = [["SPY", "S&P 500"], ["QQQ", "Nasdaq 100"], ["SOXX", "Chip stocks"]];

/**
 * The day's headline numbers in one strip: the broad market, tech, chips,
 * the 10-year yield and the VIX. Only what the pack has is shown; the full
 * table stays in "The day at a glance".
 */
export function KeyNumbers({ rows, macro, date }: { rows: GlanceRow[]; macro: MacroGlance; date: string }) {
  const items: { key: string; name: string; tag?: string; value: string; change?: string; note?: string }[] = [];
  for (const [ticker, name] of FUNDS) {
    const r = rows.find((g) => g.ticker === ticker);
    if (r && Number.isFinite(r.return)) items.push({ key: ticker, name, tag: ticker, value: pct(r.return) });
  }
  if (macro.y10 !== undefined) {
    items.push({
      key: "y10", name: "10-year yield", value: level(macro.y10),
      change: macro.y10_change_bp !== undefined ? bp(macro.y10_change_bp) : undefined,
      note: macro.y10_as_of && macro.y10_as_of !== date ? `as of ${macro.y10_as_of}` : undefined,
    });
  }
  if (macro.vix !== undefined) {
    items.push({
      key: "vix", name: "VIX", value: num(macro.vix),
      change: macro.vix_change !== undefined ? delta(macro.vix_change) : undefined,
    });
  }
  if (items.length === 0) return null;
  return (
    <section className="keynums" aria-labelledby="keynums-title" data-testid="key-numbers">
      <h2 id="keynums-title" className="visually-hidden">Key numbers</h2>
      <dl>
        {items.map((it) => (
          <div key={it.key} data-key={it.key}>
            <dt>
              {it.name}
              {it.tag && <span className="keynums__tag"> {it.tag}</span>}
            </dt>
            <dd>
              <span className="keynums__value">{it.value}</span>
              {it.change && <span className="keynums__change"> {it.change}</span>}
              {it.note && <span className="keynums__note"> {it.note}</span>}
            </dd>
          </div>
        ))}
      </dl>
    </section>
  );
}
