import type { Benchmark, Completeness as C, DataQualityRow, NewsCoverage } from "@/lib/types";
import { capFirst } from "@/lib/events";
import { NewsCoverageLine, newsGap } from "./NewsCoverage";
import { DataQuality } from "./DataQuality";
import { Completeness, completenessKind } from "./Completeness";
import { BenchmarkNotice, benchmarkNoticeKind } from "./BenchmarkNotice";

/**
 * Fixed words for each notice a day can carry, said in the closed line above the cards. No counts: the line says
 * which kinds are inside, so a reader who never opens it still knows each is there, and the notices say the rest.
 */
export const NOTICE_WORDS = {
  news_did_not_run: "the news check did not run",
  news_partial: "the news check ran only in part",
  held_back: "some moves were held back from the checks",
  missing: "some of this day’s data did not arrive",
  unrecorded: "whether all of this day’s data arrived was not recorded",
  no_close: "a few small stocks had no close",
  benchmark_earlier: "a benchmark fund parted from its index on an earlier day",
  benchmark_unchecked: "the benchmark funds are not yet checked against their indexes",
} as const;

export type NoticeKind = keyof typeof NOTICE_WORDS;

/** The kinds a day shows, in the order the notices sit. */
export function noticeKinds(d: {
  news?: NewsCoverage | null; dataQuality?: DataQualityRow[] | null; completeness?: C | null;
  names?: Record<string, unknown> | null; benchmark?: Benchmark | null; date: string;
}): NoticeKind[] {
  const kinds: NoticeKind[] = [];
  if (newsGap(d.news)) kinds.push(d.news?.check === "partial" ? "news_partial" : "news_did_not_run");
  if ((d.dataQuality ?? []).length > 0) kinds.push("held_back");
  const c = completenessKind(d.completeness, d.names);
  if (c) kinds.push(c === "held_back" ? "no_close" : c);
  const b = benchmarkNoticeKind(d.benchmark, d.date, "notices");
  if (b === "earlier") kinds.push("benchmark_earlier");
  if (b === "unchecked") kinds.push("benchmark_unchecked");
  return kinds;
}

/** "Some moves were held back from the checks; the news check did not run." */
export const noticeSummary = (kinds: readonly NoticeKind[]) => `${capFirst(kinds.map((k) => NOTICE_WORDS[k]).join("; "))}.`;

/**
 * The day's notices, as one closed line above the cards: they change what the cards mean, so the line is where a
 * reader looks before a call, and it names each kind inside. A gap between SPY and its index today is not here: it
 * stays open above (BenchmarkNotice place="top"). Nothing when there is nothing to say.
 */
export function DayNotices({ news, dataQuality, completeness, names, benchmark, date }: {
  news?: NewsCoverage | null; dataQuality?: DataQualityRow[] | null; completeness?: C | null;
  names?: Record<string, unknown> | null; benchmark?: Benchmark | null; date: string;
}) {
  const kinds = noticeKinds({ news, dataQuality, completeness, names, benchmark, date });
  if (kinds.length === 0) return null;
  return (
    <details className="day-notices" data-testid="day-notices">
      <summary data-testid="day-notices-summary">{noticeSummary(kinds)}</summary>
      <div className="day-notices__body">
        {/* A check that did not run, so that no news flag is not read as quiet news. */}
        <NewsCoverageLine news={news} />
        <DataQuality rows={dataQuality ?? []} names={names} />
        <Completeness value={completeness} names={names} />
        <BenchmarkNotice benchmark={benchmark} date={date} place="notices" />
      </div>
    </details>
  );
}
