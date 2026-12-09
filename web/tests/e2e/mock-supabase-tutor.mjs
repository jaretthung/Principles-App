// The tutor's tables and functions for tests/e2e/mock-supabase.mjs, loaded only with MOCK_TUTOR=1 (the stand-in on
// 54402, for the live tutor server on 3120). Shapes are build's 1700 replies, as the unit tests' fake has them:
//
//   GET  /rest/v1/chat_threads    the caller's threads, THREAD_COLUMNS only; ?id=eq.X for one, else newest first
//   POST /rest/v1/chat_threads    a new thread {title}
//   GET  /rest/v1/chat_messages   ?thread_id=eq.X, ordered by seq
//   GET  /rest/v1/chat_memories   status=eq.active, optional kind=eq.K and check_by=lte.D; or id=eq.X (select id,status, any status)
//   GET  /rest/v1/quiz_items      ?subject_kind=eq.K, or ?thread_id=eq.X
//   GET  /rest/v1/quiz_answers    ?quiz_item_id=eq.X or =in.(X,Y)    GET /rest/v1/quiz_grades   ?answer_id=eq.X or =in.(X,Y)
//   POST /rest/v1/rpc/chat_limits | chat_open_quiz | chat_reserve | chat_settle | chat_append | chat_remember
//   POST /rest/v1/rpc/quiz_ask | quiz_skip | quiz_answer | quiz_grade | chat_keep_lesson
//   PATCH /rest/v1/chat_memories ?id=eq.X[&status=eq.active]  {status:"retired"} only (build's trigger and grant)
//   PATCH /rest/v1/chat_threads   ?id=eq.X[&archived_at=is.null] {archived_at} or {title} only; archived stays archived;
//                                 a thread whose quiz is open or answered but not graded is refused (23514 quiz_unfinished)
//   POST /mock/tutor-seed?name=archived|quiz|quiz-archived|view|view-bad-facts   adds an archived conversation, opens a quiz in a new one, or
//                                                   saves a view whose check-by date has come
//   POST /mock/tutor-seed?name=quiz-day&day=D&reasoning=0|1    opens a quiz on day D (default 2023-12-19), graded on
//                                                   all five marks unless reasoning=1. With all five, the day is served
//                                                   from then on (until reset) with its sample written brief, which
//                                                   stores a cause: the base stand-in serves 2023-12-19 as not written
//                                                   yet, and a full-grade quiz needs a day the app stores a cause for
//   POST /mock/tutor-seed?name=view-quizzed&days=N&end=graded|skipped|answered
//                                                   saves a due view and a quiz of it asked N days ago, ended so,
//                                                   with the key form the app uses (memory@date)
//   GET  /mock/tutor-items                     every quiz item's kind, key and state, for a test to read back
//   GET  /mock/tutor-grades                    every stored grade: id, item, keepable, kept, and its marks
//   POST /mock/tutor-reset                     forgets everything
//   POST /mock/tutor-fault?mode=missing|slow    every chat_ and quiz_ table and function, until the next reset:
//                                                   missing answers as before migration 1700 (42P01 for a table,
//                                                   PGRST202 for a function); slow answers after 10 seconds
//   POST /mock/tutor-fault?mode=briefs-error    every read of the briefs table fails (a statement timeout), until
//                                                   the next reset, for the turn route's stored-day check
//   POST /mock/tutor-fault?mode=day-cap         chat_reserve refuses day_cap (resets at the next New York midnight)
//   POST /mock/tutor-fault?mode=call-max-low    chat_limits gives a per-request ceiling no request fits (over_call_max)
//   POST /mock/tutor-unwrite?day=D              the day's written brief is withdrawn: its record no longer has a cause
//   POST /mock/tutor-forget?kind=K              every memory of kind K is deleted by hand as the table owner (README):
//                                               its rows are gone, and quiz items naming them stay
//
// Only the owner reads or writes; anyone else gets no rows, as owner-only RLS does. Column lists are checked: a
// select of a column the page must not read (user_id) is refused as a missing grant would be.

import { randomUUID } from "node:crypto";

