/**
 * Guest sign-in: one shared account, opened with a password the owner hands
 * out. The guest types only the password; the address is the server's
 * (GUEST_EMAIL, lib/config.ts guestEmail), so this path cannot be aimed at
 * any other account. The account is on the invite list, so it reads as an
 * invited reader: everything to read, nothing to record.
 *
 * Kept apart from the server action (app/sign-in/actions.ts) and given its
 * Supabase client as an argument, like lib/sign-in.ts, so every outcome can be
 * tested without a project, a network or Next.js. The reason a sign-in failed
 * is logged on the server, code and status only: never the password, never
 * the address.
 */
import { safeNext } from "./auth-shared";
import { MSG, type AuthErrorLike } from "./sign-in";

export type GuestState = { error?: string; attempt: number };

export const GUEST_INITIAL: GuestState = { attempt: 0 };

export const GUEST_MSG = {
  /** No guest account set up (GUEST_EMAIL unset, or the synthetic copy): a page drawn before it was switched off. */
  off: "Guest access isn’t switched on.",
  empty: "Enter the guest password.",
  wrong: "That guest password is wrong. Check it with the person who gave it to you.",
} as const;

/** The longest password the form sends on: anything longer cannot be the guest password. */
export const GUEST_PASSWORD_MAX = 200;

/**
 * Messages about what was typed. Only these mark the field invalid; too many
 * requests and sign-in being down are about the service, not the password.
 */
export const isGuestFieldError = (error: string | undefined) => error === GUEST_MSG.empty || error === GUEST_MSG.wrong;

/** The part of a Supabase client this flow uses. */
export interface PasswordClient {
  auth: {
    signInWithPassword(args: { email: string; password: string }): Promise<{ data: { session: unknown } | null; error: AuthErrorLike | null }>;
  };
}

export type GuestResult = { ok: true; next: string } | { ok: false; state: GuestState };

function log(e: AuthErrorLike) {
  // Code and status only: never the password or the address.
  console.warn(`[sign-in] guest: ${e.code ?? "no code"} (${e.status ?? "no status"})`);
}

/**
 * Sign in as the guest. `email` is the server's guest address, never the
 * form's. The password is taken exactly as typed (no trimming): from 1 to
 * GUEST_PASSWORD_MAX characters, else no request is made.
 */
export async function guestSignIn(db: PasswordClient, email: string, prev: GuestState, form: FormData): Promise<GuestResult> {
  const attempt = prev.attempt + 1;
  const fail = (error: string): GuestResult => ({ ok: false, state: { error, attempt } });

  const raw = form.get("password");
  const password = typeof raw === "string" ? raw : "";
  if (password.length === 0) return fail(GUEST_MSG.empty);
  // Counted in characters, as a person types them, not in UTF-16 units.
  if (Array.from(password).length > GUEST_PASSWORD_MAX) return fail(GUEST_MSG.wrong);

  try {
    const { data, error } = await db.auth.signInWithPassword({ email, password });
    if (error) {
      log(error);
      if (error.code === "invalid_credentials") return fail(GUEST_MSG.wrong);
      if (error.status === 429 || error.code === "over_request_rate_limit") return fail(MSG.tooManyRequests);
      // Anything else (Supabase unreachable or failing, the account not set up as expected) is not about the password.
      return fail(MSG.unavailable);
    }
    if (!data?.session) {
      log({ code: "no session" });
      return fail(MSG.unavailable);
    }
  } catch (e) {
    log({ code: "network", message: String(e) });
    return fail(MSG.unavailable);
  }
  return { ok: true, next: safeNext(form.get("next")) };
}
