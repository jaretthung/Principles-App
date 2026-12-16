import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { buildContext } from "@/lib/tutor/context";
import { QUIZ_ANSWER_COLUMNS, QUIZ_GRADE_COLUMNS, QUIZ_ITEM_COLUMNS, readQuiz, type QuizClient } from "@/lib/tutor/db";
import { replay, type StoredMessage } from "@/lib/tutor/replay";
import { LIMITS, SONNET_5_5, gateRequest } from "@/lib/tutor/spend";

/** build's chat.json (mca.chat_fixtures): rows in the shapes 1700's tables and functions return. */
type Row = StoredMessage & { id: string; thread_id: string };
const chat = JSON.parse(readFileSync(new URL("../../fixtures/chat.json", import.meta.url), "utf8")) as {
  limits: Record<string, unknown> & { prices: Record<string, number>; call_max_usd: number };
  threads: { id: string; archived_at: string | null }[];
  messages: Row[];
  spend: { cases: { name: string; estimate_usd: number; reserve: { ok: boolean; reason?: string } }[] };
};
const rowsOf = (thread: string) => chat.messages.filter((m) => m.thread_id === thread);

describe("chat.json", () => {
  it("every thread with messages replays", () => {
    for (const t of chat.threads) {
      const rows = rowsOf(t.id);
      if (!rows.length) continue;
      const r = replay(rows);
      expect(r.ok ? "ok" : r.reason).toBe("ok");
    }
  });

  it("the context row renders in front of the first owner text, and a tool round replays as the API needs it", () => {
    const r = replay(rowsOf(chat.threads[0]!.id));
    if (!r.ok) throw new Error(r.reason);
    expect(r.messages.map((m) => m.role)).toEqual(["user", "assistant", "user", "assistant", "user"]);
    expect(r.messages[0]?.content).toEqual([
      { type: "text", text: buildContext({ today: "2024-12-05", day: "2024-12-04" }) },
      { type: "text", text: "Why did the 10-year yield jump yesterday? I think the jobs data mattered more than the Fed." },
    ]);
    expect(r.messages[2]?.content.map((b) => b.type)).toEqual(["tool_result"]);
  });

  it("the limits match the tutor's model, prices and caps", () => {
    const l = chat.limits;
    expect(l.model).toBe(SONNET_5_5.model);
    expect(l.prices).toEqual({ input: SONNET_5_5.input, output: SONNET_5_5.output, cache_read: SONNET_5_5.cacheRead, cache_write_x: SONNET_5_5.cacheWrite5m / SONNET_5_5.input });
    expect([l.max_tokens, l.max_input_tokens, l.max_rounds]).toEqual([LIMITS.maxTokens, LIMITS.maxInputTokens, LIMITS.maxRequestsPerTurn]);
  });

  it("an estimate over the call ceiling is refused before chat_reserve, as SQL would refuse it", () => {
    const over = chat.spend.cases.find((c) => c.reserve.reason === "over_call_max")!;
    expect(over.estimate_usd).toBeGreaterThan(chat.limits.call_max_usd);
    // The route's own gate refuses any request whose estimate is above call_max, so SQL's refusal is a backstop.
    expect(gateRequest(150_001, chat.limits.call_max_usd)).toEqual({ ok: false, reason: "conversation_full" });
    expect(gateRequest(150_000, 0.45).ok).toBe(false);
  });
});

describe("chat.json's quiz rows read through the page's quiz shapes", () => {
  type Q = { items: (Record<string, unknown> & { id: string; thread_id: string; reasoning_only: boolean; state: string })[]; answers: (Record<string, unknown> & { id: string; quiz_item_id: string })[]; grades: (Record<string, unknown> & { answer_id: string })[] };
  const quiz = (JSON.parse(readFileSync(new URL("../../fixtures/chat.json", import.meta.url), "utf8")) as { quiz: Q }).quiz;
  const pick = (row: Record<string, unknown>, cols: string) => Object.fromEntries(cols.split(",").map((c) => [c, row[c]]));
  const client = (thread: string): QuizClient => {
    const item = quiz.items.find((i) => i.thread_id === thread)!;
    const answer = quiz.answers.find((a) => a.quiz_item_id === item.id) ?? null;
    const grade = answer ? (quiz.grades.find((g) => g.answer_id === answer.id) ?? null) : null;
    return {
      selectAskedKeys: async () => ({ data: [], error: null }),
      selectDueViews: async () => ({ data: [], error: null }),
      selectQuizItemByThread: async () => ({ data: pick(item, QUIZ_ITEM_COLUMNS), error: null }),
      selectQuizAnswer: async () => ({ data: answer && pick(answer, QUIZ_ANSWER_COLUMNS), error: null }),
      selectQuizGrade: async () => ({ data: grade && pick(grade, QUIZ_GRADE_COLUMNS), error: null }),
    };
  };

  it("every item reads, in the state build derived for it", async () => {
    for (const i of quiz.items) expect((await readQuiz(client(i.thread_id), i.thread_id))?.state).toBe(i.state);
  });

  it("a graded reasoning-only day has no mechanism or direction; a full one has both, with their reasons", async () => {
    const ro = quiz.items.find((i) => i.reasoning_only && i.state === "graded")!;
    expect((await readQuiz(client(ro.thread_id), ro.thread_id))?.grade).toMatchObject({ mechanism: null, direction: null, mechanism_reason: null });
    const full = quiz.items.find((i) => !i.reasoning_only && i.state === "graded")!;
    const g = (await readQuiz(client(full.thread_id), full.thread_id))?.grade;
    expect(g?.mechanism).not.toBeNull();
    expect(g?.direction_reason).toEqual(expect.any(String));
  });
});
