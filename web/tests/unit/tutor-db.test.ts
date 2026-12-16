import { describe, expect, it } from "vitest";
import { gradedItems, readQuiz, tutorDb, TutorDbError, viewItems, type QuizClient, type RpcClient, type ViewHistoryClient } from "@/lib/tutor/db";

const ID = "5468c5e1-be5c-570a-bf4b-8f09fed16c92";

/** An rpc() that answers one reply and records what it was asked. */
function rpc(reply: { data?: unknown; error?: unknown } | Error) {
  const asked: { fn: string; args: Record<string, unknown> | undefined }[] = [];
  const db: RpcClient = {
    rpc: async (fn, args) => {
      asked.push({ fn, args });
      if (reply instanceof Error) throw reply;
      return { data: reply.data ?? null, error: reply.error ?? null };
    },
  };
  return { asked, db: tutorDb(db) };
}

describe("the 1700 adapter", () => {
  it("reserve: sends the four arguments and reads the reservation id", async () => {
    const { asked, db } = rpc({ data: { ok: true, reservation: ID, remaining_day_usd: 0.3, remaining_month_usd: 18.2 } });
    expect(await db.reserve("t", 0.455)).toEqual({ ok: true, reservation: ID, remaining_day_usd: 0.3, remaining_month_usd: 18.2 });
    expect(asked).toEqual([{ fn: "chat_reserve", args: { p_thread: "t", p_estimate_usd: 0.455, p_purpose: "chat", p_item: null } }]);
  });

  it("a refusal keeps its code and resets_at, present, null or absent", async () => {
    expect(await rpc({ data: { ok: false, reason: "day_cap", resets_at: "2024-12-06T05:00:00+00:00" } }).db.reserve("t", 0.1)).toEqual({
      ok: false,
      reason: "day_cap",
      resetsAt: "2024-12-06T05:00:00+00:00",
    });
    expect(await rpc({ data: { ok: false, reason: "quiz_open", resets_at: null } }).db.reserve("t", 0.1)).toEqual({ ok: false, reason: "quiz_open", resetsAt: null });
    expect(await rpc({ data: { ok: false, reason: "unknown_thread" } }).db.reserve("t", 0.1)).toEqual({ ok: false, reason: "unknown_thread", resetsAt: null });
  });

  it("settle sends opened=true with the usage; release sends opened=false at 0", async () => {
    const a = rpc({ data: { ok: true, kind: "settled", over_estimate: false } });
    await a.db.settle(ID, {
      costUsd: 0.0123,
      model: "claude-sonnet-5-5",
      usage: { input_tokens: 10, output_tokens: 20, cache_read_input_tokens: 30, cache_creation_input_tokens: 40 },
      round: 2,
    });
    expect(a.asked[0]).toEqual({
      fn: "chat_settle",
      args: {
        p_reservation: ID,
        p_opened: true,
        p_cost_usd: 0.0123,
        p_model: "claude-sonnet-5-5",
        p_input_tokens: 10,
        p_output_tokens: 20,
        p_cache_read_tokens: 30,
        p_cache_write_tokens: 40,
        p_round: 2,
      },
    });
    const b = rpc({ data: { ok: true, kind: "released", over_estimate: false } });
    expect(await b.db.release(ID, { model: "claude-sonnet-5-5", round: 1 })).toEqual({ ok: true, kind: "released", over_estimate: false });
    expect(b.asked[0]!.args).toMatchObject({ p_opened: false, p_cost_usd: 0 });
  });

  it("append reads the message id and seq", async () => {
    const { asked, db } = rpc({ data: { ok: true, message: ID, seq: 7 } });
    expect(await db.append("t", "tool", null, [{ type: "tool_result", tool_use_id: "x", content: "{}" }])).toEqual({ ok: true, message: ID, seq: 7 });
    expect(asked[0]).toEqual({ fn: "chat_append", args: { p_thread: "t", p_role: "tool", p_text: null, p_content: [{ type: "tool_result", tool_use_id: "x", content: "{}" }] } });
  });

  it("a transport error, a thrown call or an unknown shape throws, never reads as a refusal", async () => {
    await expect(rpc({ error: { code: "PGRST202" } }).db.reserve("t", 0.1)).rejects.toBeInstanceOf(TutorDbError);
    await expect(rpc(new Error("network")).db.reserve("t", 0.1)).rejects.toBeInstanceOf(TutorDbError);
    await expect(rpc({ data: { ok: true } }).db.reserve("t", 0.1)).rejects.toBeInstanceOf(TutorDbError);
    await expect(rpc({ data: { ok: true, reservation: "not-a-uuid", remaining_day_usd: 1, remaining_month_usd: 1 } }).db.reserve("t", 0.1)).rejects.toBeInstanceOf(TutorDbError);
    await expect(rpc({ data: { ok: false, reason: "Day Cap!" } }).db.reserve("t", 0.1)).rejects.toBeInstanceOf(TutorDbError);
    await expect(rpc({ data: null }).db.append("t", "user", "hi", null)).rejects.toBeInstanceOf(TutorDbError);
  });
});