const THREAD_COLUMNS = ["id", "title", "created_at", "archived_at"];
const MESSAGE_COLUMNS = ["id", "thread_id", "seq", "role", "text", "content", "marks", "marked_at", "created_at"];
const MEMORY_COLUMNS = ["id", "kind", "origin", "text", "change_my_mind", "check_by", "status", "created_at"];
const ITEM_COLUMNS = ["id", "thread_id", "subject_kind", "subject_key", "subject_date", "question", "facts", "reasoning_only", "asked_at", "skipped_at"];
const ANSWER_COLUMNS = ["id", "quiz_item_id", "answer", "confidence", "answered_at"];
const GRADE_COLUMNS = ["id", "answer_id", "mechanism", "direction", "evidence", "alternative", "calibration", "mechanism_reason", "direction_reason", "evidence_reason", "alternative_reason", "calibration_reason", "lesson", "lesson_keepable", "model", "graded_at"];

let threads = [];
let messages = [];
let memories = [];
let items = [];
let answers = [];
/** null, "missing", "slow" or "briefs-error": see /mock/tutor-fault. */
let fault = null;
let grades = [];
/** Days the briefs table serves with their sample written brief (see quiz-day); read by mock-supabase.mjs. */
export const writtenDays = new Set();

/** The open quiz, as chat_open_quiz sees it: asked, neither answered nor skipped. */
const openItem = () => items.find((i) => !i.skipped_at && !answers.some((a) => a.quiz_item_id === i.id)) ?? null;

function ask(kind, key, date, question, facts, title = `Quiz: ${key}`, reasoningOnly = kind === "view") {
  const t = { id: randomUUID(), title, created_at: new Date().toISOString(), archived_at: null };
  threads.push(t);
  const i = { id: randomUUID(), thread_id: t.id, subject_kind: kind, subject_key: key, subject_date: date, question, facts, reasoning_only: reasoningOnly, asked_at: new Date().toISOString(), skipped_at: null };
  items.push(i);
  return i;
}

/** A stored grade row, as quiz_grade leaves it: reasoning-only items have no mechanism or direction. */
function fakeGradeRow(answerId, reasoningOnly, at = new Date().toISOString()) {
  return {
    id: randomUUID(), answer_id: answerId, mechanism: reasoningOnly ? null : 2, direction: reasoningOnly ? null : 1, evidence: 1, alternative: 0, calibration: 2,
    mechanism_reason: reasoningOnly ? null : "You named the stored cause.", direction_reason: reasoningOnly ? null : "Right for one price, not the other.",
    evidence_reason: "You named the release without using it.", alternative_reason: "Nothing would prove the answer wrong.", calibration_reason: "Your confidence fit.",
    lesson: "Name what would prove the cause wrong before you commit to it.", lesson_keepable: true, model: "claude-sonnet-5-5", graded_at: at,
  };
}

const pick = (row, cols) => Object.fromEntries(cols.map((c) => [c, row[c] ?? null]));
const eq = (url, key) => url.searchParams.get(key)?.replace(/^eq\./, "") ?? null;

function selectCols(url, allowed, table, send, res) {
  const cols = (url.searchParams.get("select") ?? "").split(",").map((c) => c.trim()).filter(Boolean);
  const bad = cols.find((c) => !allowed.includes(c));
  if (!cols.length || bad) {
    send(res, 401, { code: "42501", message: `permission denied for table ${table}${bad ? ` (${bad})` : ""}`, details: null, hint: null });
    return null;
  }
  return cols;
}

function appendRow(thread, role, text, content) {
  const seq = messages.filter((m) => m.thread_id === thread).length + 1;
  const row = { id: randomUUID(), thread_id: thread, seq, role, text, content, marks: null, marked_at: null, created_at: new Date().toISOString() };
  messages.push(row);
  return row;
}

