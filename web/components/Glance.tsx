import type { GlanceRow, MacroGlance } from "@/lib/types";
import { asExtremeCell, asExtremeNote, bp, commonHistory, delta, level, num, pct, z } from "@/lib/format";
import { ScrollBox } from "@/components/ScrollBox";
import { FundLink } from "@/components/FundLink";
import { curveNoteText } from "@/lib/provenance";
import { section, type Section } from "./Ctx";
import { Term } from "@/components/Term";
import { countedSpans, spansOf } from "@/lib/spans";

const YIELDS = [["y2", "2-year", "DGS2"], ["y10", "10-year", "DGS10"], ["y30", "30-year", null]] as const;

/** The day at a glance: every fund's move, the VIX and yields, and how robust z is counted. */
export function Glance({ rows, macro, date, funds = new Set(), rowOf = () => undefined }: {
  rows: GlanceRow[]; macro: MacroGlance; date: string; funds?: ReadonlySet<string>;
  /** The pack's Markets today row by id: the same change, with the pack's words where it covers over one session. */
  rowOf?: (id: string) => unknown;
}): Section {
  const spans = (id: string | null) => {
    // The 30-year yield has no row of its own: the pack counts its change's sessions beside the yield.
    const said = id ? spansOf(rowOf(id))?.change : countedSpans(macro.y30_spans);
    return said ? <span className="macro__spans" data-testid="macro-spans">{said}</span> : null;
  };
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
              <th scope="col" className="n"><Term id="days-as-extreme">Days as extreme</Term></th>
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
      {/* Its meaning is the glossary's; here, only how a usual daily swing is measured. */}
      <p className="footnote" data-testid="robust-z-note">
        <Term id="robust-z">Robust z</Term> is counted from the median day, in usual daily swings. A usual daily swing
        is a robust standard deviation: about two days in three stay within it.
      </p>
      <dl className="macro" aria-label="Volatility and Treasury yields">
        {macro.vix !== undefined && (
          <div>
            <dt>VIX</dt>
            <dd className="num">{num(macro.vix)} ({delta(macro.vix_change)}){spans("VIX")}</dd>
          </div>
        )}
        {YIELDS.map(([k, label, id]) => {
          const v = macro[k];
          if (v === undefined) return null;
          const asOf = macro[`${k}_as_of` as const];
          return (
            <div key={k}>
              <dt>{label}</dt>
              <dd className="num">
                {level(v)} ({bp(macro[`${k}_change_bp` as const])})
                {asOf && asOf !== date ? <> as of {asOf}</> : null}
                {spans(id)}
              </dd>
            </div>
          );
        })}
      </dl>
      {curveNoteText(macro) && <p className="quiet-line" data-testid="curve-note">{curveNoteText(macro)}</p>}
    </>
  ));
}
