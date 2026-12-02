"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";

/**
 * The site's pages, the one on screen marked for sight and for a screen
 * reader. A header row on wide screens; on a phone, CSS makes the same list a
 * tab bar at the foot of the screen. Today is the front door, which shows the
 * newest day; any day reached by its date, the newest included, is under Days.
 * The nav reads nothing, so no page waits on it.
 */
export function SiteNav({ showCalls }: { showCalls: boolean }) {
  const path = usePathname();
  const links = [
    { href: "/", text: "Today", current: path === "/" },
    { href: "/days", text: "Days", current: path === "/days" || path.startsWith("/days/") },
    { href: "/principles", text: "Principles", current: path === "/principles" || path.startsWith("/principles/") },
    { href: "/industries", text: "Industries", current: path === "/industries" || path.startsWith("/industries/") },
    ...(showCalls ? [{ href: "/calls", text: "Your calls", current: path === "/calls" || path.startsWith("/calls/") }] : []),
  ];
  return (
    <nav className="site-nav" aria-label="Pages" data-testid="site-nav">
      <ul className="site-nav__list">
        {links.map((l) => (
          <li key={l.text}>
            <Link className="site-nav__link" href={l.href} aria-current={l.current ? "page" : undefined}>{l.text}</Link>
          </li>
        ))}
      </ul>
    </nav>
  );
}
