import type { Chance, NewsCoverage } from "@/lib/types";
import { ProvisionalMark } from "@/components/NewsCoverage";
import { flagsVsChance, num } from "@/lib/format";
import { CHECK_LABELS } from "@/lib/describe";
import { VERDICT, aboutExpected } from "@/lib/verdict";
import { ScrollBox } from "@/components/ScrollBox";
import { capFirst } from "@/lib/events";

/**
 * The day against chance. The count, the comparison and the verdict are
 * always in view; the picture of every test and the table by check open on
 * request.
 *
 * Every test the engine ran is one cell, so the picture is a count from zero:
 * filled cells are flags, outlined cells are how many chance alone would flag.
 * The numbers are printed beside it, so the grid itself is hidden from screen readers.
 */
export function ChancePanel({ chance, hasCards = false, news }: { chance: Chance; hasCards?: boolean; news?: NewsCoverage | null }) {
  const { tests, flags, expected, verdict } = chance;
  const chanceCells = Math.max(0, Math.round(expected));
  const cells = Array.from({ length: tests }, (_, i) => {
    const cls = [i < flags ? "on" : "", i < chanceCells ? "chance-cell" : ""].filter(Boolean).join(" ");
    return <span key={i} className={cls || undefined} />;
  });

  return (
    <section className="chance" id="chance" aria-labelledby="chance-title">
      {/* The count is said once, in the day's head line, which links here. */}
      <h2 id="chance-title" className="chance-headline">Against chance</h2>
      <p className="chance-sub">
        {flagsVsChance(flags, expected) ? `${capFirst(flagsVsChance(flags, expected))}, across ${num(tests, 0)} tests.` : `Across ${num(tests, 0)} tests.`}
      </p>

      <p className="chance-meaning" data-testid="verdict-meaning">
        <strong>{VERDICT[verdict].label}.</strong> {VERDICT[verdict].meaning}
      </p>

      {verdict === "quiet" && hasCards && (
        // Said once, here, rather than on every card.
        <p className="chance-caveat" data-testid="chance-caveat">
          With {num(tests, 0)} tests a day, a few moves this rare turn up by chance alone.
        </p>
      )}

      <details className="by-check" data-testid="chance-detail">
        <summary>See all {num(tests, 0)} tests, and the count by check</summary>
        <div className="test-grid" aria-hidden="true" data-testid="test-grid">
          {cells}
        </div>
        <ul className="grid-legend" aria-hidden="true">
          <li><span className="swatch on" /> Flagged ({num(flags, 0)})</li>
          <li><span className="swatch chance-cell" /> Chance alone would flag {aboutExpected(expected)}</li>
          <li><span className="swatch" /> Not flagged ({num(tests - flags, 0)})</li>
        </ul>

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
                  <th scope="row">
                    {CHECK_LABELS[key] ?? key}
                    {key === "news_spike" && <> <ProvisionalMark news={news} /></>}
                  </th>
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