describe("readQuiz: a stored grade must fit its item's reasoning_only (quiz_grade's grade_shape)", () => {
  const T = "11111111-1111-4111-8111-111111111111";
  const I = "22222222-2222-4222-8222-222222222222";
  const A = "33333333-3333-4333-8333-333333333333";
  const item = (reasoning_only: boolean) => ({
    id: I, thread_id: T, subject_kind: reasoning_only ? "view" : "day", subject_key: "k", subject_date: "2024-12-03", question: "q",
    facts: null, reasoning_only, asked_at: "2026-12-09T15:00:00Z", skipped_at: null,
  });
  const grade = (m: number | null, d: number | null) => ({
    id: ID, answer_id: A, mechanism: m, direction: d, evidence: 1, alternative: 2, calibration: 0,
    mechanism_reason: null, direction_reason: null, evidence_reason: "Named the release.", alternative_reason: null, calibration_reason: null,
    lesson: null, lesson_keepable: false, model: "m", graded_at: "2026-12-09T15:03:00Z",
  });
  const db = (i: unknown, g: unknown): QuizClient => ({
    selectAskedKeys: async () => ({ data: [], error: null }),
    selectDueViews: async () => ({ data: [], error: null }),
    selectQuizItemByThread: async () => ({ data: i, error: null }),
    selectQuizAnswer: async () => ({ data: { id: A, quiz_item_id: I, answer: "a", confidence: 60, answered_at: "2026-12-09T15:02:00Z" }, error: null }),
    selectQuizGrade: async () => ({ data: g, error: null }),
  });

  it("reads a reasoning-only grade with no mechanism or direction, and a full grade with both", async () => {
    expect((await readQuiz(db(item(true), grade(null, null)), T))?.grade).toMatchObject({ mechanism: null, direction: null, evidence_reason: "Named the release." });
    expect((await readQuiz(db(item(false), grade(2, 1)), T))?.state).toBe("graded");
  });

  it("refuses a grade that doesn't fit: marks on a reasoning-only item, or one missing on another", async () => {
    await expect(readQuiz(db(item(true), grade(2, 1)), T)).rejects.toBeInstanceOf(TutorDbError);
    await expect(readQuiz(db(item(true), grade(null, 1)), T)).rejects.toBeInstanceOf(TutorDbError);
    await expect(readQuiz(db(item(false), grade(null, null)), T)).rejects.toBeInstanceOf(TutorDbError);
    await expect(readQuiz(db(item(false), grade(2, null)), T)).rejects.toBeInstanceOf(TutorDbError);
  });

  it("refuses an item without reasoning_only", async () => {
    const { reasoning_only: _, ...old } = item(false);
    await expect(readQuiz(db(old, null), T)).rejects.toBeInstanceOf(TutorDbError);
  });
});

describe("the picker's reads of view quizzes' history", () => {
  const I1 = "44444444-4444-4444-8444-444444444444";
  const I2 = "55555555-5555-4555-8555-555555555555";
  const A1 = "66666666-6666-4666-8666-666666666666";
  const client = (items: unknown, answers: unknown = [], grades: unknown = []) => {
    const calls: string[] = [];
    const db: ViewHistoryClient = {
      selectViewItems: async () => (calls.push("items"), { data: items, error: null }),
      selectAnswerIds: async (ids) => (calls.push(`answers:${ids.join(",")}`), { data: answers, error: null }),
      selectGradedAnswers: async (ids) => (calls.push(`grades:${ids.join(",")}`), { data: grades, error: null }),
    };
    return { db, calls };
  };

  it("reads the items, and which of some are graded: an answer and a grade for it", async () => {
    const items = [{ id: I1, subject_key: "m@2026-11-01", asked_at: "2026-11-01T15:00:00Z", skipped_at: null }];
    expect(await viewItems(client(items).db)).toEqual(items);
    const c = client([], [{ id: A1, quiz_item_id: I1 }], [{ answer_id: A1 }]);
    expect(await gradedItems(c.db, [I1, I2])).toEqual(new Set([I1]));
    expect(c.calls).toEqual([`answers:${I1},${I2}`, `grades:${A1}`]);
    expect(await gradedItems(client([], [{ id: A1, quiz_item_id: I1 }], []).db, [I1])).toEqual(new Set());
  });

  it("reads nothing for no items, and no grades for no answers", async () => {
    const a = client([]);
    expect(await gradedItems(a.db, [])).toEqual(new Set());
    expect(a.calls).toEqual([]);
    const b = client([], []);
    await gradedItems(b.db, [I1]);
    expect(b.calls).toEqual([`answers:${I1}`]);
  });

  it("refuses rows it didn't ask for or a bad shape", async () => {
    await expect(viewItems(client([{ id: I1, subject_key: "", asked_at: "x", skipped_at: null }]).db)).rejects.toBeInstanceOf(TutorDbError);
    await expect(gradedItems(client([], [{ id: A1, quiz_item_id: I2 }]).db, [I1])).rejects.toBeInstanceOf(TutorDbError);
    await expect(gradedItems(client([], [{ id: A1, quiz_item_id: I1 }], [{ answer_id: I2 }]).db, [I1])).rejects.toBeInstanceOf(TutorDbError);
  });
});
