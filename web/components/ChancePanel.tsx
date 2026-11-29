import type { Chance } from "@/lib/types";
import { flagsVsChance, num } from "@/lib/format";
import { CHECK_LABELS } from "@/lib/describe";
import { VERDICT, aboutExpected } from "@/lib/verdict";
import { ScrollBox } from "@/components/ScrollBox";

/**
 * The day against chance, shown first on every day page.
 *
 * Every test the engine ran is one cell, so the picture is a count from zero:
 * filled cells are flags, outlined cells are how many chance alone would flag.
 * The numbers are printed beside it, so the grid itself is hidden from screen readers.
 */
export function ChancePanel({ chance }: { chance: Chance }) {
  const { tests, flags, expected, verdict } = chance;
  const chanceCells = Math.max(0, Math.round(expected));
  const cells = Array.from({ length: tests }, (_, i) => {
    const cls = [i < flags ? "on" : "", i < chanceCells ? "chance-cell" : ""].filter(Boolean).join(" ");
    return <span key={i} className={cls || undefined} />;
  });

  return (
    <section className="chance" aria-labelledby="chance-title">
      <h2 id="chance-title" className="chance-headline">
        {num(flags, 0)} {flags === 1 ? "flag" : "flags"} today, {aboutExpected(expected)} expected by chance
      </h2>
      <p className="chance-sub">
        That is {flagsVsChance(flags, expected)}, across {num(tests, 0)} tests.
      </p>

      <div className="test-grid" aria-hidden="true" data-testid="test-grid">
        {cells}
      </div>
      <ul className="grid-legend" aria-hidden="true">
        <li><span className="swatch on" /> Flagged ({num(flags, 0)})</li>
        <li><span className="swatch chance-cell" /> Chance alone would flag {aboutExpected(expected)}</li>
        <li><span className="swatch" /> Not flagged ({num(tests - flags, 0)})</li>
      </ul>

      <p className="chance-meaning" data-testid="verdict-meaning">
        <strong>{VERDICT[verdict].label}.</strong> {VERDICT[verdict].meaning}
      </p>

      <details className="by-check">
        <summary>Tests and flags by check</summary>
        <ScrollBox label="Tests and flags by check">
          <table>
            <caption className="visually-hidden">Tests, flags and flags expected by chance, for each check</caption>
            <thead>
              <tr>
                <th scope="col">Check</th>
                <th scope="col" className="n">Tests</th>
                <th scope="col" className="n">Flags</th>
                <th scope="col" className="n">Expected by chance</th>
              </tr>
            </thead>
            <tbody>
              {Object.entries(chance.by_check).map(([key, c]) => (
                <tr key={key}>
                  <th scope="row">{CHECK_LABELS[key] ?? key}</th>
                  <td className="n">{num(c.tests, 0)}</td>
                  <td className="n">{num(c.flags, 0)}</td>
                  <td className="n">{num(c.expected, 1)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </ScrollBox>
      </details>
    </section>
  );
}
