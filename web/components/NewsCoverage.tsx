import type { NewsCoverage as N } from "@/lib/types";
import { isHttp } from "@/lib/written";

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
  return (
    <p className="quiet-line" data-testid="news-coverage" data-check={news?.check}>
      {text}{citationOf(news) && <> <NewsCitation news={news} />.</>}
    </p>
  );
}

/** The citation the pack gives for its news numbers, or null when it has none to show. */
export function citationOf(news: N | null | undefined): { text: string; url: string | null } | null {
  const c = news?.citation;
  const text = typeof c?.text === "string" ? c.text.trim() : "";
  if (!text) return null;
  return { text, url: isHttp(c?.url) ? c!.url! : null };
}

/**
 * "Source: The GDELT Project", linked when the pack's url is a web link and
 * `link` is on (off inside a tile, whose name is its one link). Nothing when
 * the pack gives no citation.
 */
export function NewsCitation({ news, link = true }: { news: N | null | undefined; link?: boolean }) {
  const c = citationOf(news);
  if (!c) return null;
  return (
    <span className="news-citation" data-testid="news-citation">
      Source: {link && c.url ? <a href={c.url} rel="noopener noreferrer">{c.text}</a> : c.text}
    </span>
  );
}
