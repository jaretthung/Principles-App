import { citedSource, isCitation, isHttp, type Segment, type WrittenSource } from "@/lib/written";

/**
 * A run of written text, shown exactly as the analyst's renderer wrote it.
 * Values keep their text (the renderer formatted them; formatting them again
 * here would drift) and get tabular figures; they stay ordinary, copyable
 * text. A citation becomes a link to its source, named for the reader; a
 * source with no web link (a researched case's can have none) leaves the
 * citation as plain text, never an empty link.
 *
 * Only call this for a brief lib/written.ts has passed: it has already
 * refused any segment that failed to render and any citation with no source.
 */
export function Segments({ segs, sources }: { segs: Segment[]; sources: WrittenSource[] }) {
  return (
    <>
      {segs.map((s, i) => {
        if (isCitation(s)) {
          const src = citedSource(s, sources);
          if (!src) return null;
          if (!isHttp(src.url)) return <span key={i} className="cite cite--plain">{s.text}</span>;
          return (
            <a key={i} className="cite" href={src.url} rel="noopener noreferrer" aria-label={`${s.text} ${sourceName(src)}`}>
              {s.text}
            </a>
          );
        }
        if (s.format !== undefined) {
          return <span key={i} className="seg-value" data-path={s.path}>{s.text}</span>;
        }
        // A fact: a whole clause code wrote from pack values. Same figures, still ordinary text.
        if (Array.isArray(s.facts)) {
          return <span key={i} className="seg-value seg-fact">{s.text}</span>;
        }
        return s.text;
      })}
    </>
  );
}

/** "Example News: “Example story”", for a citation's accessible name. A title is a quotation. */
export function sourceName(src: WrittenSource): string {
  return src.publisher ? `${src.publisher}: “${src.title}”` : `“${src.title}”`;
}
