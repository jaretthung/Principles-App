"use client";
import { useActionState, useEffect, useId, useRef } from "react";
import { showUsual } from "@/app/days/[date]/practice/[event]/actions";
import { SameRelease } from "@/components/SameRelease";
import type { SameRelease as OtherReleaseDays } from "@/lib/same-release-shape";
import { PICKS, REASON_LIMIT, pickField, type AskedMarket, type PracticeState, type Shown } from "@/lib/step-picks";

const IDLE: PracticeState = { status: "idle" };

/**
 * "Name the usual moves", both screens. The first asks; it is given the markets' names and nothing else, so the page's
 * source holds no answer. The second is the server's reply to the posted form, in place of it:
 * no control on it changes the answer once the usual direction is on screen, and its only links, at the end, lead to
 * other days. The form is a Server Action's, so it works without the page's code; nothing is stored in either case.
 */
export function StepPractice({ date, event, markets, flat, moved = true, held = null, note }: {
  date: string; event: string; markets: AskedMarket[];
  /** "0.5": the part of a usual daily swing under which a move counts as little change, as the pack stores it. */
  flat: string;
  /** False when it was reported after the close: no price has moved on it yet, so there is no "how it went". */
  moved?: boolean;
  /** What the sizes are set against, under the reply's markets: built by the server, so the glossary stays out of this script. */
  note?: React.ReactNode;
  /** The markets not asked because their price is held back, in a sentence. */
  held?: string | null;
}) {
  const [state, action, pending] = useActionState<PracticeState, FormData>(showUsual, IDLE);
  const id = useId();
  const head = useRef<HTMLHeadingElement>(null);
  const problem = useRef<HTMLParagraphElement>(null);
  // The reply takes the form's place, so focus goes to it: the answer's heading, or what stopped it.
  useEffect(() => {
    if (state.status === "shown") head.current?.focus();
    if (state.status === "refused") problem.current?.focus();
  }, [state]);

  if (state.status === "shown") return <Answer shown={state.shown} other={state.other} head={head} note={note} />;
  const typed = state.status === "refused" ? state : null;
  return (
    <form action={action} className="practise" aria-labelledby={`${id}-title`} data-testid="practise-form">
      <h2 id={`${id}-title`}>Name the usual moves</h2>
      {typed && <p ref={problem} tabIndex={-1} role="alert" className="field__error" data-testid="practise-refused">{typed.message}</p>}
      <input type="hidden" name="date" value={date} />
      <input type="hidden" name="event" value={event} />
      <div className="field">
        <label htmlFor={`${id}-reason`}>Say why, in one or two sentences <span className="field__hint">(optional)</span></label>
        <p className="field__hint" id={`${id}-reason-hint`}>What does this result change, and who buys or sells because of it?</p>
        <textarea id={`${id}-reason`} name="reason" rows={3} maxLength={REASON_LIMIT} defaultValue={typed?.reason} aria-describedby={`${id}-reason-hint`} />
      </div>
      <div className="practise__picks">
        <h3>Which way does a result like this usually push each one?</h3>
        <p className="field__hint">Little change means a move of under {flat} times the market’s usual daily swing.</p>
        {markets.map((m) => (
          <fieldset key={m.instrument} className="choice" data-testid="practise-market">
            <legend>{m.label}{!m.label.toLowerCase().includes(m.kind) && <span className="practise__kind"> {m.kind}</span>}</legend>
            {PICKS.map(([v, words]) => (
              <label key={v} className="choice__item">
                <input type="radio" name={pickField(m.instrument)} value={v} required defaultChecked={typed?.picks[pickField(m.instrument)] === v} /> <span>{words}</span>
              </label>
            ))}
          </fieldset>
        ))}
      </div>
      {held && <p className="quiet-line" data-testid="practise-held">{held}</p>}
      <p className="field__hint" data-testid="practise-sent">Your answer is sent to this site to be set beside the usual moves. It is not saved.</p>
      <button type="submit" className="button button--primary" aria-disabled={pending || undefined}>{pending ? "Reading the day…" : moved ? "Show how it went" : "Show the usual direction"}</button>
    </form>
  );
}

function Answer({ shown, other, head, note }: { shown: Shown; other: OtherReleaseDays | null; head: React.RefObject<HTMLHeadingElement | null>; note?: React.ReactNode }) {
  return (
    <div className="practise" data-testid="practise-answer">
      <h2 ref={head} tabIndex={-1}>Your answer beside the day</h2>
      {shown.pending && <p className="quiet-line" data-testid="practise-pending">{shown.pending}</p>}
      {shown.reason && (
        <div data-testid="practise-reason">
          <h3>What you wrote</h3>
          <p className="practise__reason">{shown.reason}</p>
          <p className="field__hint">Compare it with the usual moves below. The page does not judge it.</p>
        </div>
      )}
      <ul className="practise__markets">
        {shown.markets.map((m) => (
          <li key={m.instrument} data-testid="practise-shown">
            <h3>{m.label}</h3>
            <dl className="practise__facts">
              <div><dt>You</dt><dd>{m.you}</dd></div>
              <div><dt>Usually</dt><dd>{m.usually}</dd></div>
              <div>
                <dt>That day</dt>
                <dd><span className="num">{m.day}</span>{m.swings && <span className="practise__swings num">{m.swings}</span>}</dd>
              </div>
            </dl>
            {m.notes.map((n) => <p key={n}>{n}</p>)}
          </li>
        ))}
      </ul>
      {shown.markets.some((m) => m.swings) && note}
      {shown.groups.length > 0 && (
        <section data-testid="practise-groups">
          <h3>{shown.groupsHead}</h3>
          <dl className="event-facts">
            {shown.groups.map((g) => <div key={g.words}><dt>{g.words}</dt><dd>{g.markets.join(", ")}</dd></div>)}
          </dl>
        </section>
      )}
      <section data-testid="practise-steps">
        <h3>The usual moves, in general</h3>
        <p>{shown.rule}</p>
        <ul className="event-steps">{shown.steps.map((s, i) => <li key={i}>{s}</li>)}</ul>
        {shown.turned && <p>{shown.turned}</p>}
      </section>
      <p className="event-caveat">{shown.caveat}</p>
      {shown.shared && <p className="notice">{shown.shared}</p>}
      {other && <SameRelease other={other} headingId="practise-again" again />}
    </div>
  );
}
