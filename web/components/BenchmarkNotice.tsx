import type { Benchmark, BenchmarkComparison } from "@/lib/types";
import { gapSentence, sameFigures } from "@/lib/benchmark";
import { andList, mediumDate, monthDay, shortDate } from "@/lib/format";

const fundsOf = (rows: { c: BenchmarkComparison }[]) => [...new Set(rows.map((r) => r.c.fund))];
const stateToday = (c: BenchmarkComparison) => c.state_today ?? c.state;

/** "it is not known yet whether SPY tracked its index today. QQQ and DIA matched theirs." */
function uncheckedText(comparisons: BenchmarkComparison[]): string {
  const funds = [...new Set(comparisons.map((c) => c.fund))];
  // A fund counts as checked if any of its comparisons ran (members or FRED).
  const unchecked = funds.filter((f) => comparisons.filter((c) => c.fund === f).every((c) => stateToday(c) === "unchecked"));
  if (unchecked.length === 0) return "when this day was saved, it was not known whether SPY and the other index funds tracked their indexes.";
  const one = unchecked.length === 1;
  const checked = funds.filter((f) => !unchecked.includes(f));
  return `when this day was saved, it was not known whether ${andList(unchecked)} tracked ${one ? "its index" : "their indexes"}.` +
    (checked.length > 0 ? ` ${andList(checked)} matched ${checked.length === 1 ? "its" : "theirs"}.` : "");
}

/**
 * Whether the funds the checks use as stand-ins for their indexes (SPY for the
 * S&P 500, and so on) tracked them. Nothing shows when they did. A gap today
 * is a notice, because it changes how today's figures read. A gap only on
 * earlier days of the window is one dated line, with the detail behind a
 * disclosure; an unchecked day says so quietly.
 *
 * A fund can be compared two ways (against its index rebuilt from members, and
 * against the level FRED publishes), so one gap can be measured twice: it is one
 * line when both print the same figures, two when they differ. Headings and
 * counts are of funds and fund-days.
 */
/** What BenchmarkNotice shows at a place, or null when it shows nothing there: the day's notices line names it. */
export function benchmarkNoticeKind(benchmark: Benchmark | null | undefined, date: string, place: "top" | "notices"):
  "gap" | "earlier" | "unchecked" | null {
  if (!benchmark) return null;
  const gaps = (benchmark.comparisons ?? []).flatMap((c) => c.gaps);
  const today = gaps.some((g) => g.date.slice(0, 10) === date);
  const earlier = gaps.some((g) => g.date.slice(0, 10) < date);
  if ((place === "top") !== today) return null;
  if (today) return "gap";
  if (earlier) return "earlier";
  return (benchmark.state_today ?? benchmark.state) === "unchecked" ? "unchecked" : null;
}

export function BenchmarkNotice({ benchmark, date, place }: {
  benchmark?: Benchmark | null; date: string;
  /** "top": only a gap today, above the cards, since it changes how SPY reads. "notices": everything else. */
  place: "top" | "notices";
}) {
  if (!benchmark) return null;
  const rows = (benchmark.comparisons ?? []).flatMap((c) => c.gaps.map((g) => ({ c, g })));
  const today = rows.filter((r) => r.g.date.slice(0, 10) === date);
  const earlier = rows
    .filter((r) => r.g.date.slice(0, 10) < date)
    .sort((a, b) => a.g.date.localeCompare(b.g.date));
  const todayState = benchmark.state_today ?? benchmark.state;

  const kind = benchmarkNoticeKind(benchmark, date, place);
  if (!kind) return null;

  if (kind === "unchecked") {
    return (
      <p className="benchmark-unchecked" data-testid="benchmark-unchecked">
        Benchmark not yet checked: {uncheckedText(benchmark.comparisons ?? [])}
      </p>
    );
  }

  const windowText = benchmark.from && benchmark.to
    ? `between ${shortDate(benchmark.from.slice(0, 10))} and ${shortDate(benchmark.to.slice(0, 10))}`
    : "in the past few days";

  const earlierList = earlier.length > 0 && (
    <ul>
      {sameFigures(earlier).map((same) => {
        const { c, g } = same[0]!;
        return (
          <li key={`${c.fund}-${c.against}-${g.date}`}>
            <time dateTime={g.date.slice(0, 10)}>{mediumDate(g.date)}</time>: {gapSentence(same)}.
          </li>
        );
      })}
    </ul>
  );

  if (today.length === 0) {
    // Only earlier days of the window had a gap: today's figures are not affected,
    // so this is one quiet line, with the detail behind a disclosure.
    const funds = fundsOf(earlier);
    const gapDays = new Set(earlier.map((r) => `${r.c.fund} ${r.g.date.slice(0, 10)}`)).size;
    const daysOf = (fund: string) =>
      andList([...new Set(earlier.filter((r) => r.c.fund === fund).map((r) => r.g.date.slice(0, 10)))].map(monthDay));
    const one = funds.length === 1 ? funds[0]! : null;
    const todayPart =
      todayState === "unchecked"
        ? `${one ?? "The index funds"} ${one ? "was" : "were"} not checked against ${one ? "its index" : "their indexes"} on ${monthDay(date)}`
        : `${one ?? "The index funds"} matched ${one ? "its index" : "their indexes"} on ${monthDay(date)}`;
    const earlierPart = one
      ? `it parted on ${daysOf(one)}`
      : `earlier, ${funds.map((f) => `${f} parted on ${daysOf(f)}`).join("; ")}`;
    return (
      <div className="benchmark-earlier" data-testid="benchmark-earlier">
        <p className="benchmark-earlier__title">{todayPart}; {earlierPart}.</p>
        <details>
          <summary>{gapDays === 1 ? "Show the earlier gap" : `Show the ${gapDays} earlier gaps`}</summary>
          <p>Earlier, {windowText}:</p>
          {earlierList}
        </details>
      </div>
    );
  }

  const todayFunds = fundsOf(today);
  const oneToday = todayFunds.length === 1 ? today[0]!.c : null;
  return (
    <section className="notice notice--compact" aria-labelledby="bm-title" data-testid="benchmark-gap">
      <h2 id="bm-title">{oneToday ? `${oneToday.fund} parted from its index on ${monthDay(date)}` : `Index funds parted from their indexes on ${monthDay(date)}`}</h2>
      <ul>
        {sameFigures(today).map((same) => <li key={`${same[0]!.c.fund}-${same[0]!.c.against}`}>{gapSentence(same)}.</li>)}
      </ul>
      <p>
        {oneToday
          ? `The checks use ${oneToday.fund} as a stand-in for the ${oneToday.index}, so figures that lean on it carry this gap.`
          : "The checks use these funds as stand-ins for their indexes, so figures that lean on them carry these gaps."}
      </p>
      {earlier.length > 0 && (
        <details>
          <summary>Earlier gaps, {windowText}</summary>
          {earlierList}
        </details>
      )}
    </section>
  );
}
