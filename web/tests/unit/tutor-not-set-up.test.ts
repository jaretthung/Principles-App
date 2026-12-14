import { describe, expect, it } from "vitest";
import { openQuiz, tutorDb, TutorDbError, type RpcClient } from "@/lib/tutor/db";
import { NOT_SET_UP, NOT_SET_UP_LINE, readMemories, readTutorView } from "@/lib/tutor/page-data";

// Before migration 1700 is applied, PostgREST answers a read of a tutor table or function with one of four codes,
// depending on its version (db.ts, NOT_THERE). Those four, matched on the code alone, mean "the tutor isn't set up
// yet"; every other failure is still "couldn't read". The messages here are PostgREST's own, and nothing reads them.
const TABLE_GONE = [
  { code: "PGRST205", message: "Could not find the table 'public.chat_threads' in the schema cache" },
  { code: "42P01", message: 'relation "public.chat_threads" does not exist' },
];
const FUNCTION_GONE = [
  { code: "PGRST202", message: "Could not find the function public.chat_open_quiz without parameters in the schema cache" },
  { code: "42883", message: "function public.chat_open_quiz() does not exist" },
];
// Each other way a read fails: a timeout, a missing grant, a bad token, a code-less error, and the same words as a
// missing table under another code (the words don't count).
const OTHER = [
  { code: "57014", message: "canceling statement due to statement timeout" },
  { code: "42501", message: "permission denied for table chat_threads" },
  { code: "PGRST301", message: "JWT expired" },
  { message: "fetch failed" },
  { code: "XX000", message: 'relation "public.chat_threads" does not exist' },
];

const T = "11111111-1111-4111-8111-111111111111";
const thread = { id: T, title: "t", created_at: "2026-12-09T15:00:00Z", archived_at: null };
const ok = <T>(data: T) => ({ data, error: null });
const no = (error: unknown) => ({ data: null, error });

/** A database whose thread list and open-quiz call answer as given; nothing else is ever read here. */
function db(threads: { data: unknown; error: unknown }, quiz: { data: unknown; error: unknown }) {
  const reads: string[] = [];
  const read = <R>(name: string, r: R) => {
    reads.push(name);
    return Promise.resolve(r);
  };
  const unexpected = (name: string) => () => read(name, no({ message: `${name} read` }));
  return {
    reads,
    client: {
      selectThreads: () => read("chat_threads", threads),
      rpc: (fn: string) => read(`rpc ${fn}`, fn === "chat_open_quiz" ? quiz : no({ message: "unexpected" })),
      selectThread: unexpected("chat_thread"),
      selectMessages: unexpected("chat_messages"),
      insertThread: unexpected("insert"),
      selectQuizItemByThread: unexpected("quiz_items"),
      selectQuizAnswer: unexpected("quiz_answers"),
      selectQuizGrade: unexpected("quiz_grades"),
      selectAskedKeys: unexpected("quiz_items.keys"),
      selectDueViews: unexpected("chat_memories.due"),
      selectMemoryStatus: unexpected("chat_memories.status"),
    },
  };
}
const noBrief = { brief: async () => null };
const QUIZ_CLOSED = ok({ ok: true, open: false });

