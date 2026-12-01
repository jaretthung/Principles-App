import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import type { NextRequest } from "next/server";
import { googleOrigin } from "@/lib/config";
import { CALLBACK_PATH, NEXT_COOKIE, safeNext } from "@/lib/auth-shared";
import { createClient } from "@/lib/supabase/server";

/**
 * Where Google sign-in comes back to, through Supabase, with a one-time
 * code. The code is traded for a session with the PKCE verifier that
 * googleAction stored in this browser's cookies, so a code sent to another
 * browser is useless there. The session lands in this browser's cookies.
 *
 * Success goes to the path saved before leaving (safeNext: a path on this
 * site only); every failure, including a refusal or a cancel at Google, goes
 * to the sign-in page with one fixed message. Nothing from the query string
 * is ever shown. Whether the account may read is decided after this, on
 * every request (lib/auth.ts).
 */
export async function GET(request: NextRequest) {
  const store = await cookies();
  const next = safeNext(store.get(NEXT_COOKIE)?.value);
  store.delete({ name: NEXT_COOKIE, path: CALLBACK_PATH });

  const code = request.nextUrl.searchParams.get("code");
  if (!googleOrigin() || !code) redirect("/sign-in?google=failed");

  const db = await createClient();
  const { error } = await db.auth.exchangeCodeForSession(code);
  if (error) {
    console.warn(`[sign-in] google callback: ${error.code ?? "no code"} (${error.status ?? "no status"})`);
    redirect("/sign-in?google=failed");
  }
  redirect(next);
}
