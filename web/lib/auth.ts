import "server-only";
/**
 * The one place that decides who may read briefs. Checked on the server.
 *
 * Every live read goes through `requireReader()` (lib/briefs.ts calls it
 * before each query), so a page, a server action or a route that reads briefs
 * cannot skip it. The proxy only keeps the session cookies fresh; it decides
 * nothing. The header's "Signed in as" line uses `currentReader()`, which only
 * displays and never grants access.
 *
 * Identity comes from `getClaims()`, which verifies the access token's
 * signature (locally against the project's published keys, or with the Auth
 * server for older symmetric keys), never from the unverified session cookie.
 */
import { cache } from "react";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { readConfig } from "./config";
import { PATH_HEADER, safeNext } from "./auth-shared";

export type Reader =
  | { kind: "fixtures" }
  | { kind: "user"; email: string | null };

async function claims(): Promise<{ email: string | null } | null> {
  const { createClient } = await import("./supabase/server");
  const db = await createClient();
  const { data, error } = await db.auth.getClaims();
  if (error || !data?.claims?.sub) return null;
  // Anonymous sign-ins carry the authenticated role too; they are not readers.
  if (data.claims.is_anonymous === true) return null;
  return { email: typeof data.claims.email === "string" ? data.claims.email : null };
}

/** Who is signed in, for display only. Null when nobody is, or in fixture mode. */
export const currentReader = cache(async (): Promise<Reader | null> => {
  const config = readConfig();
  if (config.mode === "fixtures") return { kind: "fixtures" };
  const c = await claims();
  return c ? { kind: "user", email: c.email } : null;
});

/**
 * The gate. In fixture mode the data is synthetic and public, so it passes.
 * In live mode it returns the signed-in reader, or sends the request to the
 * sign-in page, carrying the path to come back to.
 */
export const requireReader = cache(async (): Promise<Reader> => {
  const reader = await currentReader();
  if (reader) return reader;
  const path = safeNext((await headers()).get(PATH_HEADER));
  redirect(path === "/days" ? "/sign-in" : `/sign-in?next=${encodeURIComponent(path)}`);
});
