import type { GlanceRow, MacroGlance } from "@/lib/types";
import { bp, delta, level, num, pct, share, z } from "@/lib/format";

const YIELDS = [["y2", "2-year"], ["y10", "10-year"], ["y30", "30-year"]] as const;

export function Glance({ rows, macro, date }: { rows: GlanceRow[]; macro: MacroGlance; date: string }) {
  return (
    <section className="section" aria-labelledby="glance-title">
      <div className="table-scroll" role="region" aria-labelledby="glance-title" tabIndex={0} data-fit>
        <table>
          <caption id="glance-title">The day at a glance</caption>
          <thead>
            <tr>
              <th scope="col">Ticker</th>
              <th scope="col" className="n">Return</th>
              <th scope="col" className="n">Robust z</th>
              <th scope="col" className="n">
                Bigger than<span className="visually-hidden"> this share of past days</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {rows.map((g) => (
              <tr key={g.ticker}>
                <th scope="row">{g.ticker}</th>
                <td className="n">{pct(g.return)}</td>
                <td className="n">{z(g.z)}</td>
                <td className="n">{share(g.percentile)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="footnote">
        “Bigger than” is the share of past days with a smaller move, up or down. The sign shows the direction.
      </p>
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