describe("the tutor isn't set up yet: a missing table or function, by its code alone", () => {
  it("says so in words that give no advice to reload", () => {
    expect(NOT_SET_UP_LINE).toBe("The tutor isn’t set up yet.");
    expect(NOT_SET_UP_LINE).not.toMatch(/reload|try again/i);
  });

  it.each([...TABLE_GONE, ...FUNCTION_GONE].map((e) => [e.code, e] as const))("%s, from a function or a table, marks the error not set up", async (_c, error) => {
    const fn = tutorDb({ rpc: async () => no(error) } satisfies RpcClient);
    await expect(fn.limits()).rejects.toMatchObject({ name: "TutorDbError", notSetUp: true });
    await expect(openQuiz({ rpc: async () => no(error) })).rejects.toMatchObject({ notSetUp: true });
  });

  it.each(OTHER.map((e) => [e.code ?? "no code", e] as const))("%s is a failed read, not 'not set up'", async (_c, error) => {
    await expect(tutorDb({ rpc: async () => no(error) }).limits()).rejects.toMatchObject({ notSetUp: false });
  });

  it("a thrown request or a reply of the wrong shape is a failed read too", async () => {
    await expect(tutorDb({ rpc: async () => { throw new Error("network"); } }).limits()).rejects.toMatchObject({ notSetUp: false });
    await expect(tutorDb({ rpc: async () => ok({ ok: true }) }).limits()).rejects.toMatchObject({ notSetUp: false });
    await expect(tutorDb({ rpc: async () => ok({ ok: true }) }).limits()).rejects.toBeInstanceOf(TutorDbError);
  });

  it.each([...TABLE_GONE.map((e) => ["chat_threads", e] as const), ...FUNCTION_GONE.map((e) => ["chat_open_quiz", e] as const)])(
    "/tutor reads NOT_SET_UP when %s answers %o, and reads nothing more",
    async (which, error) => {
      const d = which === "chat_threads" ? db(no(error), QUIZ_CLOSED) : db(ok([thread]), no(error));
      expect(await readTutorView(d.client, { thread: T, day: "2024-12-03" }, noBrief)).toBe(NOT_SET_UP);
      // The two first reads go out side by side; the conversation asked for is never read.
      expect(d.reads.sort()).toEqual(["chat_threads", "rpc chat_open_quiz"]);
    },
  );

  it.each(OTHER.map((e) => [e.code ?? "no code", e] as const))("/tutor reads null (couldn't read) when chat_threads answers %s", async (_c, error) => {
    expect(await readTutorView(db(no(error), QUIZ_CLOSED).client, {}, noBrief)).toBeNull();
    expect(await readTutorView(db(ok([thread]), no(error)).client, {}, noBrief)).toBeNull();
  });

  it("a not-set-up read is logged once on the server, with its code and the read's name only; an ordinary failure isn't", async () => {
    const lines: string[] = [];
    const log = (l: string) => lines.push(l);
    // Both first reads fail: the page stops at the first, so one line.
    const both = db(no(TABLE_GONE[1]), no(FUNCTION_GONE[0]));
    expect(await readTutorView(both.client, {}, { ...noBrief, log })).toBe(NOT_SET_UP);
    expect(lines).toHaveLength(1);
    expect(["tutor not set up: 42P01 on chat_threads.list", "tutor not set up: PGRST202 on chat_open_quiz"]).toContain(lines[0]);
    lines.length = 0;
    await readTutorView(db(ok([thread]), no(FUNCTION_GONE[1])).client, {}, { ...noBrief, log });
    expect(lines).toEqual(["tutor not set up: 42883 on chat_open_quiz"]);
    lines.length = 0;
    await readMemories({ selectMemories: () => Promise.resolve(no(TABLE_GONE[0])) }, log);
    expect(lines).toEqual(["tutor not set up: PGRST205 on chat_memories.select"]);
    // Nothing from the database but the code: no message text.
    lines.length = 0;
    for (const e of OTHER) {
      expect(await readTutorView(db(no(e), QUIZ_CLOSED).client, {}, { ...noBrief, log })).toBeNull();
      expect(await readMemories({ selectMemories: () => Promise.resolve(no(e)) }, log)).toBeNull();
    }
    expect(lines).toEqual([]);
  });

  it("the error carries only a NOT_THERE code, never another code or the database's words", async () => {
    for (const e of [...TABLE_GONE, ...FUNCTION_GONE]) {
      const err = await tutorDb({ rpc: async () => no(e) }).limits().catch((x: unknown) => x);
      expect(err).toMatchObject({ notThereCode: e.code, notSetUp: true });
      expect((err as Error).message).toBe(`tutor db: chat_limits isn't there (${e.code})`);
    }
    for (const e of OTHER) {
      const err = await tutorDb({ rpc: async () => no(e) }).limits().catch((x: unknown) => x);
      expect(err).toMatchObject({ notThereCode: null, notSetUp: false });
      expect((err as Error).message).toBe("tutor db: chat_limits failed");
    }
  });

  it("/tutor/memory reads NOT_SET_UP for the four codes, null for any other failure, and the rows when there are some", async () => {
    const mem = (r: { data: unknown; error: unknown } | Error) => ({
      selectMemories: () => (r instanceof Error ? Promise.reject(r) : Promise.resolve(r)),
    });
    for (const e of [...TABLE_GONE, ...FUNCTION_GONE]) expect(await readMemories(mem(no(e))), e.code).toBe(NOT_SET_UP);
    for (const e of OTHER) expect(await readMemories(mem(no(e))), e.code ?? "no code").toBeNull();
    expect(await readMemories(mem(new Error("network")))).toBeNull();
    expect(await readMemories(mem(ok([{ id: "x" }])))).toBeNull();
    const row = { id: T, kind: "view", origin: "chat", text: "Rates lead.", change_my_mind: null, check_by: null, status: "active", created_at: "2026-12-09T15:00:00Z" };
    expect(await readMemories(mem(ok([row])))).toEqual([row]);
    expect(await readMemories(mem(ok([])))).toEqual([]);
  });
});
