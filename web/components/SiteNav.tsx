"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { LinkPending } from "./LinkPending";

const under = (path: string, base: string) => path === base || path.startsWith(`${base}/`);

/**
 * The site's pages, the one on screen marked for sight and for a screen
 * reader. A header row on wide screens; on a phone, CSS makes the same list a
 * tab bar at the foot of the screen. The morning briefing comes first; Today
 * is the newest day; any day reached by its date, the newest included, is
 * under Days. On a phone the bar holds five tabs, so Your calls leaves it for
 * the header (<CallsLink>), and is in the bar on a wide screen only: one of the
 * two is shown at any width, never both. Terms is wide-only too; on a phone the
 * page's foot and the search page link it (<TermsLink>). The nav reads nothing, so no page
 * waits on it.
 */
export function SiteNav({ showCalls, showTutor = false }: { showCalls: boolean; showTutor?: boolean }) {
  const path = usePathname();
  const links = [
    { href: "/morning", text: "Morning", current: under(path, "/morning"), wide: false },
    { href: "/", text: "Today", current: path === "/", wide: false },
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
      <ul className="site-nav__list">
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
