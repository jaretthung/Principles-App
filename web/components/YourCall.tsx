"use client";
import Link from "next/link";
import { useActionState, useEffect, useId, useState } from "react";
import { recordCall } from "@/app/calls/actions";
import { CALL_CAUSE_TYPES, HORIZONS, IDLE, REASON_MAX, callText, causeTypeText, type CallState, type CallTarget } from "@/lib/calls";
import { mediumDate } from "@/lib/format";
import { CALL_RECORDED, DAY_KEY, HIDE_WHY_KEY, reveal, setHideWhy, type CallRecordedDetail } from "@/lib/hide-why";

export interface YourCallProps {
  /** The day and card the call is made from: a recorded call opens their explanations. */
  date: string;
  cardId: string;
  /** What this card's call can be about; no instruments when it has none. */
  target: CallTarget;
  /** The close a call written now would start at, from the pack, while it is still ahead. */
  startsAt?: { date: string; close: string } | null;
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
}

const DIRECTION_TEXT = [
  ["up", "Up"],
  ["down", "Down"],
  ["over", "Beats a benchmark"],
  ["under", "Trails a benchmark"],
] as const;

/**
 * Your call: before reading why, say where it goes next. A server-rendered
 * form posting to a Server Action, so it works without JavaScript; the
 * database decides whether it is kept.
 */
export function YourCall({ date, cardId, target, startsAt, benchmarks, enabled, readerOnly = false }: YourCallProps) {
  const { instruments } = target;
  const [state, action, pending] = useActionState<CallState, FormData>(recordCall, IDLE);
  const id = useId();
  const [hide, setHide] = useState<boolean | null>(null);
  useEffect(() => {
    try { setHide(localStorage.getItem(HIDE_WHY_KEY) === "1"); } catch { setHide(false); }
  }, []);
  useEffect(() => {
    if (state.status !== "saved") return;
    // The call is written: this card's explanation and the day's own may show.
    reveal(date, [cardId, DAY_KEY]);
    window.dispatchEvent(new CustomEvent<CallRecordedDetail>(CALL_RECORDED, { detail: { date, cardId } }));
  }, [state, date, cardId]);

  if (instruments.length === 0) {
    return (
      <section className="call" aria-labelledby={`${id}-title`} data-testid="your-call">
        <h3 id={`${id}-title`}>Your call</h3>
        <p className="quiet-line">This card has no single fund or stock to make a call on.</p>
      </section>
    );
  }

  const errors = state.status === "invalid" ? state.errors : {};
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

  return (
    <section className="call" aria-labelledby={`${id}-title`} data-testid="your-call">
      <h3 id={`${id}-title`}>Your call</h3>
      <p className="quiet-line">Before reading why: where does it go from here?</p>
      {hide !== null && !readerOnly && (
        <label className="call__hide">
          <input
            type="checkbox" checked={hide} data-testid="hide-why"
            onChange={(e) => { setHide(e.target.checked); setHideWhy(e.target.checked); }}
          />{" "}
          Hide the explanation until I’ve written my call
        </label>
      )}
      {readerOnly ? (
        <p className="call__off" data-testid="call-reader">
          You’re signed in as an invited reader. Making calls is for the app’s owner, so the form is switched off.
        </p>
      ) : !enabled && (
        <p className="call__off" data-testid="call-disabled">
          Calls are recorded only on the live site. This copy shows synthetic data, so the form is switched off.
        </p>
      )}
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
                  <input type="radio" name="instrument" value={t} defaultChecked={i === 0} /> {name(t)}
                </label>
              ))}
              {err("instrument")}
            </fieldset>
          )}

          <fieldset className="choice" aria-describedby={described("direction")}>
            <legend>{instruments.length === 1 ? `${name(first)} from here` : "Direction"}</legend>
            {directions.map(([v, label]) => (
              <label key={v} className="choice__item">
                <input type="radio" name="direction" value={v} /> {label}
              </label>
            ))}
            {err("direction")}
          </fieldset>

          <div className="field call__bench">
            <label htmlFor={`${id}-bench`}>Benchmark</label>
            <p className="field__hint" id={`${id}-bench-hint`}>Only for a call against a benchmark: the fund it beats or trails.</p>
            <input
              id={`${id}-bench`} name="benchmark" type="text" defaultValue={defaultBench} list={`${id}-funds`}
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
                <input type="radio" name="horizon" value={h} defaultChecked={h === 5} /> {h} {h === 1 ? "session" : "sessions"}
              </label>
            ))}
            {err("horizon")}
          </fieldset>

          <div className="field">
            <label htmlFor={`${id}-reason`}>Reason, in a line</label>
            <input
              id={`${id}-reason`} name="reason" type="text" maxLength={REASON_MAX} required
              aria-invalid={errors.reason ? true : undefined} aria-describedby={described("reason")}
            />
            {err("reason")}
          </div>

          <details className="call__cause">
            <summary>Cause type <span className="field__hint">(optional)</span></summary>
            <fieldset className="choice" aria-describedby={described("cause_type")}>
              <legend className="visually-hidden">Cause type</legend>
              <label className="choice__item"><input type="radio" name="cause_type" value="none" defaultChecked /> None</label>
              {CALL_CAUSE_TYPES.map((c) => (
                <label key={c} className="choice__item">
                  <input type="radio" name="cause_type" value={c} /> {causeTypeText(c)}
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

      <div aria-live="polite" className="call__status" data-testid="call-status">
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
