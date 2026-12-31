import { hrefFor } from "@/lib/entities";
import Link from "next/link";
import { LinkPending } from "@/components/LinkPending";
import type { Section } from "./Ctx";

/**
 * "More about the day": one tile per reference section, its title and a
 * one-line hint. A tile opens the section in the detail panel, at its own
 * URL (?ref=<id>). Nothing here is a flag.
 */
export function ReferenceBand({ sections, date, at = hrefFor({ kind: "day", date }) }: { sections: Section[]; date: string; at?: string }) {
  return (
    <section className="reference" aria-labelledby="context-title" id="reference" data-testid="reference">
      <div className="context__head">
        <h2 id="context-title" tabIndex={-1}>More about the day</h2>
        <p>Background for the cards. Nothing here is a flag.</p>
      </div>
      <ul className="ref-tiles">
        {sections.map((s) => (
          <li key={s.id} id={`ctx-${s.id}`} data-testid={`ctx-${s.id}`}>
            <Link className="ref-tile" href={`${at}?ref=${s.id}`} scroll={false} prefetch={false} data-panel-link="">
              <span className="ref-tile__title">{s.title}</span>
              <span className="ref-tile__hint">{s.hint}</span>
              <LinkPending />
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}
