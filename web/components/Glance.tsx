import type { GlanceRow, MacroGlance } from "@/lib/types";
import { asExtremeCell, asExtremeNote, bp, commonHistory, delta, level, num, pct, z } from "@/lib/format";

const YIELDS = [["y2", "2-year"], ["y10", "10-year"], ["y30", "30-year"]] as const;

export function Glance({ rows, macro, date }: { rows: GlanceRow[]; macro: MacroGlance; date: string }) {
  const h = commonHistory(rows);
  return (
    // One name, said once: a heading (so heading navigation finds the table),
    // with the scroll region and the table labelled by it. The section itself
    // stays unnamed, or a screen reader would hear "The day at a glance" twice
    // as a region before reaching the table.
    <section className="section">
      <h2 id="glance-title">The day at a glance</h2>
      <div className="table-scroll" role="region" aria-labelledby="glance-title" tabIndex={0} data-fit>
        <table aria-labelledby="glance-title">
          <thead>
            <tr>
              <th scope="col">Ticker</th>
              <th scope="col" className="n">Return</th>
              <th scope="col" className="n">Robust z</th>
              <th scope="col" className="n">Days as extreme</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((g) => (
              <tr key={g.ticker}>
                <th scope="row">{g.ticker}</th>
                <td className="n">{pct(g.return)}</td>
                <td className="n">{z(g.z)}</td>
                <td className="n">{asExtremeCell(g, h.n)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="footnote">{asExtremeNote(h.n, h.since)} The sign shows the direction.</p>
      <dl className="macro" aria-label="Volatility and Treasury yields">
        {macro.vix !== undefined && (
          <div>
            <dt>VIX</dt>
            <dd className="num">{num(macro.vix)} ({delta(macro.vix_change)})</dd>
          </div>
        )}
        {YIELDS.map(([k, label]) => {
          const v = macro[k];
          if (v === undefined) return null;
          const asOf = macro[`${k}_as_of` as const];
          return (
            <div key={k}>
              <dt>{label}</dt>
              <dd className="num">
                {level(v)} ({bp(macro[`${k}_change_bp` as const])})
                {asOf && asOf !== date ? <> as of {asOf}</> : null}
              </dd>
            </div>
          );
        })}
      </dl>
    </section>
  );
}
