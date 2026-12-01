import { mediumDate } from "@/lib/format";
import { CAUSE_TYPE_TEXT } from "@/lib/written";
import {
  CAUSE_STATE_TEXT, READING_LABEL, RESEARCH_BASIS_TEXT, researchedLine, type CauseState, type ResearchedCause,
} from "@/lib/past-cases";
import { Segments } from "./Segments";
import { BasisMark } from "./WrittenBrief";

/**
 * Why a past case moved, in the state its research is in. Only a record that
 * passed its checks and was not withdrawn shows any of its text; every other
 * state says why there is none.
 */
export function CaseCause({ cause }: { cause: CauseState }) {
  if (cause.state === "researched") return <Researched cause={cause.cause} />;
  if (cause.state === "withdrawn") {
    return (
      <>
        {CAUSE_STATE_TEXT.withdrawn}
        {cause.reason && <> <span data-testid="case-withdrawn-reason">Why: {cause.reason}</span></>}
      </>
    );
  }
  return <>{CAUSE_STATE_TEXT[cause.state]}</>;
}

/**
 * The same parts as a brief card's cause: the basis, what a source reported
 * (with its [N] linked), our reading under its own label, then the sources.
 * A source published more than three days after the day says so: it can
 * support the reading, never a reported cause.
 */
function Researched({ cause }: { cause: ResearchedCause }) {
  const type = cause.cause_type ? CAUSE_TYPE_TEXT[cause.cause_type] : null;
  const anyLater = cause.sources.some((s) => s.later);
  return (
    <div className="pc-research" data-testid="case-research" data-basis={cause.basis}>
      <p className="pc-detail__label">{researchedLine(cause)}</p>
      <div className="cause-meta">
        <p className="basis" data-testid="basis"><BasisMark basis={cause.basis} />{RESEARCH_BASIS_TEXT[cause.basis]}</p>
        {type && (
          <ul className="cause-tags" aria-label="About this cause">
            <li data-testid="cause-type"><span className="visually-hidden">Kind of cause: </span>{type}</li>
          </ul>
        )}
      </div>
      {cause.reported.length > 0 && (
        <div className="cause-reported" data-testid="reported">
          <p><Segments segs={cause.reported} sources={cause.sources} /></p>
        </div>
      )}
      {cause.reading.length > 0 && (
        <div className="cause-reading" data-testid="reading">
          <p className="cause-reading__label">{READING_LABEL}</p>
          <p><Segments segs={cause.reading} sources={cause.sources} /></p>
        </div>
      )}
      {cause.sources.length > 0 && (
        <div className="cause-sources" data-testid="cause-sources">
          <p className="cause-sources__label">Sources</p>
          <ul>
            {cause.sources.map((s, i) => (
              <li key={i} data-testid="cause-source" data-later={s.later ? "" : undefined}>
                <span className="cause-sources__n">[{i + 1}]</span>{" "}
                {s.publisher ? `${s.publisher}: ` : ""}
                {s.url ? <a href={s.url} rel="noopener noreferrer">“{s.title}”</a> : <>“{s.title}”</>}
                {s.published ? <>, {mediumDate(s.published)}</> : null}
                {s.later && <span className="pc-later">, published later</span>}
                {s.gist?.trim() && <span className="cause-sources__gist">{s.gist}</span>}
              </li>
            ))}
          </ul>
          {anyLater && (
            <p className="pc-later-note" data-testid="later-note">
              Published later: more than three days after the day. It can support our reading, never a reported cause.
            </p>
          )}
        </div>
      )}
    </div>
  );
}
