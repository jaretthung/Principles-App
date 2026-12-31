"use client";
import { useActionState, useEffect, useId, useRef, useState } from "react";
import Link from "next/link";
import { showUsual } from "@/app/days/[date]/practice/[event]/actions";
import { LinkPending } from "@/components/LinkPending";
import { SameRelease } from "@/components/SameRelease";
import type { SameRelease as OtherReleaseDays } from "@/lib/same-release-shape";
import { remembered } from "@/lib/page-memory";
import { PICKS, REASON_LIMIT, pickField, type AskedMarket, type PracticeState, type Shown } from "@/lib/step-picks";

const IDLE: PracticeState = { status: "idle" };
/** Under the form and beside the answer: what is certain to empty it (a browser can bring back a page that was only left). */
const EMPTIES = "reloading or closing this page empties it.";

/**
 * The reader's answers, in this page's memory alone, by reader, day and event: the words and picks as they stand in the form
 * and, once answered, the server's reply. So Back from another page finds them. They go with a reload or a sign-out
 * (lib/page-memory.ts). Written only by the browser, from what the reader does and from the reply: on the server this
 * map would be everybody's.
 */
interface Kept { draft: Pick<Extract<PracticeState, { status: "refused" }>, "picks" | "reason">; reply?: Extract<PracticeState, { status: "shown" }>;
  /** Sent, and nothing has come back yet. */
  sent?: boolean;
  /** The reader pressed "Back to your answer" on the page a stopped sending leaves. */
  back?: boolean;
}
const kept = new Map<string, Kept>();
remembered(() => kept.clear());

/**
 * For the page a stopped sending leaves (error.tsx beside the action), which is not told whose page it was: the map is
 * emptied when the reader changes, so what is here is theirs. Null when nothing was on its way: then the page itself
 * could not be read, and there is no answer to go back to.
 */
export function stoppedAnswer(date: string, event: string): { goBack: () => void } | null {
  for (const [at, k] of kept) if (at.endsWith(` ${date} ${event}`) && k.sent) return { goBack: () => { kept.set(at, { ...k, back: true }); } };
  return null;
}

/** What of a reply holds for the rest of the visit: not a market that has not moved yet, nor a list that could not be read. */
export function lasting(reply: Extract<PracticeState, { status: "shown" }>): typeof reply | undefined {
  if (reply.shown.pending) return undefined;
  return reply.other?.state === "unread" ? { ...reply, other: null } : reply;
}

type Props = {
  date: string; event: string; markets: AskedMarket[];
  /** The page's own address, which always asks. */
  here: string;
  /** The event's address on its day. */
  back: string;
  /** Whom the page is drawn for: an answer is found again only by its own reader. */
  who: string;
  /** "0.5": the part of a usual daily swing under which a move counts as little change, as the pack stores it. */
  flat: string;
  /** False when it was reported after the close: no price has moved on it yet, so there is no "how it went". */
  moved?: boolean;
  /** What the sizes are set against, under the reply's markets: built by the server, so the glossary stays out of this script. */
  note?: React.ReactNode;
  /** The markets not asked because their price is held back, in a sentence. */
  held?: string | null;
};

/**
 * "Name the usual moves", both screens. The first asks; it is given the markets' names and nothing else, so the page's
 * source holds no answer. The second is the server's reply to the posted form, in place of it:
 * no control on it changes the answer once the usual direction is on screen: its links lead to an empty form, to other
 * days and, last, back to the event. The form is a Server Action's, so it works without the page's code; nothing is stored in either case.
 */
export function StepPractice(props: Props) {
  const at = `${props.who} ${props.date} ${props.event}`;
  const [again, setAgain] = useState(0);
  return <Practice key={`${at} ${again}`} {...props} at={at} afresh={again > 0} onAgain={() => { kept.delete(at); setAgain(again + 1); }} />;
}

