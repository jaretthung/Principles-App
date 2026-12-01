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
import { GOOGLE_FAILED } from "@/lib/auth-shared";

type Action = (prev: SignInState, form: FormData) => Promise<SignInState>;

/** The Google form's id: its button sits in the main form's layout but submits this form. */
export const GOOGLE_FORM = "google-sign-in";

export function SignInForm({
  action, next, signedOut, google, googleFailed,
}: {
  action: Action;
  next?: string;
  signedOut?: boolean;
  /** Present only where Google sign-in is on (production or localhost, with SITE_URL set). */
  google?: (form: FormData) => Promise<void>;
  /** Google sign-in came back without a session. */
  googleFailed?: boolean;
}) {
  const [state, formAction, pending] = useActionState(action, INITIAL);
  const field = useRef<HTMLInputElement>(null);

  // After a step changes or an error appears, put the cursor where the reader types next.
  useEffect(() => {
    if (state.attempt === 0) return;
    field.current?.focus();
    if (state.error) field.current?.select();
  }, [state.attempt, state.step, state.error]);

  return (
    <>
      <form action={formAction} className="sign-in" noValidate aria-labelledby="sign-in-title">
        <SignInFields
          state={state} pending={pending} next={next} signedOut={signedOut} fieldRef={field}
          google={google !== undefined} googleFailed={googleFailed}
        />
      </form>
      {/* A form of its own, so Enter in the email field still asks for a code;
          its button is drawn above, joined to it by the form attribute. */}
      {google && state.step === "email" && (
        <form id={GOOGLE_FORM} action={google} hidden>
          {next ? <input type="hidden" name="next" value={next} /> : null}
        </form>
      )}
    </>
  );
}

/** Google's "G", as its sign-in branding asks: the four-colour mark at its own proportions. */
function GoogleMark() {
  return (
    <svg className="button__mark" width="18" height="18" viewBox="0 0 48 48" aria-hidden="true" focusable="false">
      <path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z" />
      <path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z" />
      <path fill="#FBBC05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z" />
      <path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z" />
    </svg>
  );
}

export function SignInFields({
  state, pending = false, next, signedOut = false, fieldRef, google = false, googleFailed = false,
}: {
  state: SignInState;
  pending?: boolean;
  next?: string;
  signedOut?: boolean;
  fieldRef?: React.Ref<HTMLInputElement>;
  /** Draw "Continue with Google", which submits the separate form GOOGLE_FORM. */
  google?: boolean;
  googleFailed?: boolean;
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
      {googleFailed && state.attempt === 0 && (
        <p className="sign-in__notice" role="status" data-testid="google-failed">{GOOGLE_FAILED}</p>
      )}
      {google ? (
        <>
          <p className="sign-in__lede">
            Use the Google account your invite was sent to, or get a six-digit code by email. There’s no password.
          </p>
          <button type="submit" form={GOOGLE_FORM} className="button button--google" data-testid="google-sign-in">
            <GoogleMark />
            Continue with Google
          </button>
          <p className="sign-in__or">Or, with a code by email</p>
        </>
      ) : (
        <p className="sign-in__lede">We’ll email you a six-digit code to sign in with. There’s no password.</p>
      )}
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
