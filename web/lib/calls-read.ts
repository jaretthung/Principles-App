import "server-only";
import { requireReader } from "./auth";
import { readConfig } from "./config";
import { CALL_RECORD_SELECT, type CallRecord } from "./calls";

/**
 * The signed-in reader's calls, newest first. Row level security returns only
 * their own rows. Null on the synthetic copy, which records no calls.
 */
export async function listCalls(): Promise<CallRecord[] | null> {
  await requireReader();
  if (readConfig().mode !== "supabase") return null;
  const { createClient } = await import("./supabase/server");
  const db = await createClient();
  const { data, error } = await db
    .from("market_views")
    .select(CALL_RECORD_SELECT)
    .order("created_at", { ascending: false })
    .limit(500);
  if (error) throw new Error(`Could not load your calls: ${error.message}`);
  return data as unknown as CallRecord[];
}
