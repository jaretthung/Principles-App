"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";

/** The site's pages; the one on screen is marked, for sight and for a screen reader. */
export function SiteNav({ showCalls }: { showCalls: boolean }) {
  const path = usePathname();
  const links = [
    { href: "/principles", text: "Principles" },
    { href: "/industries", text: "Industries" },
    ...(showCalls ? [{ href: "/calls", text: "Your calls" }] : []),
  ];
  return (
    <nav className="site-nav" aria-label="Pages">
      {links.map((l) => (
        <Link key={l.href} className="site-nav__link" href={l.href}
          aria-current={path === l.href || path.startsWith(`${l.href}/`) ? "page" : undefined}>{l.text}</Link>
      ))}
    </nav>
  );
}
