import type { GlanceRow, MacroGlance } from "@/lib/types";
import { asExtremeCell, asExtremeNote, bp, commonHistory, delta, level, num, pct, z } from "@/lib/format";
import { ScrollBox } from "@/components/ScrollBox";
import { FundLink } from "@/components/FundLink";
import { curveNoteText } from "@/lib/provenance";
import { section, type Section } from "./Ctx";

const YIELDS = [["y2", "2-year"], ["y10", "10-year"], ["y30", "30-year"]] as const;

/** The id of the one definition of "robust z"; cards link to it. */
export const ROBUST_Z_ID = "robust-z";

/** The day at a glance: every fund's move, the VIX and yields, and the one definition of robust z. */
export function Glance({ rows, macro, date, funds = new Set() }: {
  rows: GlanceRow[]; macro: MacroGlance; date: string; funds?: ReadonlySet<string>;
}): Section {
  const h = commonHistory(rows);
  const spy = rows.find((r) => r.ticker === "SPY");
  const hint = [
    spy ? `SPY ${pct(spy.return)}` : null,
    `${num(rows.length, 0)} ${rows.length === 1 ? "fund" : "funds"}`,
    macro.vix !== undefined ? "VIX and Treasury yields" : null,
  ].filter(Boolean).join(", ");
  // Named once, by the panel's heading (id "glance-title"): the scroll region
  // and the table are labelled by it, not named again.
  return section("glance", "The day at a glance", hint, (
    <>
      <ScrollBox labelledBy="glance-title" fit>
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
                <th scope="row"><FundLink ticker={g.ticker} funds={funds} from={date}>{g.ticker}</FundLink></th>
                <td className="n">{pct(g.return)}</td>
                <td className="n">{z(g.z)}</td>
                <td className="n">{asExtremeCell(g, h.n)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </ScrollBox>
      <p className="footnote">{asExtremeNote(h.n, h.since)} The sign shows the direction.</p>
      {/* The one definition; each card's "Robust z" links here. */}
      <p className="footnote" id={ROBUST_Z_ID}>
        Robust z: how far the day’s move was from its median day, counted in usual daily swings. A usual daily
        swing is a robust standard deviation: about two days in three stay within it. Unlike an ordinary z, one
        freak day in the past does not distort it.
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
      {curveNoteText(macro) && <p className="quiet-line" data-testid="curve-note">{curveNoteText(macro)}</p>}
    </>
  ));
}
