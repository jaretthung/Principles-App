"use server";
import { readConfig } from "@/lib/config";
import { createClient } from "@/lib/supabase/server";
import { parseCall, saveCall, type CallState, type InsertClient } from "@/lib/calls";

/**
 * Records a call. Runs on the server with the signed-in reader's session and
 * the publishable key only; row level security decides whether the insert is
 * allowed, and a refusal is shown as the database gave it. Next.js checks that
 * Server Actions come from this site.
 */
export async function recordCall(_prev: CallState, form: FormData): Promise<CallState> {
  if (readConfig().mode !== "supabase") {
    return { status: "refused", message: "Calls are recorded only on the live site. This copy shows synthetic data." };
  }
  const db = await createClient();
  const { data, error } = await db.auth.getClaims();
  // Anonymous sign-ins carry the authenticated role too; they cannot record calls.
  if (error || !data?.claims?.sub || data.claims.is_anonymous === true) {
    return { status: "refused", message: "Sign in to record a call." };
  }
  const parsed = parseCall(form);
  if (!parsed.ok) return { status: "invalid", errors: parsed.errors };
  return saveCall(db as unknown as InsertClient, parsed.row);
}
