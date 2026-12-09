import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { MESSAGE_COLUMNS, THREAD_COLUMNS } from "./db";
import type { TutorClient } from "./handle-turn";

/**
 * The tutor's calls on a Supabase client (build 15:31Z): rpc for the 1700 functions and my_access, and three plain
 * table calls under owner-only RLS, naming their columns because user_id is never granted.
 */
export function supabaseStore(sb: SupabaseClient): TutorClient {
  return {
    auth: { getUser: () => sb.auth.getUser() },
    rpc: (fn: string, args?: Record<string, unknown>) => sb.rpc(fn, args),
    insertThread: (title) => sb.from("chat_threads").insert({ title }).select(THREAD_COLUMNS).single(),
    selectThread: (id) => sb.from("chat_threads").select(THREAD_COLUMNS).eq("id", id).maybeSingle(),
    selectMessages: (thread) => sb.from("chat_messages").select(MESSAGE_COLUMNS).eq("thread_id", thread).order("seq", { ascending: true }),
  };
}
