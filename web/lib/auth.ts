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
 * Access comes from the database's `my_access()`, asked once per request:
 * owner, invited reader, or none. The invite list lives only in the database.
 *
 * Identity comes from `getClaims()`, which verifies the access token's
 * signature (locally against the project's published keys, or with the Auth
 * server for older symmetric keys), never from the unverified session cookie.
 */
import { cache } from "react";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { guestEmail, isGuestEmail, readConfig } from "./config";
import { PATH_HEADER, safeNext } from "./auth-shared";

/**
 * What a signed-in account may do, as the database's `my_access()` says
 * (migration 20261201001200): the owner reads and makes calls; an invited
 * reader reads; any other account reads nothing. "unknown" when the check
 * itself failed: treated as no access, with its own message.
 */
export type Access = "owner" | "reader" | "none" | "unknown";

/**
 * A signed-in account. `guest` is the shared guest account (GUEST_EMAIL): its
 * address is never kept here, so nothing on a page can print it; the page says
 * "guest" instead. Decided once, from the verified claims, so nothing else
 * re-derives it.
 */
export type Reader =
  | { kind: "fixtures" }
  | { kind: "user"; email: string | null; access: Access; guest: boolean };

/** The answer of `my_access()`, read strictly: anything but the three words is "unknown". */
export function accessOf(result: { data: unknown; error: unknown }): Access {
  if (result.error) return "unknown";
  return result.data === "owner" || result.data === "reader" || result.data === "none" ? result.data : "unknown";
}

async function claims(): Promise<{ email: string | null; access: Access; guest: boolean } | null> {
  const { createClient } = await import("./supabase/server");
  const db = await createClient();
  const { data, error } = await db.auth.getClaims();
  if (error || !data?.claims?.sub) return null;
  // Anonymous sign-ins carry the authenticated role too; they are not readers.
  if (data.claims.is_anonymous === true) return null;
  const claimed = typeof data.claims.email === "string" ? data.claims.email : null;
  const guest = isGuestEmail(claimed, guestEmail());
  const email = guest ? null : claimed;
  // Asked of the database on every request: the invite list can change at any time,
  // and row level security answers from the same function, so the page and the data agree.
  let access: Access;
  try {
    access = accessOf(await db.rpc("my_access"));
  } catch {
    access = "unknown";
  }
  return { email, access, guest };
}

/** Who is signed in, and what they may do. Null when nobody is; fixtures in fixture mode. */
export const currentReader = cache(async (): Promise<Reader | null> => {
  const config = readConfig();
  if (config.mode === "fixtures") return { kind: "fixtures" };
  const c = await claims();
  return c ? { kind: "user", email: c.email, access: c.access, guest: c.guest } : null;
});

/** True for the synthetic copy and for an account that may read: the owner or an invited reader. */
export const mayRead = (r: Reader | null): boolean =>
  r !== null && (r.kind === "fixtures" || r.access === "owner" || r.access === "reader");

/** True when this is an invited reader: everything to read, nothing to record. */
export const isInvitedReader = (r: Reader | null): boolean => r?.kind === "user" && r.access === "reader";

/**
 * The gate. In fixture mode the data is synthetic and public, so it passes.
 * In live mode it returns the signed-in owner or invited reader. Nobody
 * signed in goes to the sign-in page, carrying the path to come back to; an
 * account without access, or whose access could not be checked, goes to
 * /not-invited, which says which. Row level security refuses the same
 * accounts on its own; this only keeps them from a page of errors.
 */
export const requireReader = cache(async (): Promise<Reader> => {
  const reader = await currentReader();
  if (reader && mayRead(reader)) return reader;
  if (reader) redirect("/not-invited");
  const path = safeNext((await headers()).get(PATH_HEADER));
  redirect(path === "/days" ? "/sign-in" : `/sign-in?next=${encodeURIComponent(path)}`);
});

/**
 * Whether this reader can record a call: on the live site, unless they are an invited reader (a guest is one). The
 * synthetic copy has the form switched off. Wording that promises a call (practice mode's lines) asks this first.
 */
export async function mayRecordCalls(): Promise<boolean> {
  if (readConfig().mode !== "supabase") return false;
  return !isInvitedReader(await currentReader());
}
