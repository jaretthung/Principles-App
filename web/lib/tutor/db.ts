/**
 * The tutor's calls to build's 1700 functions (contract as of 0d8cc6e, build 15:19Z 12-09). Every reply is jsonb with
 * `ok`; a refusal carries `reason`, and with day_cap, month_cap, month_guard, over_call_max and quiz_open a
 * `resets_at`. Each reply is parsed against its shape here, so the route reads keys and codes, never message text.
 *
 * A transport error, or a reply that matches neither its success shape nor the refusal shape, throws TutorDbError:
 * the route treats that as "could not store", never as a refusal it can explain.
 */
import { z } from "zod";

/** The one thing the adapter needs from a Supabase client: rpc(). */
export interface RpcClient {
  rpc(fn: string, args?: Record<string, unknown>): PromiseLike<{ data: unknown; error: unknown }>;
}

export class TutorDbError extends Error {
  /** The table or function isn't there: migration 1700 isn't applied yet, or a name drifted (NOT_THERE). */
  readonly notSetUp: boolean;
  constructor(
    readonly fn: string,
    readonly cause_: "transport" | "shape",
    /** The NOT_THERE code the read was answered with, and nothing else from the database; null for any other failure. */
    readonly notThereCode: string | null = null,
  ) {
    super(`tutor db: ${fn} ${cause_ === "transport" ? (notThereCode ? `isn't there (${notThereCode})` : "failed") : "returned an unexpected shape"}`);
    this.name = "TutorDbError";
    this.notSetUp = notThereCode !== null;
  }
}

/**
 * What PostgREST answers, HTTP 404, when the table or function asked for isn't there, as before migration 1700 is
 * applied (https://supabase.com/docs/guides/api/rest/postgrest-error-codes), depending on the PostgREST version:
 *   PGRST205  newer: the table isn't in the schema cache          42P01  older: Postgres's undefined_table
 *   PGRST202  newer: the function isn't in the schema cache       42883  older: Postgres's undefined_function
 * Matched on `error.code` alone, never on the message, as lib/morning-read.ts does for its table. The same answer can
 * come from a stale schema cache just after the migration; it clears when the cache reloads. Any other code is a
 * failed read, as before.
 */
const NOT_THERE: ReadonlySet<unknown> = new Set(["PGRST205", "42P01", "PGRST202", "42883"]);
/** The error's code when it is one of NOT_THERE (so only one of those four strings ever leaves here), else null. */
const notThere = (error: unknown): string | null => {
  const code = typeof error === "object" && error !== null ? (error as { code?: unknown }).code : undefined;
  return typeof code === "string" && NOT_THERE.has(code) ? code : null;
};

const uuid = z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
const usd = z.number().finite();
const ts = z.string().min(1);

const refusal = z.object({
  ok: z.literal(false),
  reason: z.string().regex(/^[a-z_]{1,40}$/),
  resets_at: ts.nullable().optional(),
});

export type Refusal = { ok: false; reason: string; resetsAt: string | null };
export type Reply<T> = ({ ok: true } & T) | Refusal;

async function call<S extends z.ZodType<Record<string, unknown>>>(
  db: RpcClient,
  fn: string,
  args: Record<string, unknown>,
  success: S,
): Promise<Reply<Omit<z.infer<S>, "ok">>> {
  let res: { data: unknown; error: unknown };
  try {
    res = await db.rpc(fn, args);
  } catch {
    throw new TutorDbError(fn, "transport");
  }
  if (res.error) throw new TutorDbError(fn, "transport", notThere(res.error));
  const ok = success.safeParse(res.data);
  if (ok.success) return ok.data as { ok: true } & Omit<z.infer<S>, "ok">;
  const no = refusal.safeParse(res.data);
  if (no.success) return { ok: false, reason: no.data.reason, resetsAt: no.data.resets_at ?? null };
  throw new TutorDbError(fn, "shape");
}

const limitsShape = z.object({
  ok: z.literal(true),
  model: z.string(),
  call_max_usd: usd,
  day_usd: usd,
  month_usd: usd,
  max_rounds: z.number().int(),
  max_tokens: z.number().int(),
  max_input_tokens: z.number().int(),
  quiz_busy_seconds: z.number().int(),
});

const reserveShape = z.object({
  ok: z.literal(true),
  reservation: uuid,
  remaining_day_usd: usd,
  remaining_month_usd: usd,
});

const settleShape = z.object({
  ok: z.literal(true),
  kind: z.enum(["settled", "released"]),
  over_estimate: z.boolean(),
});

const appendShape = z.object({ ok: z.literal(true), message: uuid, seq: z.number().int().positive() });

export type Purpose = "chat" | "grade";
export type AppendRole = "user" | "assistant" | "tool" | "context";

export interface Usage {
  input_tokens: number;
  output_tokens: number;
  cache_read_input_tokens: number;
  cache_creation_input_tokens: number;
}

/** The calls the turn loop makes. A test passes its own; the route passes tutorDb(supabase). */
export interface TutorDb {
  limits(): Promise<Reply<Omit<z.infer<typeof limitsShape>, "ok">>>;
  reserve(thread: string, estimateUsd: number, purpose?: Purpose, item?: string | null): Promise<Reply<Omit<z.infer<typeof reserveShape>, "ok">>>;
  /** The request reached the model and finished at message_stop: settle at the actual cost. */
  settle(reservation: string, s: { costUsd: number; model: string; usage: Usage; round: number }): Promise<Reply<Omit<z.infer<typeof settleShape>, "ok">>>;
  /** The request never reached the model: release the reservation at 0. */
  release(reservation: string, s: { model: string; round: number }): Promise<Reply<Omit<z.infer<typeof settleShape>, "ok">>>;
  append(thread: string, role: AppendRole, text: string | null, content: unknown): Promise<Reply<Omit<z.infer<typeof appendShape>, "ok">>>;
}

export function tutorDb(db: RpcClient): TutorDb {
  return {
    limits: () => call(db, "chat_limits", {}, limitsShape),
    reserve: (thread, estimateUsd, purpose = "chat", item = null) =>
      call(db, "chat_reserve", { p_thread: thread, p_estimate_usd: estimateUsd, p_purpose: purpose, p_item: item }, reserveShape),
    settle: (reservation, s) =>
      call(
        db,
        "chat_settle",
        {
          p_reservation: reservation,
          p_opened: true,
          p_cost_usd: s.costUsd,
          p_model: s.model,
          p_input_tokens: s.usage.input_tokens,
          p_output_tokens: s.usage.output_tokens,
          p_cache_read_tokens: s.usage.cache_read_input_tokens,
          p_cache_write_tokens: s.usage.cache_creation_input_tokens,
          p_round: s.round,
        },
        settleShape,
      ),
    release: (reservation, s) =>
      call(
        db,
        "chat_settle",
        {
          p_reservation: reservation,
          p_opened: false,
          p_cost_usd: 0,
          p_model: s.model,
          p_input_tokens: 0,
          p_output_tokens: 0,
          p_cache_read_tokens: 0,
          p_cache_write_tokens: 0,
          p_round: s.round,
        },
        settleShape,
      ),
    append: (thread, role, text, content) =>
      call(db, "chat_append", { p_thread: thread, p_role: role, p_text: text, p_content: content }, appendShape),
  };
}

const openQuizShape = z.object({
  ok: z.literal(true),
  open: z.boolean(),
  item: uuid.optional(),
  thread: uuid.optional(),
  subject_kind: z.string().optional(),
  subject_key: z.string().optional(),
  subject_date: z.string().optional(),
  asked_at: ts.optional(),
});

/** chat_open_quiz(): whether a quiz is waiting for an answer or a skip. Chat is closed while one is. */
export async function openQuiz(db: RpcClient): Promise<Reply<{ open: boolean; item?: string; thread?: string }>> {
  return call(db, "chat_open_quiz", {}, openQuizShape);
}

/**
 * The table reads and the one insert the tutor makes (build 15:31Z): plain table access under owner-only RLS.
 * user_id is never granted, so every select names its columns.
 */
export type Rows = PromiseLike<{ data: unknown; error: unknown }>;
export interface TableClient {
  /** insert into chat_threads (title) … returning THREAD_COLUMNS, one row */
  insertThread(title: string): Rows;
  /** select THREAD_COLUMNS from chat_threads where id = $1, at most one row */
  selectThread(id: string): Rows;
  /** select MESSAGE_COLUMNS from chat_messages where thread_id = $1 order by seq */
  selectMessages(thread: string): Rows;
  /** select THREAD_COLUMNS from chat_threads order by created_at desc limit THREAD_LIST_MAX */
  selectThreads(): Rows;
}

export const THREAD_COLUMNS = "id,title,created_at,archived_at";
export const MESSAGE_COLUMNS = "id,thread_id,seq,role,text,content,marks,marked_at,created_at";
export const TITLE_MAX_CHARS = 200;
/** The conversation list shows the newest this many. */
export const THREAD_LIST_MAX = 50;

const threadShape = z.object({ id: uuid, title: z.string(), created_at: ts, archived_at: ts.nullable() });
const messageShape = z.object({
  id: uuid,
  thread_id: uuid,
  seq: z.number().int().positive(),
  role: z.enum(["user", "assistant", "tool", "context"]),
  text: z.string().nullable(),
  content: z.union([z.array(z.unknown()), z.record(z.string(), z.unknown())]).nullable(),
  created_at: ts,
});

async function rows(fn: string, p: PromiseLike<{ data: unknown; error: unknown }>): Promise<unknown> {
  let res: { data: unknown; error: unknown };
  try {
    res = await p;
  } catch {
    throw new TutorDbError(fn, "transport");
  }
  if (res.error) throw new TutorDbError(fn, "transport", notThere(res.error));
  return res.data;
}

/** A new thread, titled by the route. */
export async function newThread(db: TableClient, title: string): Promise<z.infer<typeof threadShape>> {
  const data = await rows("chat_threads.insert", db.insertThread([...title].slice(0, TITLE_MAX_CHARS).join("")));
  const t = threadShape.safeParse(data);
  if (!t.success) throw new TutorDbError("chat_threads.insert", "shape");
  return t.data;
}

export type ThreadRead = { thread: z.infer<typeof threadShape>; rows: z.infer<typeof messageShape>[] };

/** One thread and its rows in seq order, or null when there is no such thread of the owner's. */
export async function readThread(db: TableClient, id: string): Promise<ThreadRead | null> {
  const t = threadShape.nullable().safeParse(await rows("chat_threads.select", db.selectThread(id)));
  if (!t.success) throw new TutorDbError("chat_threads.select", "shape");
  if (!t.data) return null;
  const m = z
    .array(messageShape)
    .safeParse(await rows("chat_messages.select", db.selectMessages(id)));
  if (!m.success || m.data.some((r) => r.thread_id !== id)) throw new TutorDbError("chat_messages.select", "shape");
  return { thread: t.data, rows: m.data };
}

export type ThreadRow = z.infer<typeof threadShape>;

/** The owner's conversations, newest first. */
export async function listThreads(db: TableClient): Promise<ThreadRow[]> {
  const t = z.array(threadShape).max(THREAD_LIST_MAX).safeParse(await rows("chat_threads.list", db.selectThreads()));
  if (!t.success) throw new TutorDbError("chat_threads.list", "shape");
  return t.data;
}

/**
 * Memories (build 15:31Z): read with a column grant under chat_memories_read; written only through chat_remember.
 * Only active rows reach the model, newest first.
 */
export const MEMORY_COLUMNS = "id,kind,origin,text,change_my_mind,check_by,status,created_at";
export const RECALL_MAX = 30;
export const MEMORY_KINDS = ["view", "lesson", "profile"] as const;
export type MemoryKind = (typeof MEMORY_KINDS)[number];

const memoryShape = z.object({
  id: uuid,
  kind: z.enum(MEMORY_KINDS),
  origin: z.string().regex(/^[a-z_]{1,40}$/),
  text: z.string(),
  change_my_mind: z.string().nullable(),
  check_by: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable(),
  status: z.literal("active"),
  created_at: ts,
});
export type MemoryRow = z.infer<typeof memoryShape>;

export interface MemoryClient {
  /** select MEMORY_COLUMNS from chat_memories where status = 'active' [and kind = $1] order by created_at desc limit RECALL_MAX */
  selectMemories(kind: MemoryKind | null): Rows;
}

export async function activeMemories(db: MemoryClient, kind: MemoryKind | null): Promise<MemoryRow[]> {
  const m = z.array(memoryShape).max(RECALL_MAX).safeParse(await rows("chat_memories.select", db.selectMemories(kind)));
  if (!m.success || (kind !== null && m.data.some((r) => r.kind !== kind))) throw new TutorDbError("chat_memories.select", "shape");
  return m.data;
}

const rememberShape = z.object({ ok: z.literal(true), memory: uuid });

export interface RememberArgs {
  kind: MemoryKind;
  text: string;
  changeMyMind: string | null;
  checkBy: string | null;
  /** The owner's 'user' row the text is a span of. */
  sourceMessage: string;
}

/** chat_remember: SQL checks the span again against the source row, which must be a 'user' row of the owner's. */
export function remember(db: RpcClient, a: RememberArgs): Promise<Reply<{ memory: string }>> {
  return call(
    db,
    "chat_remember",
    { p_kind: a.kind, p_text: a.text, p_change_my_mind: a.changeMyMind, p_check_by: a.checkBy, p_source_message: a.sourceMessage },
    rememberShape,
  );
}

// ---------------------------------------------------------------------------------------------------------------
// The quiz (build 22:18Z 12-08, 14:31Z and 16:18Z 12-09). Every write goes through a function; the three tables are
// read with column grants under owner-only policies. An item's state is derived: skipped, graded, answered, open.

export const QUIZ_KINDS = ["day", "view", "event"] as const;
export type QuizKind = (typeof QUIZ_KINDS)[number];
export const QUIZ_ITEM_COLUMNS = "id,thread_id,subject_kind,subject_key,subject_date,question,facts,reasoning_only,asked_at,skipped_at";
export const QUIZ_ANSWER_COLUMNS = "id,quiz_item_id,answer,confidence,answered_at";
export const QUIZ_GRADE_COLUMNS = "id,answer_id,mechanism,direction,evidence,alternative,calibration,mechanism_reason,direction_reason,evidence_reason,alternative_reason,calibration_reason,lesson,lesson_keepable,model,graded_at";
/** The picker reads at most this many asked subjects of a kind (a trading day a year is about 250). */
export const ASKED_MAX = 2000;

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const mark = z.number().int().min(0).max(2);
const itemShape = z.object({
  id: uuid,
  thread_id: uuid,
  subject_kind: z.enum(QUIZ_KINDS),
  subject_key: z.string().min(1).max(200),
  subject_date: date,
  question: z.string().min(1),
  facts: z.record(z.string(), z.unknown()).nullable(),
  reasoning_only: z.boolean(),
  asked_at: ts,
  skipped_at: ts.nullable(),
});
const answerShape = z.object({ id: uuid, quiz_item_id: uuid, answer: z.string(), confidence: z.number().int().min(0).max(100), answered_at: ts });
const gradeShape = z.object({
  id: uuid,
  answer_id: uuid,
  mechanism: mark.nullable(),
  direction: mark.nullable(),
  evidence: mark,
  alternative: mark,
  calibration: mark,
  mechanism_reason: z.string().nullable(),
  direction_reason: z.string().nullable(),
  evidence_reason: z.string().nullable(),
  alternative_reason: z.string().nullable(),
  calibration_reason: z.string().nullable(),
  lesson: z.string().nullable(),
  lesson_keepable: z.boolean(),
  model: z.string(),
  graded_at: ts,
});
export type QuizItemRow = z.infer<typeof itemShape>;
/** quiz_grade's grade_shape check: a reasoning-only item has neither mechanism nor direction, any other has both. */
function gradeFitsItem(g: { mechanism: number | null; direction: number | null }, item: { reasoning_only: boolean }): boolean {
  return item.reasoning_only ? g.mechanism === null && g.direction === null : g.mechanism !== null && g.direction !== null;
}
export type QuizAnswerRow = z.infer<typeof answerShape>;
export type QuizGradeRow = z.infer<typeof gradeShape>;
export type QuizState = "open" | "answered" | "graded" | "skipped";
export interface QuizRead {
  item: QuizItemRow;
  answer: QuizAnswerRow | null;
  grade: QuizGradeRow | null;
  state: QuizState;
}

export interface QuizClient {
  /** select subject_key from quiz_items where subject_kind = $1 limit ASKED_MAX */
  selectAskedKeys(kind: QuizKind): Rows;
  /** select QUIZ_ITEM_COLUMNS from quiz_items where thread_id = $1, at most one row */
  selectQuizItemByThread(thread: string): Rows;
  /** select QUIZ_ANSWER_COLUMNS from quiz_answers where quiz_item_id = $1, at most one row */
  selectQuizAnswer(item: string): Rows;
  /** select QUIZ_GRADE_COLUMNS from quiz_grades where answer_id = $1, at most one row */
  selectQuizGrade(answer: string): Rows;
  /** select MEMORY_COLUMNS from chat_memories where status = 'active' and kind = 'view' and check_by <= $1 order by check_by, created_at limit DUE_VIEWS_MAX */
  selectDueViews(today: string): Rows;
}

/** The picker's reads of view quizzes' history (planner 18:00Z 12-09), used by the start route only. */
export interface ViewHistoryClient {
  /** select VIEW_ITEM_COLUMNS from quiz_items where subject_kind = 'view' limit ASKED_MAX */
  selectViewItems(): Rows;
  /** select id,quiz_item_id from quiz_answers where quiz_item_id in ($1) */
  selectAnswerIds(items: readonly string[]): Rows;
  /** select answer_id from quiz_grades where answer_id in ($1) */
  selectGradedAnswers(answers: readonly string[]): Rows;
}

/**
 * Views stay due once their check-by date has passed (a kept view is asked again after VIEW_RECHECK_DAYS), so the
 * picker reads enough of them that recently asked ones can't hide the rest.
 */
export const DUE_VIEWS_MAX = 100;
export const VIEW_ITEM_COLUMNS = "id,subject_key,asked_at,skipped_at";

const viewItemShape = z.object({ id: uuid, subject_key: z.string().min(1).max(200), asked_at: ts, skipped_at: ts.nullable() });
export type ViewItemRow = z.infer<typeof viewItemShape>;

/** Every view quiz item, asked, answered, graded or skipped: the picker's history of views. */
export async function viewItems(db: ViewHistoryClient): Promise<ViewItemRow[]> {
  const r = z.array(viewItemShape).max(ASKED_MAX).safeParse(await rows("quiz_items.views", db.selectViewItems()));
  if (!r.success) throw new TutorDbError("quiz_items.views", "shape");
  return r.data;
}

/** Of these items, the ones graded: an answer, and a grade for it. Two reads, none when there are no items. */
export async function gradedItems(db: ViewHistoryClient, items: readonly string[]): Promise<Set<string>> {
  if (!items.length) return new Set();
  const a = z.array(z.object({ id: uuid, quiz_item_id: uuid })).max(items.length).safeParse(await rows("quiz_answers.ids", db.selectAnswerIds(items)));
  if (!a.success || a.data.some((x) => !items.includes(x.quiz_item_id))) throw new TutorDbError("quiz_answers.ids", "shape");
  if (!a.data.length) return new Set();
  const answers = a.data.map((x) => x.id);
  const g = z.array(z.object({ answer_id: uuid })).max(answers.length).safeParse(await rows("quiz_grades.ids", db.selectGradedAnswers(answers)));
  if (!g.success || g.data.some((x) => !answers.includes(x.answer_id))) throw new TutorDbError("quiz_grades.ids", "shape");
  const graded = new Set(g.data.map((x) => x.answer_id));
  return new Set(a.data.filter((x) => graded.has(x.id)).map((x) => x.quiz_item_id));
}

/** The owner's active views whose check-by date has come, oldest check-by first. */
export async function dueViews(db: QuizClient, today: string): Promise<MemoryRow[]> {
  const m = z.array(memoryShape).max(DUE_VIEWS_MAX).safeParse(await rows("chat_memories.due", db.selectDueViews(today)));
  if (!m.success || m.data.some((r) => r.kind !== "view" || r.check_by === null || r.check_by > today)) throw new TutorDbError("chat_memories.due", "shape");
  return m.data;
}

/** The page's one read of a graded view's memory (planner 19:43Z 12-09, f): whether it is retired. */
export interface MemoryStatusClient {
  /** select id,status from chat_memories where id = $1, at most one row */
  selectMemoryStatus(id: string): Rows;
}

/** A memory as the page shows it: active, retired, or gone (deleted by hand; no longer in the owner's memory). */
export type MemoryStatus = "active" | "retired" | "gone";

/**
 * A memory's status. The owner's select returns retired rows too (build, 1700 at ca64795: chat_memories_read has no
 * status filter), and nothing in the app deletes a row; but the README documents deleting one by hand as the table
 * owner, and a view quiz's key has no foreign key. So no row for an id the owner may read is "gone", for good
 * (planner 20:38Z 12-09). A row for another id, or a failed read, still fails: the page says it couldn't read.
 */
export async function memoryStatus(db: MemoryStatusClient, id: string): Promise<MemoryStatus> {
  const r = z
    .object({ id: uuid, status: z.enum(["active", "retired"]) })
    .nullable()
    .safeParse(await rows("chat_memories.status", db.selectMemoryStatus(id)));
  if (!r.success || (r.data && r.data.id !== id)) throw new TutorDbError("chat_memories.status", "shape");
  return r.data ? r.data.status : "gone";
}

/** The subjects of a kind already asked or skipped: a subject is asked once, ever (already_asked). */
export async function askedKeys(db: QuizClient, kind: QuizKind): Promise<Set<string>> {
  const r = z.array(z.object({ subject_key: z.string() })).max(ASKED_MAX).safeParse(await rows("quiz_items.keys", db.selectAskedKeys(kind)));
  if (!r.success) throw new TutorDbError("quiz_items.keys", "shape");
  return new Set(r.data.map((x) => x.subject_key));
}

/** The quiz a thread holds, with its answer and grade and its state; null when the thread holds none. */
export async function readQuiz(db: QuizClient, thread: string): Promise<QuizRead | null> {
  const i = itemShape.nullable().safeParse(await rows("quiz_items.select", db.selectQuizItemByThread(thread)));
  if (!i.success || (i.data && i.data.thread_id !== thread)) throw new TutorDbError("quiz_items.select", "shape");
  const item = i.data;
  if (!item) return null;
  const a = answerShape.nullable().safeParse(await rows("quiz_answers.select", db.selectQuizAnswer(item.id)));
  if (!a.success || (a.data && a.data.quiz_item_id !== item.id)) throw new TutorDbError("quiz_answers.select", "shape");
  let grade: QuizGradeRow | null = null;
  if (a.data) {
    const g = gradeShape.nullable().safeParse(await rows("quiz_grades.select", db.selectQuizGrade(a.data.id)));
    if (!g.success || (g.data && (g.data.answer_id !== a.data.id || !gradeFitsItem(g.data, item)))) throw new TutorDbError("quiz_grades.select", "shape");
    grade = g.data;
  }
  const state: QuizState = item.skipped_at !== null ? "skipped" : grade ? "graded" : a.data ? "answered" : "open";
  return { item, answer: a.data, grade, state };
}

const askShape = z.object({ ok: z.literal(true), item: uuid, thread: uuid, asked_at: ts });
const skipShape = z.object({ ok: z.literal(true), skipped_at: ts });

export interface AskArgs {
  kind: QuizKind;
  key: string;
  date: string;
  question: string;
  /** The new thread's title, 1–200 characters, not blank. */
  title: string;
  /** Mechanism and direction aren't graded: always true for a view, and for a day the app records no cause for. */
  reasoningOnly: boolean;
  facts: Record<string, unknown> | null;
}

/** quiz_ask: a fresh thread with the given title and the item with its question. Refuses chat_busy, quiz_open, already_asked. */
export function quizAsk(db: RpcClient, a: AskArgs): Promise<Reply<Omit<z.infer<typeof askShape>, "ok">>> {
  return call(
    db,
    "quiz_ask",
    {
      p_subject_kind: a.kind,
      p_subject_key: a.key,
      p_subject_date: a.date,
      p_question: a.question,
      p_title: a.title,
      p_reasoning_only: a.reasoningOnly,
      p_facts: a.facts,
    },
    askShape,
  );
}

const answerShape2 = z.object({ ok: z.literal(true), answer: uuid, answered_at: ts });
const gradeReply = z.object({
  ok: z.literal(true),
  grade: uuid,
  graded_at: ts,
  keepable: z.boolean(),
  lesson_dropped: z.boolean(),
  reasons_dropped: z.array(z.enum(["mechanism", "direction", "evidence", "alternative", "calibration"])).max(5),
});
const keepShape = z.object({ ok: z.literal(true), memory: uuid });

/** quiz_answer: refuses not_owner, unknown_item, skipped, already_answered, bad_args (build 17:55Z 12-09). */
export function quizAnswer(db: RpcClient, item: string, answer: string, confidence: number): Promise<Reply<Omit<z.infer<typeof answerShape2>, "ok">>> {
  return call(db, "quiz_answer", { p_item: item, p_answer: answer, p_confidence: confidence }, answerShape2);
}

export interface GradeArgs {
  /** The ANSWER's id, not the item's. */
  answer: string;
  marks: Record<"mechanism" | "direction", number | null> & Record<"evidence" | "alternative" | "calibration", number>;
  /** Exactly the five mark names, each a reason or null. */
  reasons: Record<"mechanism" | "direction" | "evidence" | "alternative" | "calibration", string | null>;
  lesson: string | null;
  keepable: boolean;
  model: string;
}

/**
 * quiz_grade: refuses not_owner, no_answer, skipped, already_graded, bad_args, grade_shape. A lesson or reason that
 * fails the app's text check is dropped and named in the reply (lesson_dropped, reasons_dropped), not refused.
 */
export function quizGrade(db: RpcClient, g: GradeArgs): Promise<Reply<Omit<z.infer<typeof gradeReply>, "ok">>> {
  return call(
    db,
    "quiz_grade",
    {
      p_answer: g.answer,
      p_mechanism: g.marks.mechanism,
      p_direction: g.marks.direction,
      p_evidence: g.marks.evidence,
      p_alternative: g.marks.alternative,
      p_calibration: g.marks.calibration,
      p_reasons: g.reasons,
      p_lesson: g.lesson,
      p_lesson_keepable: g.keepable,
      p_model: g.model,
    },
    gradeReply,
  );
}

/** chat_keep_lesson: refuses not_owner, unknown_grade, not_keepable, already_kept. */
export function keepLesson(db: RpcClient, grade: string): Promise<Reply<Omit<z.infer<typeof keepShape>, "ok">>> {
  return call(db, "chat_keep_lesson", { p_grade: grade }, keepShape);
}

/** quiz_skip: refuses already_answered and already_skipped. */
export function quizSkip(db: RpcClient, item: string): Promise<Reply<Omit<z.infer<typeof skipShape>, "ok">>> {
  return call(db, "quiz_skip", { p_item: item }, skipShape);
}

// ---------------------------------------------------------------------------------------------------------------
// The owner's two direct table writes besides threads and messages (build's statements, planner 16:38Z 12-09):
// retiring a memory and archiving a conversation. Both are one-way, and each carries a filter on the state it
// changes, so a repeat (another tab, a double click) changes 0 rows instead of hitting build's 23514. 0 rows also
// means "not the owner's, or no such row": the routes treat both as a silent no-op, never as "already undone".

export const RETIRED_COLUMNS = "id,status,retired_at";

export interface ManageClient {
  /** update chat_memories set status = 'retired' where id = $1 and status = 'active' returning RETIRED_COLUMNS */
  retireMemory(id: string): PromiseLike<{ data: unknown; error: unknown }>;
  /** update chat_threads set archived_at = $2 where id = $1 and archived_at is null returning THREAD_COLUMNS (the trigger stamps now()) */
  archiveThread(id: string, at: string): PromiseLike<{ data: unknown; error: unknown }>;
}

const retiredShape = z.object({ id: uuid, status: z.literal("retired"), retired_at: ts.nullable() });

/** Retires an active memory. true when this call retired it; false when 0 rows changed. */
export async function retireMemory(db: ManageClient, id: string): Promise<boolean> {
  const r = z.array(retiredShape).max(1).safeParse(await rows("chat_memories.retire", db.retireMemory(id)));
  if (!r.success || (r.data[0] && r.data[0].id !== id)) throw new TutorDbError("chat_memories.retire", "shape");
  return r.data.length === 1;
}

/**
 * build's archive trigger refuses a conversation whose quiz is open or answered but not graded with check_violation
 * 23514 and the message quiz_unfinished (1700 at ca64795). Matched on both, exactly: any other error stays a failure.
 */
export function isQuizUnfinished(error: unknown): boolean {
  if (typeof error !== "object" || error === null) return false;
  const e = error as { code?: unknown; message?: unknown };
  return e.code === "23514" && e.message === "quiz_unfinished";
}

/**
 * Archives a conversation. true when this call archived it; false when 0 rows changed; "quiz_unfinished" when the
 * trigger refused it (a quiz in it opened or was answered after the route's own check).
 */
export async function archiveThread(db: ManageClient, id: string, at: string): Promise<boolean | "quiz_unfinished"> {
  let res: { data: unknown; error: unknown };
  try {
    res = await db.archiveThread(id, at);
  } catch {
    throw new TutorDbError("chat_threads.archive", "transport");
  }
  if (isQuizUnfinished(res.error)) return "quiz_unfinished";
  const r = z.array(threadShape).max(1).safeParse(await rows("chat_threads.archive", Promise.resolve(res)));
  if (!r.success || (r.data[0] && (r.data[0].id !== id || r.data[0].archived_at === null))) throw new TutorDbError("chat_threads.archive", "shape");
  return r.data.length === 1;
}
