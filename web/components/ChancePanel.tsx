import type { Chance, NewsCoverage } from "@/lib/types";
import { ProvisionalMark } from "@/components/NewsCoverage";
import { flagsVsChance, num } from "@/lib/format";
import { CHECK_LABELS } from "@/lib/describe";
import { VERDICT, aboutExpected, seeAllTests } from "@/lib/verdict";
import { RowsTable } from "@/components/RowsTable";
import { Term } from "@/components/Term";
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
      {/* Where the day's head line leads, so what it counted is said first. From analyst/src/mca/stats/checks.py (rate():
          the z and the percentile must both pass) and robust.py (score(): against the measure's own earlier values). */}
      <p className="chance-sub" data-testid="flag-meaning">
        A <Term id="flag">flag</Term> marks a reading, such as a price move, a run of days or the shares traded, that was
        far from its usual and also among the rarest in its own past.
      </p>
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
        <summary>{seeAllTests(tests)}</summary>
        <div className="test-grid" aria-hidden="true" data-testid="test-grid">
          {cells}
        </div>
        <ul className="grid-legend" aria-hidden="true">
          <li><span className="swatch on" /> Flagged ({num(flags, 0)})</li>
          <li><span className="swatch chance-cell" /> Chance alone would flag {aboutExpected(expected)}</li>
          <li><span className="swatch" /> Not flagged ({num(tests - flags, 0)})</li>
        </ul>

        <RowsTable
          region="Tests and flags by check" room="15.6rem" caption="Tests, flags and flags expected by chance, for each check"
          heads={["Check", "Tests", "Flags", "Expected by chance"]}
          rows={Object.entries(chance.by_check).map(([key, c]) => ({
            key,
            name: <>{CHECK_LABELS[key] ?? key}{key === "news_spike" && <> <ProvisionalMark news={news} /></>}</>,
            cells: [num(c.tests, 0), num(c.flags, 0), num(c.expected, 1)],
          }))}
        />
      </details>
    </section>
  );
}
