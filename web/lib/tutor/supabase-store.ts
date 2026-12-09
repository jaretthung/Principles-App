import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { MEMORY_COLUMNS, MESSAGE_COLUMNS, RECALL_MAX, THREAD_COLUMNS, THREAD_LIST_MAX } from "./db";
import type { TutorClient } from "./handle-turn";

/**
 * The tutor's calls on a Supabase client (build 15:31Z): rpc for the 1700 functions and my_access, and three plain
 * table reads and an insert under owner-only RLS, naming their columns because user_id is never granted.
 */
export function supabaseStore(sb: SupabaseClient): TutorClient {
  return {
    auth: { getUser: () => sb.auth.getUser() },
    rpc: (fn: string, args?: Record<string, unknown>) => sb.rpc(fn, args),
    insertThread: (title) => sb.from("chat_threads").insert({ title }).select(THREAD_COLUMNS).single(),
    selectThread: (id) => sb.from("chat_threads").select(THREAD_COLUMNS).eq("id", id).maybeSingle(),
    selectThreads: () => sb.from("chat_threads").select(THREAD_COLUMNS).order("created_at", { ascending: false }).limit(THREAD_LIST_MAX),
    selectMessages: (thread) => sb.from("chat_messages").select(MESSAGE_COLUMNS).eq("thread_id", thread).order("seq", { ascending: true }),
    selectMemories: (kind) => {
      const q = sb.from("chat_memories").select(MEMORY_COLUMNS).eq("status", "active");
      return (kind === null ? q : q.eq("kind", kind)).order("created_at", { ascending: false }).limit(RECALL_MAX);
    },
  };
}
