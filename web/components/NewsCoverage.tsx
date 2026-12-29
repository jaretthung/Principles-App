import type { NewsCoverage as N } from "@/lib/types";
import { isHttp } from "@/lib/written";
import { andList } from "@/lib/format";
import { Term } from "@/components/Term";

const FALLBACK: Record<string, string> = {
  did_not_run: "The news-spike check did not run for this day. No news flag on it does not mean news was quiet.",
  partial: "The news-spike check ran on only some topics for this day. No news flag on the others does not mean news was quiet.",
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

/** Proper nouns among the pack's topic keys; every other word is shown as the pack writes it. */
const WORD: Record<string, string> = { ai: "AI", taiwan: "Taiwan", us: "US", fed: "Fed" };
const topicLabel = (key: string) => key.split("_").map((w) => WORD[w] ?? w).join(" ");

/**
 * "News topics not measured: recession, export controls and Taiwan." from the
 * pack's `not_covered`, so that no flag on them is not read as quiet news.
 * Null when the list is empty or missing.
 */
export function notCoveredText(news: N | null | undefined): string | null {
  const keys = (news?.not_covered ?? []).filter((k): k is string => typeof k === "string" && k.trim().length > 0);
  if (keys.length === 0) return null;
  return `News topics not measured: ${andList(keys.map((k) => topicLabel(k.trim())))}.`;
}

const count = (v: unknown): number | null => (typeof v === "number" && Number.isInteger(v) && v >= 0 ? v : null);

/**
 * Whether today's news shares are provisional (`news.provisional`, analyst/schema/news_gkg.md): read before
 * the UTC day ended, from some of its hourly files, and not stored. The file counts only when both are
 * whole numbers and make sense together. Null when the pack says nothing, as older packs don't.
 */
export function provisionalOf(news: N | null | undefined): { read: number; expected: number } | { read: null; expected: null } | null {
  const p = news?.provisional;
  if (!p || typeof p !== "object" || Array.isArray(p)) return null;
  const read = count(p.files_read);
  const expected = count(p.files_expected);
  return read !== null && expected !== null && expected > 0 && read <= expected ? { read, expected } : { read: null, expected: null };
}

/** The one sentence that explains the mark, or null when the shares are not provisional. */
export function provisionalText(news: N | null | undefined): string | null {
  const p = provisionalOf(news);
  if (!p) return null;
  const files = p.read !== null ? `${p.read} of ${p.expected} hourly GDELT files` : "some of the hourly GDELT files";
  return `This day’s news shares are provisional: they come from ${files}, read before the UTC day ended. They aren’t stored; the next run stores the whole day.`;
}

/**
 * A small "Provisional" mark by the news check, when today's shares are. Where the page explains the mark (the card,
 * the checks), `term` makes the word open the glossary's entry; never on a tile or in a table row's header.
 */
export function ProvisionalMark({ news, term = false }: { news: N | null | undefined; term?: boolean }) {
  if (!provisionalOf(news)) return null;
  return <span className="chip chip--provisional" data-testid="news-provisional">{term ? <Term id="provisional">Provisional</Term> : "Provisional"}</span>;
}
