import { randomUUID } from "node:crypto";
import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
import { handleArchive, handleKeep, handleRetire, type ManageDeps, type ManageRouteClient } from "@/lib/tutor/manage";

const SITE = "https://principles.example";
const ITEM = randomUUID();
const ANSWER = randomUUID();
const ENV = { SITE_URL: SITE, VERCEL_ENV: "production" } as Record<string, string>;
const NOW = Date.parse("2026-12-09T16:00:00Z");

const post = (path: string, body: unknown, headers: Record<string, string> = {}) =>
  new Request(`${SITE}${path}`, { method: "POST", headers: { "content-type": "application/json", origin: SITE, ...headers }, body: JSON.stringify(body) });
const retire = (body: unknown, h?: Record<string, string>) => post("/tutor/api/memory/retire", body, h);
const archive = (body: unknown, h?: Record<string, string>) => post("/tutor/api/thread/archive", body, h);
const keep = (body: unknown, h?: Record<string, string>) => post("/tutor/api/quiz/keep", body, h);

/** The two writes as owner-only RLS and build's triggers answer them, with the state filters the store sends. */
class FakeManageDb implements ManageRouteClient {
  access: string | null = "owner";
  memories = new Map<string, "active" | "retired">();
  threads = new Map<string, string | null>();
  /** A PostgREST error to answer the next write with. */
  fail: { code: string; message: string } | null = null;
  /** A row to answer with instead of the real one (a bad reply). */
  reply: unknown = undefined;
  writes: { table: string; id: string; at?: string }[] = [];
  /** A quiz a thread holds, and how far it got. */
  quizzes = new Map<string, "open" | "answered" | "graded" | "skipped">();
  auth = { getUser: async () => ({ data: { user: { id: "e225e3c0-9b82-5143-8069-a09342260d47" } }, error: null }) };

  /** chat_keep_lesson's reply, and the grades it was called with. */
  keepReply: unknown = { ok: true, memory: "5b2f8e3c-6c1d-4f4e-9a59-2b7d8f0c1e11" };
  kept: unknown[] = [];

  async rpc(fn: string, args: Record<string, unknown> = {}) {
    if (fn === "my_access") return { data: this.access, error: null };
    if (fn === "chat_keep_lesson") {
      this.kept.push(args.p_grade);
      return { data: this.keepReply, error: null };
    }
    return { data: null, error: { code: "PGRST202" } };
  }
  async selectAskedKeys() {
    return { data: [], error: null };
  }
  async selectDueViews() {
    return { data: [], error: null };
  }
  async selectQuizItemByThread(thread: string) {
    const st = this.quizzes.get(thread);
    if (!st) return { data: null, error: null };
    return {
      data: { id: ITEM, thread_id: thread, subject_kind: "day", subject_key: "2024-12-03", subject_date: "2024-12-03", question: "What moved?", facts: {}, reasoning_only: false, asked_at: "2026-12-09T15:00:00Z", skipped_at: st === "skipped" ? "2026-12-09T15:30:00Z" : null },
      error: null,
    };
  }
  async selectQuizAnswer(item: string) {
    const st = [...this.quizzes.values()][0];
    if (st !== "answered" && st !== "graded") return { data: null, error: null };
    return { data: { id: ANSWER, quiz_item_id: item, answer: "Rates.", confidence: 50, answered_at: "2026-12-09T15:40:00Z" }, error: null };
  }
  async selectQuizGrade(answer: string) {
    if ([...this.quizzes.values()][0] !== "graded") return { data: null, error: null };
    return {
      data: { id: randomUUID(), answer_id: answer, mechanism: 1, direction: 1, evidence: 1, alternative: 1, calibration: 1, mechanism_reason: null, direction_reason: null, evidence_reason: null, alternative_reason: null, calibration_reason: null, lesson: "Name the release.", lesson_keepable: false, model: "m", graded_at: "2026-12-09T15:41:00Z" },
      error: null,
    };
  }
  async retireMemory(id: string) {
    this.writes.push({ table: "chat_memories", id });
    if (this.fail) return { data: null, error: this.fail };
    if (this.reply !== undefined) return { data: this.reply, error: null };
    if (this.memories.get(id) !== "active") return { data: [], error: null };
    this.memories.set(id, "retired");
    return { data: [{ id, status: "retired", retired_at: "2026-12-09T16:00:00Z" }], error: null };
  }
  async archiveThread(id: string, at: string) {
    this.writes.push({ table: "chat_threads", id, at });
    if (this.fail) return { data: null, error: this.fail };
    if (this.reply !== undefined) return { data: this.reply, error: null };
    if (!this.threads.has(id) || this.threads.get(id) !== null) return { data: [], error: null };
    this.threads.set(id, at);
    return { data: [{ id, title: "A conversation", created_at: "2026-12-08T15:00:00Z", archived_at: at }], error: null };
  }
}

