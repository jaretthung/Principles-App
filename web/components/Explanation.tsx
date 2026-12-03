import { TIMING_TEXT, type Explanation as E } from "@/lib/explanation";

/** The "why" slot of a card. Every Phase 2 state has a place here already. */
export function Explanation({ value, headingId, about, heading = true }: {
  value: E; headingId: string; about?: string;
  /** false: the card's panel gives the section its own visible "Why it moved" heading. */
  heading?: boolean;
}) {
  if (value.state === "not_written") {
    return (
      <div className="explanation explanation--pending" data-state="not_written">
        <p id={headingId}>No explanation yet. This brief has statistics only.</p>
      </div>
    );
  }
  if (value.state === "held_back") {
    return (
      <div className="explanation explanation--pending" data-state="held_back">
        <p id={headingId}>
          The explanation was held back because it failed the check against the numbers.
          {value.reason ? ` ${value.reason}` : ""}
        </p>
      </div>
    );
  }
  const isNoCause = value.state === "no_clear_cause";
  return (
    <div className={`explanation ${isNoCause ? "explanation--no-cause" : "explanation--prose"}`} data-state={value.state}>
      <div className="explanation__head">
        {heading && <h3 id={headingId} className="visually-hidden">Explanation{about ? `: ${about}` : ""}</h3>}
        <span className="chip">{TIMING_TEXT[value.timing]}</span>
      </div>
      {isNoCause ? (
        <p><strong>No clear cause found.</strong>{value.note ? ` ${value.note}` : ""}</p>
      ) : (
        <p>{value.text}</p>
      )}
      {value.sources.length > 0 && (
        <ol className="sources" aria-label="Sources">
          {value.sources.map((s) => (
            <li key={s.url}>
              <a href={s.url} rel="noreferrer">{s.title}</a>
              {s.publisher ? `, ${s.publisher}` : ""}
              {s.published_at ? `, ${s.published_at}` : ""}
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}
