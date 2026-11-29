"use server";
import { redirect } from "next/navigation";
import { createClient, createStatelessClient } from "@/lib/supabase/server";
import { readConfig } from "@/lib/config";
import { requestCode, verifyCode, INITIAL, type SignInState } from "@/lib/sign-in";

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

export async function signOutAction(): Promise<void> {
  if (readConfig().mode === "supabase") {
    const db = await createClient();
    // Ends this browser's session; the cookies are cleared through the client.
    await db.auth.signOut({ scope: "local" });
  }
  redirect("/sign-in?signed_out=1");
}
