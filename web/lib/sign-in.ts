/**
 * The emailed six-digit code, as two steps: ask for a code, then enter it.
 *
 * Kept apart from the server actions (app/sign-in/actions.ts) and given its
 * Supabase client as an argument, so every state can be tested without a
 * project, a network or Next.js.
 *
 * What the reader is told never depends on whether an address has an account.
 * Supabase answers an unknown address differently from a known one, and its
 * per-address "too many emails" limit only ever fires for known addresses, so
 * all of those read the same "if that address has an account" message. The
 * per-connection rate limit and a wrong or expired code are the same for every
 * address, so those get their own plain messages. The real reason is logged on
 * the server (code and status only, never the address) for the owner.
 */
import { safeNext } from "./auth-shared";

export type SignInState =
  | { step: "email"; email: string; error?: string; notice?: string; attempt: number }
  | { step: "code"; email: string; error?: string; notice: string; attempt: number };

export const INITIAL: SignInState = { step: "email", email: "", attempt: 0 };

export const MSG = {
  emailFormat: "Enter your email address, like name@example.com.",
  sent: (email: string) => `If ${email} has an account, we’ve emailed it a six-digit code.`,
  resent: (email: string) =>
    `If ${email} has an account, a new code is on its way, unless one was sent in the last minute: then use that one.`,
  codeFormat: "Enter the six digits from the email.",
  wrongOrExpired: "That code is wrong or has expired. Check it is the newest code, or send a new one.",
  tooManyRequests: "Too many requests from this connection. Wait a few minutes, then try again.",
  tooManyTries: "Too many tries. Wait a few minutes, then try again with the newest code.",
  unavailable: "Sign-in isn’t working right now. Try again in a few minutes.",
  signedOut: "You’re signed out.",
} as const;

/**
 * Messages about what was typed. Only these mark the field invalid; the
 * others (too many requests or tries, sign-in unavailable) are about the
 * service, so a correct address or code must not be shown as wrong.
 */
const FIELD_ERRORS: readonly string[] = [MSG.emailFormat, MSG.codeFormat, MSG.wrongOrExpired];
export const isFieldError = (error: string | undefined) => error !== undefined && FIELD_ERRORS.includes(error);

/** The parts of a Supabase client this flow uses. */
export interface OtpClient {
  auth: {
    signInWithOtp(args: { email: string; options: { shouldCreateUser: boolean } }): Promise<{ error: AuthErrorLike | null }>;
    verifyOtp(args: { email: string; token: string; type: "email" }): Promise<{ data: { session: unknown } | null; error: AuthErrorLike | null }>;
  };
}

export interface AuthErrorLike {
  name?: string;
  code?: string;
  status?: number;
  message?: string;
}

/** Plain address check: one @, something either side, a dot in the domain. Supabase does the real check. */
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function normaliseEmail(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const email = raw.trim();
  return email.length <= 320 && EMAIL.test(email) ? email : null;
}

/** "123 456", "123-456" and pasted text with spaces read as the six digits; anything else is null. */
export function normaliseCode(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const digits = raw.replace(/[\s-]/g, "");
  return /^\d{6}$/.test(digits) ? digits : null;
}

const isRateLimited = (e: AuthErrorLike) => e.code === "over_request_rate_limit" || (e.status === 429 && e.code !== "over_email_send_rate_limit");

function log(step: string, e: AuthErrorLike) {
  // Code and status only: never the address or the code.
  console.warn(`[sign-in] ${step}: ${e.code ?? "no code"} (${e.status ?? "no status"})`);
}

/** Step 1, or "send a new code" from step 2. */
export async function requestCode(db: OtpClient, prev: SignInState, form: FormData): Promise<SignInState> {
  const attempt = prev.attempt + 1;
  const resend = form.get("intent") === "resend";
  const email = normaliseEmail(form.get("email"));
  if (!email) {
    return { step: "email", email: String(form.get("email") ?? "").trim(), error: MSG.emailFormat, attempt };
  }

  // A problem that is the same for every address: stay on the current step and say so.
  const stay = (error: string): SignInState =>
    resend ? { step: "code", email, notice: MSG.sent(email), error, attempt } : { step: "email", email, error, attempt };

  let error: AuthErrorLike | null;
  try {
    ({ error } = await db.auth.signInWithOtp({ email, options: { shouldCreateUser: false } }));
  } catch (e) {
    log("request", { code: "network", message: String(e) });
    return stay(MSG.unavailable);
  }

  if (error) {
    log("request", error);
    if (isRateLimited(error)) return stay(MSG.tooManyRequests);
    // Supabase could not be reached at all: the same for every address.
    if (error.name === "AuthRetryableFetchError") return stay(MSG.unavailable);
    // Anything else (no such account, sign-ups off, the per-address email
    // limit, a failed send) reads exactly like success, so the page never
    // says whether the address has an account.
  }
  return { step: "code", email, notice: resend ? MSG.resent(email) : MSG.sent(email), attempt };
}

export type VerifyResult = { ok: true; next: string } | { ok: false; state: SignInState };

/** Step 2. On success the client has stored the session in cookies; the caller redirects to `next`. */
export async function verifyCode(db: OtpClient, prev: SignInState, form: FormData): Promise<VerifyResult> {
  const attempt = prev.attempt + 1;
  const email = normaliseEmail(form.get("email"));
  if (!email) return { ok: false, state: { step: "email", email: "", error: MSG.emailFormat, attempt } };
  const notice = prev.step === "code" ? prev.notice : MSG.sent(email);
  const fail = (error: string): VerifyResult => ({ ok: false, state: { step: "code", email, notice, error, attempt } });

  const token = normaliseCode(form.get("code"));
  if (!token) return fail(MSG.codeFormat);

  try {
    const { data, error } = await db.auth.verifyOtp({ email, token, type: "email" });
    if (error) {
      log("verify", error);
      if (error.status === 429 || error.code === "over_request_rate_limit") return fail(MSG.tooManyTries);
      if (error.name === "AuthRetryableFetchError" || (error.status !== undefined && error.status >= 500)) return fail(MSG.unavailable);
      // otp_expired covers both a wrong and an expired code; Supabase does not tell them apart.
      return fail(MSG.wrongOrExpired);
    }
    if (!data?.session) return fail(MSG.unavailable);
  } catch (e) {
    log("verify", { code: "network", message: String(e) });
    return fail(MSG.unavailable);
  }
  return { ok: true, next: safeNext(form.get("next")) };
}
