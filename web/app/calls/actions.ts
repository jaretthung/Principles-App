"use server";
import { readConfig } from "@/lib/config";
import { createClient } from "@/lib/supabase/server";
import { getBrief } from "@/lib/briefs";
import { cardId } from "@/lib/describe";
import { callOrigin, callTargetOf, checkTarget, parseCall, saveCall, typedValues, type CallState, type InsertClient } from "@/lib/calls";

/**
 * Records a call. Runs on the server with the signed-in reader's session and
 * the publishable key only; row level security decides whether the insert is
 * allowed, and a refusal is shown as the database gave it. Next.js checks that
 * Server Actions come from this site.
 *
 * What the call can be about is worked out again here, from the stored pack
 * of the day and card it was made from, never taken from the form.
 */
export async function recordCall(_prev: CallState, form: FormData): Promise<CallState> {
  const state = await record(form);
  // Whatever stopped it, what the reader chose and typed comes back with the answer: the form never clears it.
  return state.status === "invalid" || state.status === "refused" ? { ...state, values: typedValues(form) } : state;
}

async function record(form: FormData): Promise<CallState> {
  if (readConfig().mode !== "supabase") {
    return { status: "refused", message: "Calls are recorded only on the live site. This copy shows synthetic data." };
  }
  const db = await createClient();
  const { data, error } = await db.auth.getClaims();
  // Anonymous sign-ins carry the authenticated role too; they cannot record calls.
  if (error || !data?.claims?.sub || data.claims.is_anonymous === true) {
    return { status: "refused", message: "Sign in to record a call." };
  }
  // Calls are the owner's. An invited reader is refused here, with a plain line, before
  // anything is written; row level security refuses the same insert on its own.
  let access: unknown = null;
  try {
    const r = await db.rpc("my_access");
    access = r.error ? null : r.data;
  } catch {
    access = null;
  }
  if (access !== "owner") {
    return {
      status: "refused",
      message: access === "reader" || access === "none"
        ? "Making calls is for the app’s owner. This account can read the days and cards, but not record calls."
        : "Whether this account may record calls couldn’t be checked just now, so the call was not recorded. Try again in a moment.",
    };
  }
  const origin = callOrigin(form);
  let brief: Awaited<ReturnType<typeof getBrief>> = null;
  try {
    brief = origin ? await getBrief(origin.date) : null;
  } catch {
    return { status: "refused", message: "The day’s brief could not be read just now, so the call was not recorded. Try again in a moment." };
  }
  const card = brief?.data_pack.cards.find((c) => cardId(c) === origin!.cardId);
  if (!card) {
    return { status: "refused", message: "That card is not on that day’s brief. Open the card again and record the call there." };
  }
  const parsed = parseCall(form);
  if (!parsed.ok) return { status: "invalid", errors: parsed.errors };
  const errors = checkTarget(parsed.row, callTargetOf(card.check, card.lead.subject));
  if (Object.keys(errors).length > 0) return { status: "invalid", errors };
  return saveCall(db as unknown as InsertClient, parsed.row);
}
