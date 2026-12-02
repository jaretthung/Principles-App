"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";

/**
 * The site's pages, the one on screen marked for sight and for a screen
 * reader. A header row on wide screens; on a phone, CSS makes the same list a
 * tab bar at the foot of the screen. `today` is the newest day with a brief.
 */
export function SiteNav({ showCalls, today }: { showCalls: boolean; today: string | null }) {
  const path = usePathname();
  const todayHref = today ? `/days/${today}` : "/";
  const isToday = path === "/" || (today !== null && path === `/days/${today}`);
  const links = [
    { href: todayHref, text: "Today", current: isToday },
    { href: "/days", text: "Days", current: !isToday && (path === "/days" || path.startsWith("/days/")) },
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
