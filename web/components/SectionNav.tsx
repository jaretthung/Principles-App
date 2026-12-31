import Link from "next/link";
import { LinkPending } from "@/components/LinkPending";

/**
 * The page's sections, kept in reach while scrolling. Only sections the day
 * has are linked. "#…" links scroll within the page; "?ref=…" links open a
 * reference section in the detail panel.
 */
export function SectionNav({ links }: { links: { href: string; label: string }[] }) {
  if (links.length < 2) return null;
  return (
    <nav className="section-nav" aria-label="Sections of this day" data-testid="section-nav">
      <ul>
        {links.map((l) => (
          <li key={l.href}>
            {l.href.startsWith("#") ? (
              <a href={l.href}>{l.label}</a>
            ) : (
              <Link href={l.href} scroll={false} prefetch={false} data-panel-link="">{l.label}<LinkPending /></Link>
            )}
          </li>
        ))}
      </ul>
    </nav>
  );
}
