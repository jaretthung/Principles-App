// The tutor's tables and functions for tests/e2e/mock-supabase.mjs, loaded only with MOCK_TUTOR=1 (the stand-in on
// 54402, for the live tutor server on 3120). Shapes are build's 1700 replies, as the unit tests' fake has them:
//
//   GET  /rest/v1/chat_threads    the caller's threads, THREAD_COLUMNS only; ?id=eq.X for one, else newest first
//   POST /rest/v1/chat_threads    a new thread {title}
//   GET  /rest/v1/chat_messages   ?thread_id=eq.X, ordered by seq
//   GET  /rest/v1/chat_memories   status=eq.active, optional kind=eq.K
//   POST /rest/v1/rpc/chat_limits | chat_open_quiz | chat_reserve | chat_settle | chat_append | chat_remember
//   POST /mock/tutor-seed?name=archived|quiz   adds an archived conversation, or opens a quiz in a new one
//   POST /mock/tutor-reset                     forgets everything
//
// Only the owner reads or writes; anyone else gets no rows, as owner-only RLS does. Column lists are checked: a
// select of a column the page must not read (user_id) is refused as a missing grant would be.

import { randomUUID } from "node:crypto";

const THREAD_COLUMNS = ["id", "title", "created_at", "archived_at"];
const MESSAGE_COLUMNS = ["id", "thread_id", "seq", "role", "text", "content", "marks", "marked_at", "created_at"];
const MEMORY_COLUMNS = ["id", "kind", "origin", "text", "change_my_mind", "check_by", "status", "created_at"];

let threads = [];
let messages = [];
let memories = [];
let quiz = null;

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
    quiz = null;
    send(res, 204);
    return true;
  }
  if (req.method === "POST" && path === "/mock/tutor-seed") {
    const name = url.searchParams.get("name");
    const t = { id: randomUUID(), title: name === "quiz" ? "Quiz: what moved long Treasuries?" : "An old conversation", created_at: new Date(Date.now() - 86_400_000).toISOString(), archived_at: null };
    threads.push(t);
    if (name === "archived") {
      appendRow(t.id, "user", "What moved on 2024-12-03?", null);
      appendRow(t.id, "assistant", "The app recorded TLT down on [[day:2024-12-03]].", []);
      t.archived_at = new Date().toISOString();
    } else if (name === "quiz") {
      appendRow(t.id, "assistant", "What moved long Treasuries on 2024-12-03, and how sure are you?", []);
      quiz = { item: randomUUID(), thread: t.id };
    } else {
      send(res, 400, { message: "name is archived or quiz" });
      return true;
    }
    send(res, 200, { thread: t.id });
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
  if (req.method === "GET" && path === "/rest/v1/chat_memories") {
    const cols = selectCols(url, MEMORY_COLUMNS, "chat_memories", send, res);
    if (!cols) return true;
    const kind = eq(url, "kind");
    list((isOwner ? memories : []).filter((m) => m.status === "active" && (!kind || m.kind === kind)).map((m) => pick(m, cols)));
    return true;
  }

  const rpc = path.match(/^\/rest\/v1\/rpc\/(chat_[a-z_]+)$/)?.[1];
  if (req.method !== "POST" || !rpc) return false;
  if (!isOwner) return send(res, 200, { ok: false, reason: "not_owner" }), true;
  const a = await body(req);
  switch (rpc) {
    case "chat_limits":
      send(res, 200, { ok: true, model: "claude-sonnet-5-5", call_max_usd: 0.5, day_usd: 2, month_usd: 20, max_rounds: 6, max_tokens: 8000, max_input_tokens: 150000, quiz_busy_seconds: 90 });
      return true;
    case "chat_open_quiz":
      send(res, 200, quiz ? { ok: true, open: true, item: quiz.item, thread: quiz.thread } : { ok: true, open: false });
      return true;
    case "chat_reserve":
      send(res, 200, quiz ? { ok: false, reason: "quiz_open" } : { ok: true, reservation: randomUUID(), remaining_day_usd: 1, remaining_month_usd: 10 });
      return true;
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
      const m = { id: randomUUID(), kind: String(a.p_kind), origin: "owner_words", text: String(a.p_text), change_my_mind: a.p_change_my_mind ?? null, check_by: a.p_check_by ?? null, status: "active", created_at: new Date().toISOString() };
      memories.unshift(m);
      send(res, 200, { ok: true, memory: m.id });
      return true;
    }
    default:
      send(res, 404, { code: "PGRST202", message: `Could not find the function public.${rpc}` });
      return true;
  }
}
