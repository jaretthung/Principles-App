"use client";
/**
 * The two-step sign-in form. `SignInForm` holds the state; `SignInFields`
 * draws a given state, so each state can be rendered and tested on its own.
 *
 * Accessibility: every field has a visible label; an error is announced as an
 * alert, tied to its field with aria-describedby, and focus returns to that
 * field. The field is marked aria-invalid only when the error is about what
 * was typed, not when the service refused or is down; the code field asks for the numeric keyboard and
 * offers the emailed code from the phone's autofill (one-time-code).
 */
import { useActionState, useEffect, useRef } from "react";
import { INITIAL, MSG, isFieldError, type SignInState } from "@/lib/sign-in";

type Action = (prev: SignInState, form: FormData) => Promise<SignInState>;

export function SignInForm({ action, next, signedOut }: { action: Action; next?: string; signedOut?: boolean }) {
  const [state, formAction, pending] = useActionState(action, INITIAL);
  const field = useRef<HTMLInputElement>(null);

  // After a step changes or an error appears, put the cursor where the reader types next.
  useEffect(() => {
    if (state.attempt === 0) return;
    field.current?.focus();
    if (state.error) field.current?.select();
  }, [state.attempt, state.step, state.error]);

  return (
    <form action={formAction} className="sign-in" noValidate aria-labelledby="sign-in-title">
      <SignInFields state={state} pending={pending} next={next} signedOut={signedOut} fieldRef={field} />
    </form>
  );
}

export function SignInFields({
  state, pending = false, next, signedOut = false, fieldRef,
}: {
  state: SignInState;
  pending?: boolean;
  next?: string;
  signedOut?: boolean;
  fieldRef?: React.Ref<HTMLInputElement>;
}) {
  const nextInput = next ? <input type="hidden" name="next" value={next} /> : null;

  if (state.step === "code") {
    return (
      <>
        <h1 id="sign-in-title">Enter your code</h1>
        <p className="sign-in__notice" role="status" data-testid="sign-in-notice">{state.notice}</p>
        <input type="hidden" name="email" value={state.email} />
        {nextInput}
        <div className="field">
          <label htmlFor="code">Six-digit code</label>
          <p id="code-hint" className="field__hint">It works once. Check spam if it hasn’t arrived after a few minutes.</p>
          {state.error && (
            <p id="code-error" key={`err-${state.attempt}`} className="field__error" role="alert" data-testid="sign-in-error">
              {state.error}
            </p>
          )}
          <input
            ref={fieldRef}
            id="code"
            name="code"
            className="field__code"
            type="text"
            inputMode="numeric"
            autoComplete="one-time-code"
            autoCapitalize="off"
            spellCheck={false}
            required
            aria-invalid={isFieldError(state.error) || undefined}
            aria-describedby={state.error ? "code-error code-hint" : "code-hint"}
            key={`code-${state.attempt}`}
          />
        </div>
        <button type="submit" name="intent" value="verify" className="button button--primary" aria-disabled={pending || undefined}>
          {pending ? "Checking…" : "Sign in"}
        </button>
        <div className="sign-in__alt">
          <button type="submit" name="intent" value="resend" className="button button--quiet">
            Send a new code
          </button>
          <button type="submit" name="intent" value="restart" className="button button--quiet">
            Use a different email
          </button>
        </div>
        <p className="field__hint">Only a few codes can be sent each hour, so wait a little before asking for another.</p>
      </>
    );
  }

  return (
    <>
      <h1 id="sign-in-title">Sign in</h1>
      {signedOut && state.attempt === 0 && (
        <p className="sign-in__notice" role="status" data-testid="sign-in-notice">{MSG.signedOut}</p>
      )}
      <p className="sign-in__lede">We’ll email you a six-digit code to sign in with. There’s no password.</p>
      {nextInput}
      <div className="field">
        <label htmlFor="email">Email address</label>
        {state.error && (
          <p id="email-error" key={`err-${state.attempt}`} className="field__error" role="alert" data-testid="sign-in-error">
            {state.error}
          </p>
        )}
        <input
          ref={fieldRef}
          id="email"
          name="email"
          type="email"
          autoComplete="email"
          autoCapitalize="off"
          spellCheck={false}
          required
          defaultValue={state.email}
          aria-invalid={isFieldError(state.error) || undefined}
          aria-describedby={state.error ? "email-error" : undefined}
          key={`email-${state.attempt}`}
        />
      </div>
      <button type="submit" name="intent" value="request" className="button button--primary" aria-disabled={pending || undefined}>
        {pending ? "Sending…" : "Email me a code"}
      </button>
    </>
  );
}