/** Handles a tutor route and returns true, or returns false for the main mock to carry on. */
export async function tutorRoute(req, res, url, { caller, owner, send, body }) {
  const path = url.pathname;
  const isOwner = caller(req) === owner;
  const one = (req.headers.accept ?? "").includes("vnd.pgrst.object");
  const list = (rows) => send(res, 200, rows, { "content-range": `0-${Math.max(rows.length - 1, 0)}/*` });

  if (req.method === "POST" && path === "/mock/tutor-reset") {
    threads = [];
    messages = [];
    memories = [];
    items = [];
    answers = [];
    grades = [];
    writtenDays.clear();
    fault = null;
    send(res, 204);
    return true;
  }
  if (req.method === "GET" && path === "/mock/tutor-items") {
    const state = (i) => (i.skipped_at ? "skipped" : grades.some((g) => answers.some((a) => a.id === g.answer_id && a.quiz_item_id === i.id)) ? "graded" : answers.some((a) => a.quiz_item_id === i.id) ? "answered" : "open");
    send(res, 200, items.map((i) => ({ subject_kind: i.subject_kind, subject_key: i.subject_key, state: state(i) })));
    return true;
  }
  if (req.method === "GET" && path === "/mock/tutor-grades") {
    send(res, 200, grades.map((g) => ({ id: g.id, item: answers.find((a) => a.id === g.answer_id)?.quiz_item_id ?? null, lesson_keepable: g.lesson_keepable, kept: g.kept === true, mechanism: g.mechanism, direction: g.direction })));
    return true;
  }
  if (req.method === "POST" && path === "/mock/tutor-fault") {
    fault = url.searchParams.get("mode");
    send(res, 204);
    return true;
  }
  if (fault === "briefs-error" && req.method === "GET" && path === "/rest/v1/briefs") {
    send(res, 500, { code: "57014", message: "canceling statement due to statement timeout", details: null, hint: null });
    return true;
  }
  const tutorThing = path.match(/^\/rest\/v1\/(rpc\/)?((?:chat|quiz)_[a-z_]+)$/);
  if (tutorThing && fault === "missing") {
    const [, fn, name] = tutorThing;
    if (fn) send(res, 404, { code: "PGRST202", message: `Could not find the function public.${name} in the schema cache`, details: null, hint: null });
    else send(res, 404, { code: "42P01", message: `relation "public.${name}" does not exist`, details: null, hint: null });
    return true;
  }
  if (tutorThing && fault === "slow") await new Promise((r) => setTimeout(r, 10_000));
  if (req.method === "POST" && path === "/mock/tutor-forget") {
    const kind = url.searchParams.get("kind");
    memories = memories.filter((m) => m.kind !== kind);
    send(res, 200, { ok: true });
    return true;
  }
  if (req.method === "POST" && path === "/mock/tutor-unwrite") {
    writtenDays.delete(url.searchParams.get("day"));
    send(res, 200, { ok: true });
    return true;
  }
  if (req.method === "POST" && path === "/mock/tutor-seed") {
    const name = url.searchParams.get("name");
    if (name === "quiz" || name === "quiz-archived") {
      // As quiz_ask leaves it: a thread of its own, no message in it. quiz-archived: a thread archived anyway (the
      // case the archive route refuses, in case anything else ever does it).
      // 2024-12-03 has no stored cause in the fixtures, so quiz_ask stores it reasoning-only, as here.
      const i = ask("day", "2024-12-03", "2024-12-03", "On Tuesday, December 3, 2024, long Treasuries moved.\nWhat moved them, and why?", { date: "2024-12-03" }, "Quiz: Tuesday, December 3, 2024", true);
      if (name === "quiz-archived") threads.find((t) => t.id === i.thread_id).archived_at = new Date().toISOString();
      send(res, 200, { thread: i.thread_id, item: i.id });
      return true;
    }
    if (name === "quiz-day") {
      const day = url.searchParams.get("day") ?? "2023-12-19";
      const reasoningOnly = url.searchParams.get("reasoning") === "1";
      if (!reasoningOnly) writtenDays.add(day);
      const i = ask("day", day, day, `On ${day}, markets moved.\nWhat moved them, and why?`, { date: day }, `Quiz: ${day}`, reasoningOnly);
      send(res, 200, { thread: i.thread_id, item: i.id });
      return true;
    }
    if (name === "view-quizzed") {
      // A due view, and a quiz of it asked `days` days ago and ended as `end`: the picker's monthly re-ask.
      const days = Number(url.searchParams.get("days") ?? "31");
      const end = url.searchParams.get("end") ?? "graded";
      const m = { id: randomUUID(), kind: "view", origin: "owner_words", text: "Long Treasuries rally into the first cut", change_my_mind: null, check_by: "2024-12-01", status: "active", retired_at: null, created_at: "2024-11-01T15:00:00Z" };
      memories.push(m);
      const at = new Date(Date.now() - days * 86_400_000);
      const i = ask("view", `${m.id}@${at.toISOString().slice(0, 10)}`, at.toISOString().slice(0, 10), "Does the view still hold?", { memory: m.id }, "Quiz: your view from Friday, November 1, 2024", true);
      i.asked_at = at.toISOString();
      if (end === "skipped") i.skipped_at = at.toISOString();
      if (end === "graded" || end === "answered") answers.push({ id: randomUUID(), quiz_item_id: i.id, answer: "Still holds.", confidence: 50, answered_at: at.toISOString() });
      if (end === "graded") grades.push(fakeGradeRow(answers.at(-1).id, true, at.toISOString()));
      send(res, 200, { memory: m.id, item: i.id });
      return true;
    }
    if (name === "view-bad-facts") {
      // A view quiz whose stored facts aren't a view's (another path, or a bug): it can never be graded.
      const i = ask("view", `${randomUUID()}@2026-12-09`, "2026-12-09", "Does the view still hold?", { text: 1 }, "Quiz: your view", true);
      send(res, 200, { thread: i.thread_id, item: i.id });
      return true;
    }
    if (name === "view") {
      const m = { id: randomUUID(), kind: "view", origin: "owner_words", text: "Long Treasuries rally into the first cut", change_my_mind: "A hot core print in January", check_by: "2024-12-01", status: "active", retired_at: null, created_at: "2024-11-01T15:00:00Z" };
      memories.push(m);
      send(res, 200, { memory: m.id });
      return true;
    }
    const t = { id: randomUUID(), title: name === "quiz" ? "Quiz: what moved long Treasuries?" : "An old conversation", created_at: new Date(Date.now() - 86_400_000).toISOString(), archived_at: null };
    threads.push(t);
    if (name === "archived") {
      appendRow(t.id, "user", "What moved on 2024-12-03?", null);
      appendRow(t.id, "assistant", "The app recorded TLT down on [[day:2024-12-03]].", []);
      t.archived_at = new Date().toISOString();
    } else {
      send(res, 400, { message: "name is archived, quiz or view" });
      return true;
    }
    send(res, 200, { thread: t.id });
    return true;
  }

  if (req.method === "PATCH" && path === "/rest/v1/chat_memories") {
    const b = await body(req);
    // The column grant: status only. Anything else is 42501, as sending retired_at is.
    if (Object.keys(b).some((k) => k !== "status")) return send(res, 403, { code: "42501", message: "permission denied for table chat_memories", details: null, hint: null }), true;
    const cols = selectCols(url, ["id", "status", "retired_at"], "chat_memories", send, res);
    if (!cols) return true;
    const id = eq(url, "id");
    const onlyActive = eq(url, "status") === "active";
    const rows = (isOwner ? memories : []).filter((m) => m.id === id && (!onlyActive || m.status === "active"));
    for (const m of rows) {
      if (m.status !== "active" || b.status !== "retired") {
        return send(res, 400, { code: "23514", message: "chat_memories: retiring an active memory is the only change", details: null, hint: null }), true;
      }
    }
    for (const m of rows) Object.assign(m, { status: "retired", retired_at: new Date().toISOString() });
    send(res, 200, rows.map((m) => pick(m, cols)));
    return true;
  }
  if (req.method === "PATCH" && path === "/rest/v1/chat_threads") {
    const b = await body(req);
    if (Object.keys(b).some((k) => k !== "archived_at" && k !== "title")) return send(res, 403, { code: "42501", message: "permission denied for table chat_threads", details: null, hint: null }), true;
    const cols = selectCols(url, THREAD_COLUMNS, "chat_threads", send, res);
    if (!cols) return true;
    const id = eq(url, "id");
    const onlyOpen = url.searchParams.get("archived_at") === "is.null";
    const rows = (isOwner ? threads : []).filter((t) => t.id === id && (!onlyOpen || !t.archived_at));
    // build's archive trigger: a quiz open, or answered and not graded, keeps its conversation (1700 at ca64795).
    const unfinished = (t) =>
      items.some((i) => i.thread_id === t.id && !i.skipped_at && !grades.some((g) => answers.some((x) => x.id === g.answer_id && x.quiz_item_id === i.id)));
    if ("archived_at" in b && rows.some((t) => !t.archived_at && unfinished(t))) {
      return send(res, 400, { code: "23514", message: "quiz_unfinished", details: null, hint: null }), true;
    }
    if ("archived_at" in b && rows.some((t) => t.archived_at)) {
      return send(res, 400, { code: "23514", message: "chat_threads: an archived thread stays archived", details: null, hint: null }), true;
    }
    for (const t of rows) {
      // The trigger stamps now(), whatever time was sent.
      if ("archived_at" in b) t.archived_at = new Date().toISOString();
      if ("title" in b) t.title = String(b.title);
    }
    send(res, 200, rows.map((t) => pick(t, cols)));
    return true;
  }

  if (path === "/rest/v1/chat_threads") {
    if (req.method === "POST") {
      if (!isOwner) return send(res, 403, { code: "42501", message: 'new row violates row-level security policy for table "chat_threads"' }), true;
      const b = await body(req);
      const t = { id: randomUUID(), title: String(b.title ?? ""), created_at: new Date().toISOString(), archived_at: null };
      threads.push(t);
      const cols = selectCols(url, THREAD_COLUMNS, "chat_threads", send, res);
      if (cols) send(res, 201, one ? pick(t, cols) : [pick(t, cols)]);
      return true;
    }
    const cols = selectCols(url, THREAD_COLUMNS, "chat_threads", send, res);
    if (!cols) return true;
    const id = eq(url, "id");
    let rows = isOwner ? threads : [];
    if (id) rows = rows.filter((t) => t.id === id);
    rows = [...rows].sort((a, b) => b.created_at.localeCompare(a.created_at)).slice(0, Number(url.searchParams.get("limit") ?? 1000));
    const out = rows.map((t) => pick(t, cols));
    if (one) send(res, 200, out[0] ?? null);
    else list(out);
    return true;
  }
  if (req.method === "GET" && path === "/rest/v1/chat_messages") {
    const cols = selectCols(url, MESSAGE_COLUMNS, "chat_messages", send, res);
    if (!cols) return true;
    const thread = eq(url, "thread_id");
    list((isOwner ? messages : []).filter((m) => m.thread_id === thread).sort((a, b) => a.seq - b.seq).map((m) => pick(m, cols)));
    return true;
  }
  if (req.method === "GET" && path === "/rest/v1/chat_memories" && url.searchParams.has("id")) {
    // The page's one read of a graded view's memory, whatever its status: select id,status where id = $1.
    const cols = selectCols(url, ["id", "status"], "chat_memories", send, res);
    if (!cols) return true;
    const id = eq(url, "id");
    const out = (isOwner ? memories : []).filter((m) => m.id === id).map((m) => pick(m, cols));
    if (one) send(res, 200, out[0] ?? null);
    else list(out);
    return true;
  }
  if (req.method === "GET" && path === "/rest/v1/chat_memories") {
    const cols = selectCols(url, MEMORY_COLUMNS, "chat_memories", send, res);
    if (!cols) return true;
    const kind = eq(url, "kind");
    const by = url.searchParams.get("check_by")?.replace(/^lte\./, "") ?? null;
    let rows = (isOwner ? memories : []).filter((m) => m.status === "active" && (!kind || m.kind === kind));
    if (by) rows = rows.filter((m) => m.check_by && m.check_by <= by).sort((a, b) => a.check_by.localeCompare(b.check_by) || a.created_at.localeCompare(b.created_at));
    list(rows.map((m) => pick(m, cols)));
    return true;
  }
  if (req.method === "GET" && ["/rest/v1/quiz_items", "/rest/v1/quiz_answers", "/rest/v1/quiz_grades"].includes(path)) {
    const table = path.slice("/rest/v1/".length);
    const [allowed, rows, key] =
      table === "quiz_items"
        ? [ITEM_COLUMNS, items, url.searchParams.has("thread_id") ? "thread_id" : "subject_kind"]
        : table === "quiz_answers"
          ? [ANSWER_COLUMNS, answers, "quiz_item_id"]
          : [GRADE_COLUMNS, grades, "answer_id"];
    const cols = selectCols(url, allowed, table, send, res);
    if (!cols) return true;
    const raw = url.searchParams.get(key) ?? "";
    // eq.X, or in.(X,Y) as supabase-js writes it for .in() (ids need no quotes).
    const want = raw.startsWith("in.(") && raw.endsWith(")") ? raw.slice(4, -1).split(",").map((x) => x.replace(/^"|"$/g, "")) : [raw.replace(/^eq\./, "")];
    const out = (isOwner ? rows : []).filter((r) => want.includes(r[key])).map((r) => pick(r, cols));
    if (one) send(res, 200, out[0] ?? null);
    else list(out);
    return true;
  }

  const rpc = path.match(/^\/rest\/v1\/rpc\/((?:chat|quiz)_[a-z_]+)$/)?.[1];
  if (req.method !== "POST" || !rpc) return false;
  if (!isOwner) return send(res, 200, { ok: false, reason: "not_owner" }), true;
  const a = await body(req);
  switch (rpc) {
    case "chat_limits":
      send(res, 200, { ok: true, model: "claude-sonnet-5-5", call_max_usd: fault === "call-max-low" ? 0.000001 : 0.5, day_usd: 2, month_usd: 20, max_rounds: 6, max_tokens: 8000, max_input_tokens: 150000, quiz_busy_seconds: 90 });
      return true;
    case "chat_open_quiz": {
      const i = openItem();
      send(res, 200, i ? { ok: true, open: true, item: i.id, thread: i.thread_id, subject_kind: i.subject_kind, subject_key: i.subject_key, subject_date: i.subject_date, reasoning_only: i.reasoning_only, asked_at: i.asked_at } : { ok: true, open: false });
      return true;
    }
    case "quiz_ask": {
      // bad_args as build's 1700: a title of 1–200 characters, not blank; reasoning_only set, and true for a view.
      const title = a.p_title;
      if (typeof title !== "string" || !title.trim() || title.length > 200 || typeof a.p_reasoning_only !== "boolean" || (a.p_subject_kind === "view" && !a.p_reasoning_only)) {
        return send(res, 200, { ok: false, reason: "bad_args" }), true;
      }
      if (openItem()) return send(res, 200, { ok: false, reason: "quiz_open" }), true;
      if (items.some((i) => i.subject_kind === a.p_subject_kind && i.subject_key === a.p_subject_key)) return send(res, 200, { ok: false, reason: "already_asked" }), true;
      const i = ask(String(a.p_subject_kind), String(a.p_subject_key), a.p_subject_date ?? null, String(a.p_question), a.p_facts ?? null, title, a.p_reasoning_only);
      send(res, 200, { ok: true, item: i.id, thread: i.thread_id, asked_at: i.asked_at });
      return true;
    }
    case "quiz_skip": {
      const i = items.find((x) => x.id === a.p_item);
      if (!i) return send(res, 200, { ok: false, reason: "unknown_item" }), true;
      if (i.skipped_at) return send(res, 200, { ok: false, reason: "already_skipped" }), true;
      if (answers.some((x) => x.quiz_item_id === i.id)) return send(res, 200, { ok: false, reason: "already_answered" }), true;
      i.skipped_at = new Date().toISOString();
      send(res, 200, { ok: true, skipped_at: i.skipped_at });
      return true;
    }
    case "chat_reserve": {
      const t = threads.find((x) => x.id === a.p_thread);
      if (!t) return send(res, 200, { ok: false, reason: "unknown_thread" }), true;
      if (t.archived_at) return send(res, 200, { ok: false, reason: "archived" }), true;
      if (a.p_purpose === "grade") {
        // 'grade' only for this thread's item, answered and not graded (a second one is not refused: quiz_grade keeps one).
        const i = items.find((x) => x.id === a.p_item && x.thread_id === t.id);
        const ans = i && answers.find((x) => x.quiz_item_id === i.id);
        if (!i || i.skipped_at || !ans || grades.some((g) => g.answer_id === ans.id)) return send(res, 200, { ok: false, reason: "not_gradable" }), true;
      } else if (openItem()) {
        return send(res, 200, { ok: false, reason: "quiz_open" }), true;
      }
      if (fault === "day-cap") {
        const midnight = new Date(`${new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York" }).format(new Date(Date.now() + 86_400_000))}T05:00:00Z`).toISOString();
        return send(res, 200, { ok: false, reason: "day_cap", resets_at: midnight }), true;
      }
      send(res, 200, { ok: true, reservation: randomUUID(), remaining_day_usd: 1, remaining_month_usd: 10 });
      return true;
    }
    case "quiz_answer": {
      const i = items.find((x) => x.id === a.p_item);
      if (!i) return send(res, 200, { ok: false, reason: "unknown_item" }), true;
      if (i.skipped_at) return send(res, 200, { ok: false, reason: "skipped" }), true;
      if (answers.some((x) => x.quiz_item_id === i.id)) return send(res, 200, { ok: false, reason: "already_answered" }), true;
      const text = typeof a.p_answer === "string" ? a.p_answer : "";
      const c = a.p_confidence;
      if (!text.trim() || [...text].length > 4000 || !Number.isInteger(c) || c < 0 || c > 100) return send(res, 200, { ok: false, reason: "bad_args" }), true;
      const row = { id: randomUUID(), quiz_item_id: i.id, answer: text, confidence: c, answered_at: new Date().toISOString() };
      answers.push(row);
      send(res, 200, { ok: true, answer: row.id, answered_at: row.answered_at });
      return true;
    }
    case "quiz_grade": {
      const ans = answers.find((x) => x.id === a.p_answer);
      if (!ans) return send(res, 200, { ok: false, reason: "no_answer" }), true;
      const i = items.find((x) => x.id === ans.quiz_item_id);
      if (i.skipped_at) return send(res, 200, { ok: false, reason: "skipped" }), true;
      if (grades.some((g) => g.answer_id === ans.id)) return send(res, 200, { ok: false, reason: "already_graded" }), true;
      const keys = ["mechanism", "direction", "evidence", "alternative", "calibration"];
      const reasons = a.p_reasons;
      const markOk = (m) => Number.isInteger(m) && m >= 0 && m <= 2;
      if (!reasons || typeof reasons !== "object" || Object.keys(reasons).sort().join() !== [...keys].sort().join() || !["evidence", "alternative", "calibration"].every((k) => markOk(a[`p_${k}`])) || typeof a.p_lesson_keepable !== "boolean" || typeof a.p_model !== "string" || !a.p_model || a.p_model.length > 100) {
        return send(res, 200, { ok: false, reason: "bad_args" }), true;
      }
      const none = a.p_mechanism === null && a.p_direction === null;
      const both = markOk(a.p_mechanism) && markOk(a.p_direction);
      if (i.reasoning_only ? !none : !both) return send(res, 200, { ok: false, reason: "grade_shape" }), true;
      const g = { id: randomUUID(), answer_id: ans.id, lesson: a.p_lesson ?? null, lesson_keepable: a.p_lesson_keepable, model: a.p_model, graded_at: new Date().toISOString() };
      for (const k of keys) {
        g[k] = a[`p_${k}`];
        g[`${k}_reason`] = reasons[k] ?? null;
      }
      grades.push(g);
      send(res, 200, { ok: true, grade: g.id, graded_at: g.graded_at, keepable: g.lesson_keepable, lesson_dropped: false, reasons_dropped: [] });
      return true;
    }
    case "chat_keep_lesson": {
      const g = grades.find((x) => x.id === a.p_grade);
      if (!g) return send(res, 200, { ok: false, reason: "unknown_grade" }), true;
      if (!g.lesson_keepable || !g.lesson) return send(res, 200, { ok: false, reason: "not_keepable" }), true;
      if (g.kept) return send(res, 200, { ok: false, reason: "already_kept" }), true;
      g.kept = true;
      const m = { id: randomUUID(), kind: "lesson", origin: "tutor", text: g.lesson, change_my_mind: null, check_by: null, status: "active", retired_at: null, created_at: new Date().toISOString() };
      memories.unshift(m);
      send(res, 200, { ok: true, memory: m.id });
      return true;
    }
    case "chat_settle":
      send(res, 200, { ok: true, kind: a.p_opened ? "settled" : "released", over_estimate: false });
      return true;
    case "chat_append": {
      const t = threads.find((x) => x.id === a.p_thread);
      if (!t) return send(res, 200, { ok: false, reason: "unknown_thread" }), true;
      if (t.archived_at) return send(res, 200, { ok: false, reason: "archived" }), true;
      const r = appendRow(t.id, String(a.p_role), a.p_text ?? null, a.p_content ?? null);
      send(res, 200, { ok: true, message: r.id, seq: r.seq });
      return true;
    }
    case "chat_remember": {
      const src = messages.find((m) => m.id === a.p_source_message);
      if (!src || src.role !== "user" || !src.text?.includes(String(a.p_text))) return send(res, 200, { ok: false, reason: "not_owner_words" }), true;
      const m = { id: randomUUID(), kind: String(a.p_kind), origin: "owner_words", text: String(a.p_text), change_my_mind: a.p_change_my_mind ?? null, check_by: a.p_check_by ?? null, status: "active", retired_at: null, created_at: new Date().toISOString() };
      memories.unshift(m);
      send(res, 200, { ok: true, memory: m.id });
      return true;
    }
    default:
      send(res, 404, { code: "PGRST202", message: `Could not find the function public.${rpc}` });
      return true;
  }
}