function Practice({ date, event, markets, here, back, flat, moved = true, held = null, note, at, afresh, onAgain }: Props & {
  at: string;
  /** Emptied by its own link just now, so the focus goes to the form. */
  afresh: boolean;
  onAgain: () => void;
}) {
  // Read once, as this is drawn: on a full load there is nothing, so the server and the browser draw the same.
  const [before] = useState(() => kept.get(at));
  const [first] = useState<PracticeState>(() => before?.reply ?? IDLE);
  const [state, action, pending] = useActionState<PracticeState, FormData>(showUsual, first);
  const id = useId();
  const form = useRef<HTMLFormElement>(null);
  const head = useRef<HTMLHeadingElement>(null);
  const title = useRef<HTMLHeadingElement>(null);
  const problem = useRef<HTMLParagraphElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const keepDraft = () => {
    if (!form.current) return;
    const now = new FormData(form.current);
    const picks = Object.fromEntries(markets.map((m) => pickField(m.instrument)).filter((f) => now.has(f)).map((f) => [f, String(now.get(f))]));
    kept.set(at, { ...kept.get(at), draft: { picks, reason: String(now.get("reason") ?? "") }, reply: undefined });
  };
  // What the reader wrote or picked before this code ran is kept too.
  useEffect(keepDraft, []);
  useEffect(() => { if (afresh) title.current?.focus(); }, [afresh]);
  // On its way, or no longer: a sending that fails takes this form off the page before it can say so.
  useEffect(() => { const k = kept.get(at); if (k) kept.set(at, { ...k, sent: pending }); }, [pending, at]);
  // Back from a stopped sending: at the button it was sent with, below the picks that are still there.
  useEffect(() => {
    const k = kept.get(at);
    if (!k?.back) return;
    kept.set(at, { ...k, back: false });
    button.current?.focus({ preventScroll: true });
    button.current?.scrollIntoView({ block: "center" });
  }, [at]);
  // A reply that arrives takes the form's place, so focus goes to it: the answer's heading, or what stopped it. One that
  // was kept is where the reader left it, and so is the reader.
  useEffect(() => {
    if (state === first) return;
    if (state.status === "shown") {
      const reply = lasting(state), draft = kept.get(at)?.draft;
      if (reply) kept.set(at, { draft: draft ?? { picks: {}, reason: "" }, reply });
      head.current?.focus();
    }
    if (state.status === "refused") problem.current?.focus();
  }, [state, first, at]);

  if (state.status === "shown") return <Answer shown={state.shown} other={state.other} head={head} note={note} here={here} back={back} onAgain={onAgain} />;
  const refused = state.status === "refused" ? state : null;
  // After a refusal the form is drawn from what it held, not from the reply: one made before the day's markets were read
  // names no pick. On the server, for a form sent without this code, only the reply is there.
  const typed = refused ? kept.get(at)?.draft ?? refused : before?.draft;
  return (
    <form ref={form} action={action} onChange={keepDraft} autoComplete="off" className="practise" aria-labelledby={`${id}-title`} data-testid="practise-form">
      <h2 id={`${id}-title`} ref={title} tabIndex={-1}>Name the usual moves</h2>
      {refused && <p ref={problem} tabIndex={-1} role="alert" className="field__error" data-testid="practise-refused">{refused.message}</p>}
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
      <p className="field__hint" data-testid="practise-sent">Your answer is sent to this site to be set beside the usual moves. It is not saved: {EMPTIES}</p>
      <button ref={button} type="submit" className="button button--primary" aria-disabled={pending || undefined}>{pending ? "Reading the day…" : moved ? "Show how it went" : "Show the usual direction"}</button>
    </form>
  );
}

/** Screen B, drawn from the reply alone. */
export function Answer({ shown, other, head, note, here, back, onAgain }: {
  shown: Shown; other: OtherReleaseDays | null; head: React.RefObject<HTMLHeadingElement | null>; note?: React.ReactNode; here: string; back: string; onAgain: () => void;
}) {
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
      {shown.steps.length === 0 && (
        <div data-testid="practise-steps">
          {/* What the reader wrote stands above under its own heading, and this is not it. */}
          <h3 className="visually-hidden">The usual moves</h3>
          <p>{shown.rule}</p>
          {shown.turned && <p>{shown.turned}</p>}
          {shown.basis && <p>{shown.basis}</p>}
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
                <dd className="num">{m.day}</dd>
              </div>
            </dl>
            {m.how && <p className="practise__how">{m.how}</p>}
            {m.why && <p>{m.why}</p>}
          </li>
        ))}
      </ul>
      {shown.sized && note}
      {(shown.held || shown.notAsked.length > 0) && (
        <div data-testid="practise-not-asked">
          {shown.held && <p className="quiet-line">{shown.held}</p>}
          {shown.notAsked.length > 0 && <p>Not asked here:</p>}
          {shown.notAsked.length > 0 && <ul className="event-steps">{shown.notAsked.map((s, i) => <li key={i}>{s}</li>)}</ul>}
        </div>
      )}
      {shown.steps.length > 0 && (
        <section data-testid="practise-steps">
          <h3>The usual moves, in general</h3>
          <p>{shown.rule}</p>
          <ul className="event-steps">{shown.steps.map((s, i) => <li key={i}>{s}</li>)}</ul>
          {shown.turned && <p>{shown.turned}</p>}
          {shown.basis && <p>{shown.basis}</p>}
        </section>
      )}
      <p className="event-caveat">{shown.caveat}</p>
      {shown.shared && <p className="notice">{shown.shared}</p>}
      <div data-testid="practise-afresh">
        {/* A link to the page's own address, which asks: so it works without the page's code, and in a tab of its own. */}
        <p><a className="practise__afresh" href={here} onClick={(e) => {
          if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
          e.preventDefault();
          onAgain();
        }}>Answer again, from empty</a></p>
        <p className="quiet-line">Your answer is not saved: {EMPTIES}</p>
      </div>
      {other && <SameRelease other={other} headingId="practise-again" again />}
      {/* The page's first link once more: a long answer ends a screen or more below it. */}
      <p><Link href={back} prefetch={false} data-testid="practise-back">Back to the event<LinkPending /></Link></p>
    </div>
  );
}
