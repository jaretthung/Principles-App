"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useRef } from "react";
import { LinkPending } from "./LinkPending";

const under = (path: string, base: string) => path === base || path.startsWith(`${base}/`);

/**
 * Scrolls the row, never the page, just as far as shows the whole word; a row that has nothing to scroll stays put.
 * To the next whole pixel outwards: Safari's engine drops the fraction, which left the word cut by part of a pixel.
 */
function bringIntoRow(link: Element) {
  const row = link.closest("ul")!, word = link.getBoundingClientRect(), seen = row.getBoundingClientRect();
  if (word.left < seen.left) row.scrollLeft = Math.floor(row.scrollLeft - (seen.left - word.left));
  else if (word.right > seen.right) row.scrollLeft = Math.ceil(row.scrollLeft + word.right - seen.right);
}

/**
 * The site's pages, the one on screen marked for sight and for a screen
 * reader. A header row on wide screens; on a phone, CSS makes the same list a
 * tab bar at the foot of the screen. The morning briefing comes first; Latest
 * day is the newest day stored, which on a weekend, on a holiday or before the
 * close is not today; any day reached by its date, the newest included, is
 * under Days. On a phone the bar holds five tabs, so Your calls leaves it for
 * the header (<CallsLink>), and is in the bar on a wide screen only: one of the
 * two is shown at any width, never both. Terms is wide-only too; on a phone the
 * page's foot and the search page link it (<TermsLink>). The nav reads nothing, so no page
 * waits on it.
 */
export function SiteNav({ showCalls, showTutor = false }: { showCalls: boolean; showTutor?: boolean }) {
  const path = usePathname();
  // In large text on a phone the bar scrolls sideways (globals.css). The page's own word is in view on every page, Back
  // included, and so is the word with the focus: the browser scrolls to that one only when none of it shows.
  const row = useRef<HTMLUListElement>(null), started = useRef(false);
  useEffect(() => {
    const here = row.current?.querySelector('[aria-current="page"]');
    if (!here) return;
    const inSight = () => here.getBoundingClientRect().width > 0;
    let was = inSight();
    // At every new page, and once the bar comes back when an open card or a term is closed. Not when the code arrives after
    // the reader has moved the row, and not at a change of width: it must not slip back under the finger that moved it.
    if (started.current || row.current!.scrollLeft === 0) bringIntoRow(here);
    started.current = true;
    const watch = new ResizeObserver(() => {
      const now = inSight();
      if (now && !was) bringIntoRow(here);
      was = now;
    });
    watch.observe(here);
    return () => watch.disconnect();
  }, [path]);
  const links = [
    { href: "/morning", text: "Morning", current: under(path, "/morning"), wide: false },
    { href: "/", text: "Latest day", current: path === "/", wide: false },
    { href: "/days", text: "Days", current: under(path, "/days"), wide: false },
    { href: "/principles", text: "Principles", current: under(path, "/principles"), wide: false },
    { href: "/industries", text: "Industries", current: under(path, "/industries"), wide: false },
    { href: "/glossary", text: "Terms", current: under(path, "/glossary"), wide: true },
    ...(showCalls ? [{ href: "/calls", text: "Your calls", current: under(path, "/calls"), wide: true }] : []),
    // The tutor's pages are never prefetched: a GET there reads the owner's conversations (and writes nothing).
    ...(showTutor ? [{ href: "/tutor", text: "Tutor", current: under(path, "/tutor"), wide: true, prefetch: false }] : []),
  ];
  return (
    <nav className="site-nav" aria-label="Pages" data-testid="site-nav">
      <ul className="site-nav__list" ref={row} onFocus={(e) => bringIntoRow(e.target)}>
        {links.map((l) => (
          <li key={l.text} className={l.wide ? "site-nav__wide" : undefined}>
            <Link className="site-nav__link" href={l.href} prefetch={"prefetch" in l ? l.prefetch : undefined} aria-current={l.current ? "page" : undefined}>{l.text}<LinkPending /></Link>
          </li>
        ))}
      </ul>
    </nav>
  );
}

/** The tutor, the owner's, beside Your calls in the header on a phone; on a wide screen the nav lists it. */
export function TutorLink() {
  const path = usePathname();
  return (
    <Link className="calls-link" href="/tutor" prefetch={false} data-testid="tutor-link" aria-current={under(path, "/tutor") ? "page" : undefined}>
      Tutor
      <LinkPending />
    </Link>
  );
}

/** Your calls, in the header on a phone (the tab bar is full); hidden on a wide screen, where the nav lists it. */
export function CallsLink() {
  const path = usePathname();
  return (
    <Link className="calls-link" href="/calls" data-testid="calls-link" aria-current={under(path, "/calls") ? "page" : undefined}>
      Your calls
      <LinkPending />
    </Link>
  );
}

/** Terms, at the page's foot on a phone (the tab bar is full); hidden on a wide screen, where the nav lists it. */
export function TermsLink() {
  const path = usePathname();
  return (
    <Link className="terms-link" href="/glossary" data-testid="terms-link" aria-current={under(path, "/glossary") ? "page" : undefined}>
      Terms
      <LinkPending />
    </Link>
  );
}
