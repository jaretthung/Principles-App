import type { Metadata } from "next";
import Link from "next/link";
import { forReader } from "@/components/ForReader";
import { requireReader } from "@/lib/auth";
import { listBriefs } from "@/lib/briefs";
import { readIndustries, readLibrary } from "@/lib/boards-read";
import {
  CARDS_LEAD, KIND_HEAD, KIND_ORDER, MORE_TEXT, UNREAD_TEXT, announce, cleanQuery, dayItems, find, fundItems, principleItems, termItems,
  type Found, type ResultKind,
} from "@/lib/search";
import { findCards } from "@/lib/stock-cards";
import { SearchLanded } from "@/components/SearchBox";
import { glossaryEntries } from "@/lib/glossary";

export const metadata: Metadata = { title: "Search" };

/**
 * Results for ?q=, rendered on the server, so a plain form submit works with script off. An empty query reads
 * nothing. A query reads what the pages it links to read, each once: the day list, the library (current versions and
 * tonight's board), tonight's industries board, and the days whose cards are about a stock or fund it names. A source
 * that can't be read says so in place of its results. ?stock= beside the query, a ticker, keeps the cards to that one's
 * (a card's "See every day"); a new search from the field drops it.
 */
async function SearchPage({ searchParams }: { searchParams: Promise<{ q?: string | string[]; stock?: string | string[] }> }) {
  await requireReader();
  const { q: asked, stock } = await searchParams;
  const q = cleanQuery(asked);
  if (!q) return <SearchLanded q="" said={null} />;

  const [days, lib, ind, cards] = await Promise.all([
    listBriefs().then((rows) => rows.map((r) => r.date)).catch((e: unknown) => {
      console.error(`[search] day list read failed, shown as unread: ${e instanceof Error ? e.message : String(e)}`);
      return null;
    }),
    readLibrary(),
    readIndustries(),
    findCards(q, stock),
  ]);
  const found: Record<ResultKind, Found> = {
    day: days ? find(dayItems(days), q) : { state: "unread" },
    card: cards,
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
        const notes = f.notes?.map((n) => <p key={n} className="quiet-line" data-testid={`search-note-${k}`}>{n}</p>);
        if (f.shown.length === 0) return notes?.length ? <div key={k} className="search__notes">{notes}</div> : null;
        return (
          <section key={k} className="search__group" aria-labelledby={`search-${k}`} data-testid={`search-group-${k}`}>
            <h2 id={`search-${k}`}>{KIND_HEAD[k]}</h2>
            {k === "card" && <p className="quiet-line">{CARDS_LEAD}</p>}
            <ul className="search__list">
              {f.shown.map((i) => (
                <li key={i.key} className="search__item" data-testid="search-item" data-kind={k} data-key={i.key}>
                  <Link className="search__link" href={i.href} prefetch={k === "card" ? false : undefined}>{i.title}</Link>
                  <span className="search__context">{i.context}</span>
                </li>
              ))}
            </ul>
            {f.more && <p className="quiet-line" data-testid={`search-more-${k}`}>{MORE_TEXT[k]}</p>}
            {notes}
          </section>
        );
      })}
    </div>
  );
}

export default forReader(SearchPage);
