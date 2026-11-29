import type { Benchmark, BenchmarkComparison, BenchmarkGap } from "@/lib/types";
import { andList, mediumDate, monthDay, pct, shortDate } from "@/lib/format";

/** "SPY closed 0.63% above the S&P 500 (SPY −0.31%, S&P 500 −0.94%, rebuilt from its members)" */
function gapSentence(c: BenchmarkComparison, g: BenchmarkGap): string {
  const side = g.gap === null ? "apart from" : g.gap > 0 ? "above" : "below";
  const size = g.gap === null ? "" : `${pct(Math.abs(g.gap), { sign: false })} `;
  const how = c.against === "members" ? "rebuilt from its members" : `as published by FRED (${c.against})`;
  return `${c.fund} closed ${size}${side} the ${c.index} (${c.fund} ${pct(g.fund_return)}, ${c.index} ${pct(g.index_return)}, ${how})`;
}

/**
 * Whether the funds the checks use as stand-ins for their indexes (SPY for the
 * S&P 500, and so on) tracked them. Nothing shows when they did. A gap today
 * is a notice, because it changes how today's figures read. A gap only on
 * earlier days of the window is one dated line, with the detail behind a
 * disclosure; an unchecked day says so quietly.
 */
export function BenchmarkNotice({ benchmark, date }: { benchmark?: Benchmark | null; date: string }) {
  if (!benchmark) return null;
  const rows = (benchmark.comparisons ?? []).flatMap((c) => c.gaps.map((g) => ({ c, g })));
  const today = rows.filter((r) => r.g.date.slice(0, 10) === date);
  const earlier = rows
    .filter((r) => r.g.date.slice(0, 10) < date)
    .sort((a, b) => a.g.date.localeCompare(b.g.date));
  const todayState = benchmark.state_today ?? benchmark.state;

  if (today.length === 0 && earlier.length === 0) {
    if (todayState !== "unchecked") return null;
    return (
      <p className="benchmark-unchecked" data-testid="benchmark-unchecked">
        Benchmark not yet checked: it is not known yet whether SPY and the other index funds tracked their indexes today.
      </p>
    );
  }

  const windowText = benchmark.from && benchmark.to
    ? `between ${shortDate(benchmark.from.slice(0, 10))} and ${shortDate(benchmark.to.slice(0, 10))}`
    : "in the past few days";

  const earlierList = earlier.length > 0 && (
    <ul>
      {earlier.map(({ c, g }) => (
        <li key={`${c.fund}-${c.against}-${g.date}`}>
          <time dateTime={g.date.slice(0, 10)}>{mediumDate(g.date)}</time>: {gapSentence(c, g)}.
        </li>
      ))}
    </ul>
  );

  if (today.length === 0) {
    // Only earlier days of the window had a gap: today's figures are not affected,
    // so this is one quiet line, with the detail behind a disclosure.
    const funds = [...new Set(earlier.map((r) => r.c.fund))];
    const daysOf = (fund: string) =>
      andList([...new Set(earlier.filter((r) => r.c.fund === fund).map((r) => r.g.date.slice(0, 10)))].map(monthDay));
    const one = funds.length === 1 ? funds[0]! : null;
    const todayPart =
      todayState === "unchecked"
        ? `${one ?? "The index funds"} ${one ? "was" : "were"} not checked against ${one ? "its index" : "their indexes"} today`
        : `${one ?? "The index funds"} matched ${one ? "its index" : "their indexes"} today`;
    const earlierPart = one
      ? `it parted on ${daysOf(one)}`
      : `earlier, ${funds.map((f) => `${f} parted on ${daysOf(f)}`).join("; ")}`;
    return (
      <div className="benchmark-earlier" data-testid="benchmark-earlier">
        <p className="benchmark-earlier__title">{todayPart}; {earlierPart}.</p>
        <details>
          <summary>{earlier.length === 1 ? "Show the earlier gap" : `Show the ${earlier.length} earlier gaps`}</summary>
          <p>Earlier, {windowText}:</p>
          {earlierList}
        </details>
      </div>
    );
  }

  return (
    <section className="notice" aria-labelledby="bm-title" data-testid="benchmark-gap">
      <h2 id="bm-title">{today.length === 1 ? `${today[0]!.c.fund} parted from its index today` : "Index funds parted from their indexes today"}</h2>
      <ul>
        {today.map(({ c, g }) => <li key={`${c.fund}-${c.against}`}>{gapSentence(c, g)}.</li>)}
      </ul>
      <p>
        {today.length === 1
          ? `The checks use ${today[0]!.c.fund} as a stand-in for the ${today[0]!.c.index}, so figures that lean on it carry this gap.`
          : "The checks use these funds as stand-ins for their indexes, so figures that lean on them carry these gaps."}
      </p>
      {earlier.length > 0 && (
        <>
          <p>Earlier, {windowText}:</p>
          {earlierList}
        </>
      )}
    </section>
  );
}