function setup(over: Partial<ManageDeps> = {}) {
  const db = new FakeManageDb();
  const deps: ManageDeps = { env: ENV, fixtures: false, supabase: async () => db, now: () => NOW, ...over };
  return { db, deps };
}
const body = async (r: Response) => (await r.json()) as Record<string, unknown>;

describe("POST /tutor/api/memory/retire", () => {
  it("retires an active memory once; a repeat changes nothing and says so only as changed:false", async () => {
    const s = setup();
    const id = randomUUID();
    s.db.memories.set(id, "active");
    const a = await handleRetire(retire({ memory: id }), s.deps);
    expect(a.status).toBe(200);
    expect(await body(a)).toEqual({ ok: true, changed: true });
    expect(s.db.memories.get(id)).toBe("retired");
    expect(await body(await handleRetire(retire({ memory: id }), s.deps))).toEqual({ ok: true, changed: false });
  });

  it("a memory that isn't the owner's, or doesn't exist, is the same silent no-op", async () => {
    const s = setup();
    expect(await body(await handleRetire(retire({ memory: randomUUID() }), s.deps))).toEqual({ ok: true, changed: false });
  });

  it("refuses where the tutor isn't, from another site, a bad body, and anyone not the owner, before any write", async () => {
    const id = randomUUID();
    const a = setup({ fixtures: true });
    expect((await handleRetire(retire({ memory: id }), a.deps)).status).toBe(404);
    const b = setup();
    expect((await handleRetire(retire({ memory: id }, { origin: "https://evil.example" }), b.deps)).status).toBe(403);
    for (const bad of [{}, { memory: "not-a-uuid" }, { memory: id, status: "active" }, { thread: id }]) {
      const c = setup();
      expect((await handleRetire(retire(bad), c.deps)).status).toBe(400);
      expect(c.db.writes).toEqual([]);
    }
    const d = setup();
    d.db.access = "reader";
    expect(await body(await handleRetire(retire({ memory: id }), d.deps))).toEqual({ ok: false, reason: "not_owner" });
    expect(d.db.writes).toEqual([]);
    expect(a.db.writes).toEqual([]);
    expect(b.db.writes).toEqual([]);
  });

  it("a refused write (build's 23514 or 42501) or a reply about another row is 503, never ok", async () => {
    const id = randomUUID();
    for (const fail of [
      { code: "23514", message: "chat_memories: retiring an active memory is the only change" },
      { code: "42501", message: "permission denied for table chat_memories" },
    ]) {
      const s = setup();
      s.db.fail = fail;
      const r = await handleRetire(retire({ memory: id }), s.deps);
      expect(r.status).toBe(503);
      expect(await body(r)).toEqual({ ok: false, reason: "unread" });
    }
    const s = setup();
    s.db.reply = [{ id: randomUUID(), status: "retired", retired_at: null }];
    expect((await handleRetire(retire({ memory: id }), s.deps)).status).toBe(503);
    const t = setup();
    t.db.reply = [{ id, status: "active", retired_at: null }];
    expect((await handleRetire(retire({ memory: id }), t.deps)).status).toBe(503);
  });
});

