"use client";
import Link from "next/link";
import { createContext, useCallback, useContext, useEffect, useRef, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { HINT, MAX_QUERY, cleanQuery } from "@/lib/search";

/**
 * The search field and its live region, in the search layout: a layout keeps its identity when the query in the URL
 * changes, so the field keeps focus, caret and what is typed, and the live region is in the page, empty, from the
 * first render. Without script the form is a plain GET to /search.
 *
 * With script, the URL follows the field 300 ms after typing stops (router.replace, no history entry per word); the
 * server renders the results for it, and the page's <SearchLanded> reports which query they are for. The region speaks only
 * then, and only if they are for what the field still holds: a reply for an older query is dropped. Nothing is said
 * on a direct load (the results are already there to read) or when Back or Forward changes the query (the field
 * follows it, silently).
 */
const Landed = createContext<(q: string, said: string | null) => void>(() => {});

export function SearchBox({ children }: { children: React.ReactNode }) {
  const router = useRouter();
  const initial = cleanQuery(useSearchParams().get("q"));
  const [value, setValue] = useState(initial);
  const [live, setLive] = useState("");
  const field = useRef<HTMLInputElement>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  // The query last asked for, while its results are on their way; and the one whose results are on screen.
  const asked = useRef<string | null>(null);
  const shown = useRef(initial);

  const go = (v: string) => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    const q = cleanQuery(v);
    // Its results are already on screen (a space typed at the end): nothing to ask.
    if (q === shown.current) { asked.current = null; return; }
    asked.current = q;
    router.replace(q ? `/search?q=${encodeURIComponent(q)}` : "/search", { scroll: false });
  };

  const landed = useCallback((q: string, said: string | null) => {
    shown.current = q;
    if (asked.current === null) {
      // Not asked for here: a direct load, or Back and Forward. The field follows the URL, and nothing is said.
      if (cleanQuery(field.current?.value) !== q) setValue(q);
      return;
    }
    // A reply for a query the reader has typed past, or one still waiting to be asked: dropped.
    if (timer.current || q !== asked.current || cleanQuery(field.current?.value) !== q) return;
    asked.current = null;
    setLive(said ?? "");
  }, []);

  // Back or Forward: whatever was typed or asked for is let go (a pending replace may never land, and would leave every
  // later landing dropped), so the field follows the URL they lead to, silently.
  useEffect(() => {
    const letGo = () => {
      if (timer.current) clearTimeout(timer.current);
      timer.current = null;
      asked.current = null;
    };
    window.addEventListener("popstate", letGo);
    return () => { window.removeEventListener("popstate", letGo); letGo(); };
  }, []);

  return (
    <>
      <form role="search" action="/search" method="get" className="search__form" data-testid="search-form"
        onSubmit={(e) => { e.preventDefault(); go(value); }}>
        <div className="field">
          <label htmlFor="search-q">Search for</label>
          <p id="search-hint" className="field__hint">{HINT}</p>
          <div className="search__row">
            <input ref={field} id="search-q" name="q" type="search" value={value} maxLength={MAX_QUERY} autoComplete="off"
              spellCheck={false} aria-describedby="search-hint" data-testid="search-input"
              onChange={(e) => {
                const v = e.target.value;
                setValue(v);
                if (timer.current) clearTimeout(timer.current);
                timer.current = setTimeout(() => go(v), 300);
              }} />
            <button type="submit" className="button">Search</button>
          </div>
        </div>
      </form>
      {/* Every term, for a reader who wants the list rather than a word: on a phone the tab bar has no room for it. */}
      <p className="field__hint search__terms"><Link href="/glossary" data-testid="search-terms-link">See every term</Link></p>
      <p className="visually-hidden" aria-live="polite" data-testid="search-live">{live}</p>
      <Landed.Provider value={landed}>{children}</Landed.Provider>
    </>
  );
}

/** Rendered by the page with its results: tells the field which query they are for, and what to say. */
export function SearchLanded({ q, said }: { q: string; said: string | null }) {
  const landed = useContext(Landed);
  useEffect(() => { landed(q, said); }, [landed, q, said]);
  return null;
}
