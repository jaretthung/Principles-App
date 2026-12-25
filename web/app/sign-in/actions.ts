"use server";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { createClient, createStatelessClient } from "@/lib/supabase/server";
import { googleOrigin, guestEmail, readConfig } from "@/lib/config";
import { CALLBACK_PATH, NEXT_COOKIE, safeNext } from "@/lib/auth-shared";
import { requestCode, verifyCode, INITIAL, type SignInState } from "@/lib/sign-in";
import { GUEST_MSG, guestSignIn, type GuestState } from "@/lib/guest";

/**
 * The sign-in form's one action. The button pressed says which step:
 * "request" and "resend" email a code, "verify" checks it, "restart" goes
 * back to the email step. Next.js checks that Server Actions come from this
 * site, so another site cannot post to them.
 */
export async function signInAction(prev: SignInState, form: FormData): Promise<SignInState> {
  if (readConfig().mode !== "supabase") return INITIAL;
  const intent = form.get("intent");
  if (intent === "restart") return { ...INITIAL, email: prev.email, attempt: prev.attempt + 1 };
  if (intent === "verify") {
    // The cookie client: a correct code stores the session in this browser's cookies.
    const result = await verifyCode(await createClient(), prev, form);
    if (result.ok) redirect(result.next);
    return result.state;
  }
  return requestCode(createStatelessClient(), prev, form);
}

/**
 * "Enter as guest". The address is the server's (GUEST_EMAIL), never the
 * form's, and never a fallback: with no guest account set up, or on fixtures,
 * nothing is sent to Supabase and the form says guest access is off. A correct password stores
 * the session in this browser's cookies (the cookie client); after that the
 * gate decides, as for any account: one not on the invite list goes to
 * /not-invited.
 */
export async function guestAction(prev: GuestState, form: FormData): Promise<GuestState> {
  const email = guestEmail();
  if (!email) return { error: GUEST_MSG.off, attempt: prev.attempt + 1 };
  const result = await guestSignIn(await createClient(), email, prev, form);
  if (result.ok) redirect(result.next);
  return result.state;
}

/** Signs out this browser only: a shared guest account's other browsers stay signed in. */
export async function signOutAction(): Promise<void> {
  if (readConfig().mode === "supabase") {
    const db = await createClient();
    // Ends this browser's session; the cookies are cleared through the client.
    await db.auth.signOut({ scope: "local" });
  }
  redirect("/sign-in?signed_out=1");
}

/**
 * "Continue with Google". Asks Supabase for Google's sign-in address with
 * PKCE: the cookie client stores the code verifier in this browser's
 * cookies, and /auth/callback trades the returned code for a session with
 * it. The return address is built from SITE_URL only (googleOrigin), never
 * from the request; on a preview, with SITE_URL unset or with GOOGLE_SIGN_IN
 * not on, there is no Google sign-in and this goes back to the sign-in page.
 */
export async function googleAction(form: FormData): Promise<void> {
  const origin = googleOrigin();
  if (!origin) redirect("/sign-in");
  const db = await createClient();
  const { data, error } = await db.auth.signInWithOAuth({
    provider: "google",
    // select_account: someone with several Google accounts picks the invited one,
    // rather than being signed in silently with whichever is current.
    options: { redirectTo: `${origin}${CALLBACK_PATH}`, queryParams: { prompt: "select_account" } },
  });
  if (error || !data?.url) {
    console.warn(`[sign-in] google: ${error?.code ?? "no url"} (${error?.status ?? "no status"})`);
    redirect("/sign-in?google=failed");
  }
  (await cookies()).set(NEXT_COOKIE, safeNext(form.get("next")), {
    httpOnly: true, sameSite: "lax", secure: origin.startsWith("https:"), path: CALLBACK_PATH, maxAge: 600,
  });
  redirect(data.url);
}
