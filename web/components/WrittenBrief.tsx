import type { Basis, Rendered, WrittenCard } from "@/lib/written";
import { mediumDate } from "@/lib/format";
import { Segments } from "./Segments";
import { JumpLink } from "./JumpLink";

/** The headline and summary, at the top of the day, then a way straight to the cards. */
export function BriefTop({ brief, jump }: { brief: Rendered; jump?: { to: string; text: string } }) {
  return (
    <section className="brief" aria-labelledby="brief-headline" data-testid="brief">
      <h2 id="brief-headline" className="brief__headline"><Segments segs={brief.headline} sources={brief.sources} /></h2>
      {brief.summary.length > 0 && (
        <p className="brief__summary"><Segments segs={brief.summary} sources={brief.sources} /></p>
      )}
      {jump && <p className="brief__jump" data-testid="brief-jump"><JumpLink to={jump.to}>{jump.text}</JumpLink></p>}
    </section>
  );
}

/** Shown in place of the prose when the written brief failed a check. */
export function BriefWithheld() {
  return (
    <div className="notice brief-withheld" data-testid="brief-withheld">
      <p>
        <strong>The written brief for this day was withheld.</strong> It did not pass the checks against the numbers,
        so only the statistics are shown. They are unaffected.
      </p>
    </div>
  );
}

/** What to watch next, then the sources: the end of the written brief. */
export function BriefEnd({ brief }: { brief: Rendered }) {
  return (
    <>
      {brief.watch_next.length > 0 && (
        <section className="brief-end" aria-labelledby="watch-title" data-testid="watch-next">
          <h2 id="watch-title">What to watch next</h2>
          <p><Segments segs={brief.watch_next} sources={brief.sources} /></p>
        </section>
      )}
      {brief.sources.length > 0 && (
        <section className="brief-end" aria-labelledby="sources-title" data-testid="brief-sources">
          <h2 id="sources-title">Sources</h2>
          <ol className="brief-sources">
            {brief.sources.map((s, i) => (
              <li key={i} id={`source-${i + 1}`}>
                <a href={s.url} rel="noopener noreferrer">{s.title}</a>
                {s.publisher ? <>, {s.publisher}</> : null}
                {s.published ? <>, {mediumDate(s.published)}</> : null}
                {s.synthetic === true && <> <span className="tag" data-testid="synthetic-source">Synthetic example</span></>}
              </li>
            ))}
          </ol>
        </section>
      )}
    </>
  );
}

/** A shape per basis, beside its words; the words carry the meaning. */
function BasisMark({ basis }: { basis: Basis }) {
  return (
    <svg className={`basis-mark basis-mark--${basis}`} viewBox="0 0 12 12" width="12" height="12" aria-hidden="true" focusable="false">
      {basis === "reported" && <circle cx="6" cy="6" r="5" />}
      {basis === "inferred" && (
        <>
          <circle cx="6" cy="6" r="4.5" fill="none" strokeWidth="1.5" />
          <path d="M6 1.5 A4.5 4.5 0 0 1 6 10.5 Z" />
        </>
      )}
      {basis === "unexplained" && <circle cx="6" cy="6" r="4.5" fill="none" strokeWidth="1.5" />}
    </svg>
  );
}

/** The "why" on a card with a written brief: its basis in words, then the explanation. */
export function WrittenWhy({ card, sources, headingId }: { card: WrittenCard; sources: Rendered["sources"]; headingId: string }) {
  return (
    <div className="why" data-basis={card.basis} data-testid="written-why">
      {/* Out of context (a screen reader's list of headings) every card's "Why" would read the same. */}
      {/* The visible word is hidden from screen readers, which hear the whole name instead:
          a hidden suffix beside it would be read as "Why : …", with a stray space. */}
      <h4 id={headingId} className="why__head">
        <span aria-hidden="true">Why</span>
        <span className="visually-hidden">{`Why: ${card.title.map((s) => s.text).join("")}`}</span>
      </h4>
      <p className="basis" data-testid="basis"><BasisMark basis={card.basis} />{card.basis_text}</p>
      <p><Segments segs={card.explanation} sources={sources} /></p>
    </div>
  );
}
