import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  ASKED_MAX,
  DUE_VIEWS_MAX,
  MEMORY_COLUMNS,
  MESSAGE_COLUMNS,
  QUIZ_ANSWER_COLUMNS,
  QUIZ_GRADE_COLUMNS,
  QUIZ_ITEM_COLUMNS,
  RECALL_MAX,
  RETIRED_COLUMNS,
  THREAD_COLUMNS,
  THREAD_LIST_MAX,
  VIEW_ITEM_COLUMNS,
  type ManageClient,
  type MemoryStatusClient,
  type QuizClient,
  type ViewHistoryClient,
} from "./db";
import type { TutorClient } from "./handle-turn";

/**
 * The tutor's calls on a Supabase client (build 15:31Z, 16:18Z): rpc for the 1700 functions and my_access, and plain
 * table reads, one insert and two one-way updates under owner-only RLS, naming their columns because user_id is
 * never granted.
 */
export function supabaseStore(sb: SupabaseClient): TutorClient & QuizClient & ViewHistoryClient & ManageClient & MemoryStatusClient {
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
    selectAskedKeys: (kind) => sb.from("quiz_items").select("subject_key").eq("subject_kind", kind).limit(ASKED_MAX),
    selectQuizItemByThread: (thread) => sb.from("quiz_items").select(QUIZ_ITEM_COLUMNS).eq("thread_id", thread).maybeSingle(),
    selectQuizAnswer: (item) => sb.from("quiz_answers").select(QUIZ_ANSWER_COLUMNS).eq("quiz_item_id", item).maybeSingle(),
    selectQuizGrade: (answer) => sb.from("quiz_grades").select(QUIZ_GRADE_COLUMNS).eq("answer_id", answer).maybeSingle(),
    selectDueViews: (today) =>
      sb
        .from("chat_memories")
        .select(MEMORY_COLUMNS)
        .eq("status", "active")
        .eq("kind", "view")
        .lte("check_by", today)
        .order("check_by", { ascending: true })
        .order("created_at", { ascending: true })
        .limit(DUE_VIEWS_MAX),
    selectMemoryStatus: (id) => sb.from("chat_memories").select("id,status").eq("id", id).maybeSingle(),
    selectViewItems: () => sb.from("quiz_items").select(VIEW_ITEM_COLUMNS).eq("subject_kind", "view").limit(ASKED_MAX),
    selectAnswerIds: (items) => sb.from("quiz_answers").select("id,quiz_item_id").in("quiz_item_id", [...items]),
    selectGradedAnswers: (answers) => sb.from("quiz_grades").select("answer_id").in("answer_id", [...answers]),
    retireMemory: (id) => sb.from("chat_memories").update({ status: "retired" }).eq("id", id).eq("status", "active").select(RETIRED_COLUMNS),
    archiveThread: (id, at) => sb.from("chat_threads").update({ archived_at: at }).eq("id", id).is("archived_at", null).select(THREAD_COLUMNS),
  };
}
