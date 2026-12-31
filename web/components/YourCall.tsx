"use client";
import Link from "next/link";
import { useActionState, useEffect, useId } from "react";
import { recordCall } from "@/app/calls/actions";
import { CALL_CAUSE_TYPES, HORIZONS, IDLE, REASON_MAX, callText, causeTypeText, type CallState, type CallTarget } from "@/lib/calls";
import { mediumDate } from "@/lib/format";
import { CALL_RECORDED, reveal, type CallRecordedDetail } from "@/lib/hide-why";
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
  /** Code wrote the brief: what recording shows is the rest of the card, not an explanation. */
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
 * Your call: before reading why, say where it goes next. A server-rendered
 * form posting to a Server Action, so it works without JavaScript; the
 * database decides whether it is kept.
 */
export function YourCall({ date, cardId, target, startsAt, over = false, asked = false, noCause = false, benchmarks, enabled, readerOnly = false, base: known = null }: YourCallProps) {
  const { instruments } = target;
  // What followed days like the card's answers a call made on that day, not one that starts now: it stays above, in its own section.
  const base = over ? null : known;
  const [state, action, pending] = useActionState<CallState, FormData>(recordCall, IDLE);
  const id = useId();
  useEffect(() => {
    if (state.status !== "saved") return;
    // The call is written: this card's explanation may show. The day's own story opens once every card is open
    // (lib/hide-why.ts), so a call never gives away the cards not yet called.
    reveal(date, [cardId]);
    window.dispatchEvent(new CustomEvent<CallRecordedDetail>(CALL_RECORDED, { detail: { date, cardId } }));
  }, [state, date, cardId]);

  if (instruments.length === 0) {
    return (
      <section className="call" aria-labelledby={`${id}-title`} data-testid="your-call">
        <h3 id={`${id}-title`}>Your call</h3>
        <p className="quiet-line">This card has no single fund or stock to make a call on.</p>
        <div className="call__practice"><PracticeSwitch /></div>
      </section>
    );
  }

  const errors = state.status === "invalid" ? state.errors : {};
  // After a refusal the form is redrawn with what was chosen and typed (React resets a form after its action).
  // An answer that is not one of the form's comes back with nothing chosen: a call can't be undone, so the form never
  // picks for a reader who has already answered.
  const typed = state.status === "invalid" || state.status === "refused" ? state.values ?? {} : {};
  const first = instruments[0]!;
  const defaultBench = target.benchmark ?? (first === "SPY" ? "" : "SPY");
  const directions = target.relativeOnly ? DIRECTION_TEXT.filter(([v]) => v === "over" || v === "under") : DIRECTION_TEXT;
  const name = (t: string) => (target.notes?.[t] ? `${t} (${target.notes[t]})` : t);
  // Said at the moment of saving: the pack's next close while it is ahead, else "the next market close".
  const startText = () =>
    startsAt && Date.now() < Date.parse(startsAt.close) ? `the close of ${mediumDate(startsAt.date)}` : "the next market close";
  const err = (k: keyof typeof errors) =>
    errors[k] ? <p className="field__error" id={`${id}-${k}-error`}>{errors[k]}</p> : null;
  const described = (k: keyof typeof errors, hint?: string) =>
    [hint, errors[k] ? `${id}-${k}-error` : null].filter(Boolean).join(" ") || undefined;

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
      ) : (opens || !asked) && <p className="quiet-line" data-testid="call-ask">{opens ?? "Before reading why: where does it go from here?"}</p>}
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
      <FromNow over={over} open={state.status !== "idle"}>
      {over && opens && <p className="quiet-line">{opens}</p>}
      <form action={action} className="call__form" noValidate>
        <fieldset className="call__fields" disabled={!enabled || readerOnly || pending}>
          <legend className="visually-hidden">Your call</legend>
          {/* The server works out again what this card's call can be about, from the stored pack. */}
          <input type="hidden" name="date" value={date} />
          <input type="hidden" name="card" value={cardId} />
          {instruments.length === 1 ? (
            <input type="hidden" name="instrument" value={first} />
          ) : (
            <fieldset className="choice" aria-describedby={described("instrument")}>
              <legend>About</legend>
              {instruments.map((t, i) => (
                <label key={t} className="choice__item">
                  <input type="radio" name="instrument" value={t} defaultChecked={typed.instrument ? t === typed.instrument : i === 0} data-off-base={base && t !== base.instrument ? "" : undefined} /> {name(t)}
                </label>
              ))}
              {err("instrument")}
            </fieldset>
          )}

          <fieldset className="choice" aria-describedby={described("direction")}>
            <legend>{instruments.length === 1 ? `${name(first)} from ${over ? "now" : "here"}` : "Direction"}</legend>
            {directions.map(([v, label]) => (
              <label key={v} className="choice__item">
                <input type="radio" name="direction" value={v} defaultChecked={typed.direction === v} data-off-base={base && (v === "over" || v === "under") ? "" : undefined} /> {label}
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

          <fieldset className="choice" aria-describedby={described("horizon")}>
            <legend>Over the next</legend>
            {HORIZONS.map((h) => (
              <label key={h} className="choice__item">
                <input type="radio" name="horizon" value={h} defaultChecked={typed.horizon ? String(h) === typed.horizon : h === DEFAULT_HORIZON} /> {h} trading {h === 1 ? "day" : "days"}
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
            <fieldset className="choice" aria-describedby={described("cause_type")}>
              <legend className="visually-hidden">Cause type</legend>
              <label className="choice__item"><input type="radio" name="cause_type" value="none" defaultChecked={!typed.cause_type || typed.cause_type === "none"} /> None</label>
              {CALL_CAUSE_TYPES.map((c) => (
                <label key={c} className="choice__item">
                  <input type="radio" name="cause_type" value={c} defaultChecked={typed.cause_type === c} /> {causeTypeText(c)}
                </label>
              ))}
              {err("cause_type")}
            </fieldset>
          </details>

          <p className="field__hint" data-testid="call-fixed">
            A recorded call can’t be edited or deleted. To change your mind, record a new one.
          </p>
          {!readerOnly && (
            <button type="submit" className="button button--primary">{pending ? "Recording…" : "Record my call"}</button>
          )}
        </fieldset>

      </form>
      </FromNow>

      {/* role=status from the first render, so the confirmation is announced although focus then moves to "Why it moved". */}
      <div role="status" aria-live="polite" className="call__status" data-testid="call-status">
        {state.status === "refused" && (
          <div role="alert" className="call__refused">
            <p>{state.message}</p>
            {state.detail && <p className="field__hint">The database said: “{state.detail}”</p>}
          </div>
        )}
        {state.status === "saved" && (
          <p className="call__saved">
            Recorded: {callText(state.row)}. It starts at {startText()}.{" "}
            <Link href="/calls">See your calls</Link>
          </p>
        )}
      </div>
    </section>
  );
}
