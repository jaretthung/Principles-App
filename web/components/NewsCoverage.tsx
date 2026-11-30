import type { NewsCoverage as N } from "@/lib/types";

const FALLBACK: Record<string, string> = {
  did_not_run: "The news-spike check did not run today. No news flag today does not mean news was quiet.",
  partial: "The news-spike check ran on only some topics today. No news flag on the others does not mean news was quiet.",
};

/** The text to show when the news check did not cover the day, keyed on `check`, or null when it ran in full. */
export function newsGap(news: N | null | undefined): string | null {
  const check = news?.check;
  if (check !== "did_not_run" && check !== "partial") return null;
  const note = typeof news?.note === "string" && news.note.trim() ? news.note.trim() : null;
  return note ?? FALLBACK[check]!;
}

/**
 * A check that did not run, said quietly under the chance panel, so that no
 * news flag is never read as quiet news. Nothing when the check ran.
 */
export function NewsCoverageLine({ news }: { news: N | null | undefined }) {
  const text = newsGap(news);
  if (!text) return null;
  return <p className="quiet-line" data-testid="news-coverage" data-check={news?.check}>{text}</p>;
}
