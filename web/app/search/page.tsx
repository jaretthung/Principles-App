import type { Metadata } from "next";
import Link from "next/link";
import { requireReader } from "@/lib/auth";
import { listBriefs } from "@/lib/briefs";
import { readIndustries, readLibrary } from "@/lib/boards-read";
import {
  KIND_HEAD, KIND_ORDER, MORE_TEXT, UNREAD_TEXT, announce, cleanQuery, dayItems, find, fundItems, principleItems, termItems,
  type Found, type ResultKind,
} from "@/lib/search";
import { SearchLanded } from "@/components/SearchBox";
import { glossaryEntries } from "@/lib/glossary";

export const metadata: Metadata = { title: "Search" };

/**
 * Results for ?q=, rendered on the server, so a plain form submit works with script off. An empty query reads
 * nothing. A query reads what the pages it links to read, each once: the day list, the library (current versions and
 * tonight's board) and tonight's industries board. A source that can't be read says so in place of its results.
 */
export default async function SearchPage({ searchParams }: { searchParams: Promise<{ q?: string | string[] }> }) {
  await requireReader();
  const q = cleanQuery((await searchParams).q);
  if (!q) return <SearchLanded q="" said={null} />;

  const [days, lib, ind] = await Promise.all([
    listBriefs().then((rows) => rows.map((r) => r.date)).catch((e: unknown) => {
      console.error(`[search] day list read failed, shown as unread: ${e instanceof Error ? e.message : String(e)}`);
      return null;
    }),
    readLibrary(),
    readIndustries(),
  ]);
  const found: Record<ResultKind, Found> = {
    day: days ? find(dayItems(days), q) : { state: "unread" },
    principle: lib.state === "ok" ? find(principleItems(lib.value.versions, lib.value.board?.board ?? null), q) : { state: "unread" },
    fund: ind.state === "ok" ? find(fundItems(ind.value.board.funds), q) : { state: "unread" },
    term: find(termItems(glossaryEntries()), q),
  };
  const said = announce(q, found);
  const any = KIND_ORDER.some((k) => { const f = found[k]; return f.state === "ok" && f.shown.length > 0; });

  return (
    <div className="search__results" data-testid="search-results">
      <SearchLanded q={q} said={said} />
      {!any && <p data-testid="search-none">No results for “{q}”{KIND_ORDER.some((k) => found[k].state === "unread") ? " in what could be searched" : ""}.</p>}
      {KIND_ORDER.map((k) => {
        const f = found[k];
        if (f.state === "unread") return <p key={k} className="quiet-line" data-testid={`search-unread-${k}`}>{UNREAD_TEXT[k]}</p>;
        if (f.shown.length === 0) return null;
        return (
          <section key={k} className="search__group" aria-labelledby={`search-${k}`} data-testid={`search-group-${k}`}>
            <h2 id={`search-${k}`}>{KIND_HEAD[k]}</h2>
            <ul className="search__list">
              {f.shown.map((i) => (
                <li key={i.key} className="search__item" data-testid="search-item" data-kind={k} data-key={i.key}>
                  <Link className="search__link" href={i.href}>{i.title}</Link>
                  <span className="search__context">{i.context}</span>
                </li>
              ))}
            </ul>
            {f.more && <p className="quiet-line" data-testid={`search-more-${k}`}>{MORE_TEXT[k]}</p>}
          </section>
        );
      })}
    </div>
  );
}