describe("POST /tutor/api/thread/archive", () => {
  it("archives once, sending the time (the trigger stamps its own); a repeat changes nothing", async () => {
    const s = setup();
    const id = randomUUID();
    s.db.threads.set(id, null);
    expect(await body(await handleArchive(archive({ thread: id }), s.deps))).toEqual({ ok: true, changed: true });
    expect(s.db.writes[0]).toEqual({ table: "chat_threads", id, at: "2026-12-09T16:00:00.000Z" });
    expect(await body(await handleArchive(archive({ thread: id }), s.deps))).toEqual({ ok: true, changed: false });
  });

  it("refuses a bad body and anyone not the owner before any write; a refused write is 503", async () => {
    const id = randomUUID();
    const a = setup();
    expect((await handleArchive(archive({ thread: id, archived_at: null }), a.deps)).status).toBe(400);
    const b = setup();
    b.db.access = null;
    expect(await body(await handleArchive(archive({ thread: id }), b.deps))).toEqual({ ok: false, reason: "not_owner" });
    expect([...a.db.writes, ...b.db.writes]).toEqual([]);
    for (const fail of [
      { code: "23514", message: "chat_threads: an archived thread stays archived" },
      { code: "42501", message: "permission denied for table chat_threads" },
    ]) {
      const s = setup();
      s.db.fail = fail;
      expect((await handleArchive(archive({ thread: id }), s.deps)).status).toBe(503);
    }
    const s = setup();
    s.db.reply = [{ id, title: "t", created_at: "2026-12-08T15:00:00Z", archived_at: null }];
    expect((await handleArchive(archive({ thread: id }), s.deps)).status).toBe(503);
  });

  it("refuses a conversation whose quiz is open or answered but not graded, writing nothing (s1)", async () => {
    for (const st of ["open", "answered"] as const) {
      const s = setup();
      const id = randomUUID();
      s.db.threads.set(id, null);
      s.db.quizzes.set(id, st);
      const r = await handleArchive(archive({ thread: id }), s.deps);
      expect(r.status, st).toBe(409);
      expect(await body(r)).toEqual({ ok: false, reason: "quiz_unfinished" });
      expect(s.db.writes).toEqual([]);
      expect(s.db.threads.get(id)).toBeNull();
    }
    for (const st of ["skipped", "graded"] as const) {
      const s = setup();
      const id = randomUUID();
      s.db.threads.set(id, null);
      s.db.quizzes.set(id, st);
      expect(await body(await handleArchive(archive({ thread: id }), s.deps)), st).toEqual({ ok: true, changed: true });
    }
  });
});

describe("archive: build's trigger refusal", () => {
  it("23514 with the message quiz_unfinished (the quiz changed after the route's check) is the same 409; nothing else is", async () => {
    const id = randomUUID();
    const s = setup();
    s.db.fail = { code: "23514", message: "quiz_unfinished" };
    const r = await handleArchive(archive({ thread: id }), s.deps);
    expect(r.status).toBe(409);
    expect(await body(r)).toEqual({ ok: false, reason: "quiz_unfinished" });
    for (const fail of [
      { code: "23514", message: "quiz_unfinished: open" },
      { code: "23514", message: "Quiz_unfinished" },
      { code: "23505", message: "quiz_unfinished" },
    ]) {
      const t = setup();
      t.db.fail = fail;
      expect((await handleArchive(archive({ thread: id }), t.deps)).status, JSON.stringify(fail)).toBe(503);
    }
  });
});

describe("POST /tutor/api/quiz/keep", () => {
  it("keeps a graded quiz's lesson; kept already is the same success", async () => {
    const grade = randomUUID();
    const s = setup();
    expect(await body(await handleKeep(keep({ grade }), s.deps))).toEqual({ ok: true, kept: true });
    expect(s.db.kept).toEqual([grade]);
    s.db.keepReply = { ok: false, reason: "already_kept" };
    const r = await handleKeep(keep({ grade }), s.deps);
    expect([r.status, await body(r)]).toEqual([200, { ok: true, kept: true }]);
  });

  it("an unknown grade is 404; one that can't be kept is 409; not the owner's is 403", async () => {
    for (const [reason, status] of [["unknown_grade", 404], ["not_keepable", 409], ["not_owner", 403]] as const) {
      const s = setup();
      s.db.keepReply = { ok: false, reason };
      const r = await handleKeep(keep({ grade: randomUUID() }), s.deps);
      expect([r.status, await body(r)]).toEqual([status, { ok: false, reason }]);
    }
  });

  it("takes the turn route's guards before calling anything; a failed or odd reply is 503", async () => {
    const grade = randomUUID();
    const a = setup();
    expect((await handleKeep(keep({ grade, extra: 1 }), a.deps)).status).toBe(400);
    expect((await handleKeep(keep({ grade: "nope" }), a.deps)).status).toBe(400);
    expect((await handleKeep(keep({ grade }, { origin: "https://elsewhere.example" }), a.deps)).status).toBe(403);
    const b = setup();
    b.db.access = "reader";
    expect((await handleKeep(keep({ grade }), b.deps)).status).toBe(403);
    expect([...a.db.kept, ...b.db.kept]).toEqual([]);
    const c = setup();
    c.db.keepReply = { ok: true };
    expect((await handleKeep(keep({ grade }), c.deps)).status).toBe(503);
  });
});
