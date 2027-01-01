"use client";
import Link from "next/link";
import { unstable_isUnrecognizedActionError as isUnrecognizedActionError } from "next/navigation";
import { useActionState, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { recordCall } from "@/app/calls/actions";
import { CALL_CAUSE_TYPES, FORM_FIELDS, HORIZONS, IDLE, REASON_MAX, callText, causeTypeText, type CallErrors, type CallRow, type CallState, type CallTarget } from "@/lib/calls";
import { mediumDate } from "@/lib/format";
import { CALL_RECORDED, reveal, revealedOn, type CallRecordedDetail } from "@/lib/hide-why";
import { PracticeSwitch } from "./Practice";
import type { BaseRate } from "@/lib/base-rate";

const DEFAULT_HORIZON = 5;

/**
 * The base rate under the horizon radios: one line per stored horizon, all in one grid cell, so the cell is as tall as
 * the tallest and picking another horizon moves nothing. CSS shows the line whose radio is checked (:has); without
 * :has, the default horizon's. Hidden (visibility, so out of the accessibility tree too) for a call it does not answer:
 * one against a benchmark, or about another instrument than the matching days are.
 */
function BaseRateLines({ base, instruments }: { base: BaseRate; instruments: string[] }) {
  return (
    <div className="call__base" data-testid="call-base">
      {base.lines.map((l) => (
        <p key={l.horizon} className="call__base-line field__hint" data-horizon={l.horizon}
          data-default={l.horizon === DEFAULT_HORIZON ? "" : undefined} data-testid="call-base-line">
          {instruments.length > 1 ? `${base.instrument}: ` : ""}{l.text}
        </p>
      ))}
    </div>
  );
}

export interface YourCallProps {
  /** The day and card the call is made from: a recorded call opens their explanations. */
  date: string;
  cardId: string;
  /** What this card's call can be about; no instruments when it has none. */
  target: CallTarget;
  /** The close a call written now would start at, from the pack, while it is still ahead. */
  startsAt?: { date: string; close: string } | null;
  /** The card's day is over (lib/calls.ts, dayIsOver): a call recorded now is about now, not about that day. */
  over?: boolean;
  /** The card first asks why it moved (components/NameCause.tsx), so the form says what recording does, not what to ask oneself. */
  asked?: boolean;
  /** Nothing written, held back, or written by code: what recording shows is the rest of the card, not an explanation. */
  noCause?: boolean;
  /** Funds to suggest as a benchmark. */
  benchmarks: string[];
  /** False on the synthetic copy: the form shows, disabled, with a note. */
  enabled: boolean;
  /**
   * An invited reader: the form shows, disabled and without its button, under
   * a line saying calls are the owner's. The server refuses a reader's call
   * too (app/calls/actions.ts), and so does row level security.
   */
  readerOnly?: boolean;
  /** How often days like this rose, by horizon, for the form to show under the horizon picked (lib/base-rate.ts). */
  base?: BaseRate | null;
}

const DIRECTION_TEXT = [
  ["up", "Up"],
  ["down", "Down"],
  ["over", "Beats a benchmark"],
  ["under", "Trails a benchmark"],
] as const;

/**
 * On a day that is over a call is about now, not about the card's day: the form is folded shut, so the card asks one
 * question. Open once it has an answer to show: a refusal of a call sent before the page's code ran is never behind it.
 */
function FromNow({ over, open, children }: { over: boolean; open: boolean; children: React.ReactNode }) {
  if (!over) return children;
  return (
    <details className="fold" data-testid="call-fold" open={open || undefined}>
      <summary>Make a call from now</summary>
      {children}
    </details>
  );
}

/**
 * What came of a sending: the server's answer; none ("lost"), and then nobody knows whether the call was stored; or that
 * the site was updated since the page was opened and no longer knows its form ("updated"): nothing ran, nothing is stored.
 */
type Answer = CallState | { status: "lost" } | { status: "updated" };

/** Nothing chosen or typed: every field as the form is first drawn, and as it stands once a call was recorded. */
const untouched = (form: HTMLFormElement) =>
  [...form.querySelectorAll("input")].every((f) => (f.type === "radio" ? f.checked === f.defaultChecked : f.value === f.defaultValue));

/** The first field at fault, in the form's own order: of a row of radios, the one chosen or else the first. */
function fieldAtFault(form: HTMLFormElement, errors: CallErrors): HTMLInputElement | null {
  for (const k of FORM_FIELDS) {
    if (!errors[k]) continue;
    const all = [...form.querySelectorAll<HTMLInputElement>(`[name="${k}"]:not([type="hidden"])`)];
    if (all.length > 0) return all.find((f) => f.checked) ?? all[0]!;
  }
  return null;
}

/**
 * After an answer: the reader goes to the first field at fault, or stays on the button, where the words are. Only while
 * they are still in the form or nowhere (Safari gives a pressed button no focus): whoever went elsewhere is left alone.
 * A second press after a call was recorded finds the form empty: what matters then is that it was recorded, not the field.
 */
function goToAnswer(form: HTMLFormElement, status: HTMLElement, answer: Answer, wasRecorded: boolean) {
  const at = document.activeElement;
  if (at && at !== document.body && !(at instanceof HTMLDialogElement) && !form.contains(at)) return;
  const field = answer.status === "invalid" && !(wasRecorded && untouched(form)) ? fieldAtFault(form, answer.errors) : null;
  if (field) {
    for (let d = field.closest("details"); d; d = d.parentElement?.closest("details") ?? null) d.open = true;
    field.focus({ preventScroll: true });
    // Its words with it, then the field itself where both are taller than the screen.
    field.closest(".choice, .field")?.scrollIntoView({ block: "nearest" });
    field.scrollIntoView({ block: "nearest" });
    return;
  }
  form.querySelector<HTMLElement>('button[type="submit"]')?.focus({ preventScroll: true });
  status.scrollIntoView({ block: "nearest" });
}

/**
 * Your call: before reading why, say where it goes next. A server-rendered
 * form posting to a Server Action, so it works without JavaScript; the
 * database decides whether it is kept.
 *
 * Once the page's code runs it does the sending itself (`send`), for two things a posted form can't do: a second
 * sending while one is under way is dropped, not queued, as a call can't be undone; and a sending that gets no answer
 * leaves the form as it was, and says that nobody knows.
 */
export function YourCall({ date, cardId, target, startsAt, over = false, asked = false, noCause = false, benchmarks, enabled, readerOnly = false, base: known = null }: YourCallProps) {
  const { instruments } = target;
  // What followed days like the card's answers a call made on that day, not one that starts now: it stays above, in its own section.
  const base = over ? null : known;
  // The answer the page came back with, when the browser itself posted the form.
  const [posted, action] = useActionState<CallState, FormData>(recordCall, IDLE);
  // The last answer to a sending made on this page.
  const [answer, setAnswer] = useState<Answer | null>(null);
  const [sending, setSending] = useState(false);
  // Every call recorded here, in words: a recorded call can't be undone, so no later answer takes its line away.
  const [recorded, setRecorded] = useState<string[]>([]);
  const wasRecorded = posted.status === "saved" || recorded.length > 0;
  const underWay = useRef(false);
  const formRef = useRef<HTMLFormElement>(null);
  const statusRef = useRef<HTMLDivElement>(null);
  const id = useId();

  // Said at the moment of saving: the pack's next close while it is ahead, else "the next market close".
  const recordedText = (row: CallRow) =>
    `${callText(row)}. It starts at ${startsAt && Date.now() < Date.parse(startsAt.close) ? `the close of ${mediumDate(startsAt.date)}` : "the next market close"}.`;

  const send = (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (underWay.current) return;
    underWay.current = true;
    const form = e.currentTarget, values = new FormData(form);
    // The fields are switched off while it is sent, and a field switched off drops the focus: the button keeps it.
    if (form.contains(document.activeElement)) form.querySelector<HTMLElement>('button[type="submit"]')?.focus({ preventScroll: true });
    setSending(true);
    recordCall(IDLE, values).catch((e): Answer => ({ status: isUnrecognizedActionError(e) ? "updated" : "lost" })).then((a) => {
      if (a.status === "saved") { const said = recordedText(a.row); setRecorded((all) => [...all, said]); }
      setAnswer(a);
      setSending(false);
    });
  };
  // Emptied in the same step as the answer is shown, and only then may another be sent: a second press finds an empty form.
  useLayoutEffect(() => {
    if (answer?.status === "saved") formRef.current?.reset();
  }, [answer]);
  useEffect(() => { if (!sending) underWay.current = false; }, [sending]);

  useEffect(() => {
    const now = answer ?? posted;
    // An explanation that opens now takes the reader to it (components/WhyGate.tsx): one hand gives the focus.
    let opens = false;
    if (now.status === "saved") {
      opens = document.documentElement.hasAttribute("data-hide-why") && !revealedOn(date).has(cardId);
      // The call is written: this card's explanation may show. The day's own story opens once every card is open
      // (lib/hide-why.ts), so a call never gives away the cards not yet called.
      reveal(date, [cardId]);
      window.dispatchEvent(new CustomEvent<CallRecordedDetail>(CALL_RECORDED, { detail: { date, cardId } }));
    }
    // Only after a sending made here: a page that came back whole gives the focus itself (components/DetailPanel.tsx).
    if (answer && !opens && formRef.current && statusRef.current) goToAnswer(formRef.current, statusRef.current, answer, wasRecorded);
  }, [answer, posted, date, cardId, wasRecorded]);

  if (instruments.length === 0) {
    return (
      <section className="call" aria-labelledby={`${id}-title`} data-testid="your-call">
        <h3 id={`${id}-title`}>Your call</h3>
        <p className="quiet-line">This card has no single fund or stock to make a call on.</p>
        <div className="call__practice"><PracticeSwitch /></div>
      </section>
    );
  }

  const last = answer ?? posted;
  const errors = last.status === "invalid" ? last.errors : {};
  const lines = [...(posted.status === "saved" ? [recordedText(posted.row)] : []), ...recorded];
  // Of the last sending only: what was recorded before it stays recorded, and stays said above it.
  const not = lines.length > 0 ? "Nothing more was recorded" : "Not recorded";
  // A page that came back with a refusal is drawn with what was chosen and typed. One sent from here never left.
  // An answer that is not one of the form's comes back with nothing chosen: a call can't be undone, so the form never
  // picks for a reader who has already answered.
  const typed = lines.length === 0 && (posted.status === "invalid" || posted.status === "refused") ? posted.values ?? {} : {};
  const first = instruments[0]!;
  const defaultBench = target.benchmark ?? (first === "SPY" ? "" : "SPY");
  const directions = target.relativeOnly ? DIRECTION_TEXT.filter(([v]) => v === "over" || v === "under") : DIRECTION_TEXT;
  const name = (t: string) => (target.notes?.[t] ? `${t} (${target.notes[t]})` : t);
  const err = (k: keyof typeof errors) =>
    errors[k] ? <p className="field__error" id={`${id}-${k}-error`}>{errors[k]}</p> : null;
  const described = (k: keyof typeof errors, hint?: string) =>
    [hint, errors[k] ? `${id}-${k}-error` : null].filter(Boolean).join(" ") || undefined;
  const off = !enabled || readerOnly;

  const canRecord = enabled && !readerOnly;
  const opens = asked && canRecord ? `Recording a call also shows the ${noCause ? "rest of this card" : "explanation"}.` : null;

  return (
    <section className="call" aria-labelledby={`${id}-title`} data-testid="your-call">
      <h3 id={`${id}-title`}>Your call</h3>
      {over ? (
        <p className="quiet-line" data-testid="call-ask">
          This day is over.{canRecord && <> A call recorded now starts at the next market close, so it is about{" "}
            {instruments.join(" or ")} from now, not from {mediumDate(date)}.</>}
        </p>
      ) : (opens || !asked) && <p className="quiet-line" data-testid="call-ask">{opens ?? `Before ${noCause ? "you read on" : "reading why"}: where does it go from here?`}</p>}
      <div className="call__practice"><PracticeSwitch /></div>
      {readerOnly ? (
        <p className="call__off" data-testid="call-reader">
          Making calls is for the app’s owner, so the form is switched off.
        </p>
      ) : !enabled && (
        <p className="call__off" data-testid="call-disabled">
          Calls are recorded only on the live site. This copy shows synthetic data, so the form is switched off.
        </p>
      )}
      <FromNow over={over} open={last.status !== "idle"}>
      {over && opens && <p className="quiet-line">{opens}</p>}
      <form ref={formRef} action={action} onSubmit={send} className="call__form" noValidate>
        <fieldset className="call__fields" disabled={off || sending}>
          <legend className="visually-hidden">Your call</legend>
          {/* The server works out again what this card's call can be about, from the stored pack. */}
          <input type="hidden" name="date" value={date} />
          <input type="hidden" name="card" value={cardId} />
          {instruments.length === 1 ? (
            <input type="hidden" name="instrument" value={first} />
          ) : (
            <fieldset className="choice">
              <legend>About</legend>
              {instruments.map((t, i) => (
                <label key={t} className="choice__item">
                  <input type="radio" name="instrument" value={t} aria-describedby={described("instrument")} defaultChecked={typed.instrument ? t === typed.instrument : i === 0} data-off-base={base && t !== base.instrument ? "" : undefined} /> {name(t)}
                </label>
              ))}
              {err("instrument")}
            </fieldset>
          )}

          <fieldset className="choice">
            <legend>{instruments.length === 1 ? `${name(first)} from ${over ? "now" : "here"}` : "Direction"}</legend>
            {directions.map(([v, label]) => (
              <label key={v} className="choice__item">
                <input type="radio" name="direction" value={v} aria-describedby={described("direction")} defaultChecked={typed.direction === v} data-off-base={base && (v === "over" || v === "under") ? "" : undefined} /> {label}
              </label>
            ))}
            {err("direction")}
          </fieldset>

          <div className="field call__bench">
            <label htmlFor={`${id}-bench`}>Benchmark</label>
            <p className="field__hint" id={`${id}-bench-hint`}>Only for a call against a benchmark: the fund it beats or trails.</p>
            <input
              id={`${id}-bench`} name="benchmark" type="text" defaultValue={typed.benchmark ?? defaultBench} list={`${id}-funds`}
              autoCapitalize="characters" spellCheck={false} maxLength={40}
              aria-invalid={errors.benchmark ? true : undefined} aria-describedby={described("benchmark", `${id}-bench-hint`)}
            />
            <datalist id={`${id}-funds`}>{benchmarks.map((b) => <option key={b} value={b} />)}</datalist>
            {err("benchmark")}
          </div>

          <fieldset className="choice">
            <legend>Over the next</legend>
            {HORIZONS.map((h) => (
              <label key={h} className="choice__item">
                <input type="radio" name="horizon" value={h} aria-describedby={described("horizon")} defaultChecked={typed.horizon ? String(h) === typed.horizon : h === DEFAULT_HORIZON} /> {h} trading {h === 1 ? "day" : "days"}
              </label>
            ))}
            {err("horizon")}
          </fieldset>
          {base && <BaseRateLines base={base} instruments={instruments} />}

          <div className="field">
            <label htmlFor={`${id}-reason`}>Reason, in a line</label>
            <input
              id={`${id}-reason`} name="reason" type="text" maxLength={REASON_MAX} required defaultValue={typed.reason}
              aria-invalid={errors.reason ? true : undefined} aria-describedby={described("reason")}
            />
            {err("reason")}
          </div>

          <details className="call__cause">
            <summary>Cause type <span className="field__hint">(optional)</span></summary>
            <fieldset className="choice">
              <legend className="visually-hidden">Cause type</legend>
              <label className="choice__item"><input type="radio" name="cause_type" value="none" aria-describedby={described("cause_type")} defaultChecked={!typed.cause_type || typed.cause_type === "none"} /> None</label>
              {CALL_CAUSE_TYPES.map((c) => (
                <label key={c} className="choice__item">
                  <input type="radio" name="cause_type" value={c} aria-describedby={described("cause_type")} defaultChecked={typed.cause_type === c} /> {causeTypeText(c)}
                </label>
              ))}
              {err("cause_type")}
            </fieldset>
          </details>

          <p className="field__hint" data-testid="call-fixed">
            A recorded call can’t be edited or deleted. To change your mind, record a new one.
          </p>
        </fieldset>
        {/* Outside the fields, so it keeps the focus while a call is sent. */}
        {!readerOnly && (
          <button type="submit" className="button button--primary" disabled={off} aria-disabled={sending || undefined}>{sending ? "Recording…" : "Record my call"}</button>
        )}
      </form>
      </FromNow>

      {/* role=status from the first render, so the confirmation is announced although focus then moves to "Why it moved". */}
      <div ref={statusRef} role="status" aria-live="polite" className="call__status" data-testid="call-status">
        {lines.map((l, i) => (
          <p key={i} className="call__saved" data-testid="call-saved">Recorded: {l}{i === lines.length - 1 && <>{" "}<Link href="/calls">See your calls</Link></>}</p>
        ))}
        {/* Away while a sending is under way, so the same words are said again when the next answer is the same. */}
        {!sending && last.status === "invalid" && (
          <p className="call__refused" data-testid="call-not">
            {not}: something in the form is missing or can’t be used.{instruments.length === 1 && errors.instrument && ` ${errors.instrument}`}
          </p>
        )}
        {!sending && last.status === "refused" && !last.unknown && (
          <div role="alert" className="call__refused" data-testid="call-not">
            <p>{not}. {last.message}</p>
            {last.detail && <p className="field__hint">The database said: “{last.detail}”</p>}
          </div>
        )}
        {/* Only for the one failure Next names as this: the reason stays in its field, to be copied, and nothing reloads by itself. */}
        {!sending && last.status === "updated" && (
          <p role="alert" className="call__refused" data-testid="call-not">
            {not}: the site has been updated since you opened this page. Copy your reason, reload the page and record it again.
          </p>
        )}
        {!sending && (last.status === "lost" || (last.status === "refused" && last.unknown)) && (
          <p role="alert" className="call__refused" data-testid="call-lost">
            No answer came, so it isn’t known whether this call was recorded.{" "}
            {/* In a tab of its own: what was typed here stays. */}
            <a href="/calls" target="_blank" rel="noopener">Look at your calls (opens a new tab)</a> before you send it again.
          </p>
        )}
      </div>
    </section>
  );
}
