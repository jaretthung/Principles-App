import Link from "next/link";
import { FIGURE_NOTES, LEAD_LABELS, parseAnswer, type Inline, type Labels, type Mark } from "@/lib/tutor/render";

function Parts({ parts }: { parts: Inline[] }) {
  return (
    <>
      {parts.map((p, i) => {
        if (p.kind === "link") return <Link key={i} href={p.href}>{p.text}</Link>;
        if (p.kind === "mark") {
          return (
            <span key={i} className={`tutor-fig tutor-fig--${p.state}`} data-figure={p.state}>
              {p.text} <span className="tutor-fig__note">{FIGURE_NOTES[p.state]}</span>
            </span>
          );
        }
        return p.text;
      })}
    </>
  );
}

/**
 * A tutor answer, as React text only: the app's own links, paragraphs, lists, figure notes and the labelled
 * "In general" and "Possible" passages, nothing else.
 */
export function TutorAnswer({ text, marks = [], labels = {} }: { text: string; marks?: readonly Mark[]; labels?: Labels }) {
  const blocks = parseAnswer(text, marks, labels);
  return (
    <div className="tutor-answer">
      {blocks.map((b, i) => {
        if (b.kind === "p") return <p key={i}><Parts parts={b.parts} /></p>;
        if (b.kind === "lead") {
          return (
            <div key={i} className={`tutor-lead tutor-lead--${b.lead}`} data-lead={b.lead}>
              <p className="tutor-lead__label">{LEAD_LABELS[b.lead]}</p>
              <p><Parts parts={b.parts} /></p>
            </div>
          );
        }
        const items = b.items.map((it, j) => <li key={j}><Parts parts={it} /></li>);
        return b.kind === "ul" ? <ul key={i}>{items}</ul> : <ol key={i}>{items}</ol>;
      })}
    </div>
  );
}
