/**
 * The page's sections, kept in reach while scrolling. Only sections the day
 * has are linked. Plain links; OpenOnJump opens a closed target.
 */
export function SectionNav({ links }: { links: { href: string; label: string }[] }) {
  if (links.length < 2) return null;
  return (
    <nav className="section-nav" aria-label="Sections of this day" data-testid="section-nav">
      <ul>
        {links.map((l) => (
          <li key={l.href}><a href={l.href}>{l.label}</a></li>
        ))}
      </ul>
    </nav>
  );
}
