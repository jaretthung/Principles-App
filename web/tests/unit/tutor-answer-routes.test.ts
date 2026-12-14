import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/auth", () => ({ requireReader: vi.fn(async () => ({ kind: "owner" })) }));
/** lessonKeepable as built, unless a test makes it throw something it doesn't expect. */
const keepable = vi.hoisted(() => ({ throws: null as unknown }));
vi.mock("@/lib/tutor/keepable", async (actual) => {
  const m = await actual<typeof import("@/lib/tutor/keepable")>();
  return {
    ...m,
    lessonKeepable: (lesson: string | null) => {
      if (keepable.throws !== null) throw keepable.throws;
      return m.lessonKeepable(lesson);
    },
  };
});
import { getBrief, listBriefs } from "@/lib/briefs";
import type { Brief } from "@/lib/types";
import { handleQuizAnswer, handleQuizGrade, type AnswerDeps, type AnswerRouteClient } from "@/lib/tutor/answer";
import { dayOut } from "@/lib/tutor/day-tools";
import { GRADE_DAY_REASONING_SYSTEM, GRADE_SYSTEM, GRADE_VIEW_SYSTEM, noStoredCause } from "@/lib/tutor/grade";
import { tutorModel } from "@/lib/tutor/model";
import { startFakeAnthropic } from "../e2e/mock-anthropic.mjs";

const KEY = "fake-key";
const SITE = "https://principles.example";
const NOW = Date.parse("2026-12-09T16:00:00Z");
const TS = "2026-12-09T16:00:00Z";

type Item = {
  id: string; thread_id: string; subject_kind: "day" | "view" | "event"; subject_key: string; subject_date: string;
  question: string; facts: Record<string, unknown> | null; reasoning_only: boolean; asked_at: string; skipped_at: string | null;
};
type Answer = { id: string; quiz_item_id: string; answer: string; confidence: number; answered_at: string };
type Grade = Record<string, unknown> & { id: string; answer_id: string };

/** Supabase as the answer and grade routes see it: the owner check, the 1700 functions and the quiz reads, in memory. */
class FakeAnswerDb implements AnswerRouteClient {
  access: string | null = "owner";
  threads = new Map<string, { id: string; title: string; created_at: string; archived_at: string | null }>();
  items: Item[] = [];
  answers: Answer[] = [];
  grades: Grade[] = [];
  calls: { fn: string; args: Record<string, unknown> }[] = [];
  /** chat_reserve's refusal, when set. */
  reserveRefusal: Record<string, unknown> | null = null;
  /** Runs as chat_reserve is called, before it answers: another request's work landing in between. */
  onReserve: (() => void) | null = null;
  /** quiz_grade's reply, when set, instead of storing. */
  gradeReply: Record<string, unknown> | null = null;
  auth = { getUser: async () => ({ data: { user: { id: "e225e3c0-9b82-5143-8069-a09342260d47" } }, error: null }) };

  fns = () => this.calls.map((c) => c.fn);
  arg = (fn: string) => this.calls.find((c) => c.fn === fn)?.args;

  async rpc(fn: string, args: Record<string, unknown> = {}) {
    this.calls.push({ fn, args });
    const ok = (data: unknown) => ({ data, error: null });
    switch (fn) {
      case "my_access":
        return ok(this.access);
      case "chat_limits":
        return ok({ ok: true, model: "claude-sonnet-5-5", call_max_usd: 0.5, day_usd: 2, month_usd: 20, max_rounds: 6, max_tokens: 8000, max_input_tokens: 150000, quiz_busy_seconds: 90 });
      case "chat_reserve":
        this.onReserve?.();
        return ok(this.reserveRefusal ?? { ok: true, reservation: randomUUID(), remaining_day_usd: 1, remaining_month_usd: 10 });
      case "chat_settle":
        return ok({ ok: true, kind: args.p_opened ? "settled" : "released", over_estimate: false });
      case "quiz_answer": {
        const item = this.items.find((i) => i.id === args.p_item);
        if (!item) return ok({ ok: false, reason: "unknown_item" });
        if (item.skipped_at) return ok({ ok: false, reason: "skipped" });
        if (this.answers.some((a) => a.quiz_item_id === item.id)) return ok({ ok: false, reason: "already_answered" });
        const a = { id: randomUUID(), quiz_item_id: item.id, answer: String(args.p_answer), confidence: Number(args.p_confidence), answered_at: TS };
        this.answers.push(a);
        return ok({ ok: true, answer: a.id, answered_at: TS });
      }
      case "quiz_grade": {
        if (this.gradeReply) return ok(this.gradeReply);
        const a = this.answers.find((x) => x.id === args.p_answer);
        if (!a) return ok({ ok: false, reason: "no_answer" });
        if (this.grades.some((g) => g.answer_id === a.id)) return ok({ ok: false, reason: "already_graded" });
        const reasons = args.p_reasons as Record<string, string | null>;
        if (Object.keys(reasons).sort().join() !== "alternative,calibration,direction,evidence,mechanism") return ok({ ok: false, reason: "bad_args" });
        const item = this.items.find((i) => i.id === a.quiz_item_id)!;
        const none = args.p_mechanism === null && args.p_direction === null;
        if (item.reasoning_only !== none) return ok({ ok: false, reason: "grade_shape" });
        const id = randomUUID();
        this.grades.push({
          id, answer_id: a.id, mechanism: args.p_mechanism, direction: args.p_direction, evidence: args.p_evidence, alternative: args.p_alternative,
          calibration: args.p_calibration, mechanism_reason: reasons.mechanism, direction_reason: reasons.direction, evidence_reason: reasons.evidence,
          alternative_reason: reasons.alternative, calibration_reason: reasons.calibration, lesson: args.p_lesson, lesson_keepable: args.p_lesson_keepable,
          model: args.p_model, graded_at: TS,
        });
        return ok({ ok: true, grade: id, graded_at: TS, keepable: args.p_lesson_keepable, lesson_dropped: false, reasons_dropped: [] });
      }
      default:
        return { data: null, error: { code: "PGRST202" } };
    }
  }
  async selectQuizItemByThread(thread: string) {
    return { data: this.items.find((i) => i.thread_id === thread) ?? null, error: null };
  }
  async selectQuizAnswer(item: string) {
    return { data: this.answers.find((a) => a.quiz_item_id === item) ?? null, error: null };
  }
  async selectQuizGrade(answer: string) {
    return { data: this.grades.find((g) => g.answer_id === answer) ?? null, error: null };
  }
  async selectThread(id: string) {
    return { data: this.threads.get(id) ?? null, error: null };
  }
  async selectMessages() {
    return { data: [], error: null };
  }
  async selectAskedKeys() {
    return { data: [], error: null };
  }
  async selectDueViews() {
    return { data: [], error: null };
  }
  async insertThread() {
    return { data: null, error: { code: "42501" } };
  }
  async selectThreads() {
    return { data: [], error: null };
  }

  /** A thread holding one quiz item, as quiz_ask leaves it. */
  ask(over: Partial<Item> = {}): Item {
    const thread = randomUUID();
    this.threads.set(thread, { id: thread, title: "Quiz", created_at: TS, archived_at: null });
    const item: Item = {
      id: randomUUID(), thread_id: thread, subject_kind: "day", subject_key: "", subject_date: "", question: "What moved, and why?",
      facts: {}, reasoning_only: false, asked_at: TS, skipped_at: null, ...over,
    };
    this.items.push(item);
    return item;
  }
}

let fake: Awaited<ReturnType<typeof startFakeAnthropic>>;
const briefs = new Map<string, Brief>();
/** A day whose record holds a cause the grade can use, and one whose record holds none. */
let causeDay: string;
let noCauseDay: string;

beforeAll(async () => {
  fake = await startFakeAnthropic(0, KEY);
  for (const d of await listBriefs()) briefs.set(d.date, (await getBrief(d.date))!);
  const shown = [...briefs.values()].filter((b) => dayOut(b).written === "shown");
  causeDay = shown.find((b) => !noStoredCause(dayOut(b)))!.date;
  noCauseDay = shown.find((b) => noStoredCause(dayOut(b)))!.date;
});
afterAll(async () => {
  await fake.close();
});
afterEach(() => {
  fake.reset();
  keepable.throws = null;
});

function setup(over: Partial<AnswerDeps> = {}) {
  const db = new FakeAnswerDb();
  const logs: string[] = [];
  const reads: string[] = [];
  const env = { SITE_URL: SITE, ANTHROPIC_API_KEY: KEY, TUTOR_FAKE_URL: fake.url, VERCEL_ENV: "production" };
  const deps: AnswerDeps = {
    env,
    fixtures: false,
    supabase: async () => db,
    model: () => tutorModel(env),
    brief: async (date) => {
      reads.push(date);
      return structuredClone(briefs.get(date) ?? null);
    },
    now: () => NOW,
    log: (e) => logs.push(e),
    ...over,
  };
  return { db, deps, logs, reads };
}

const post = (path: string, body: unknown) =>
  new Request(`${SITE}${path}`, { method: "POST", headers: { "content-type": "application/json", origin: SITE }, body: JSON.stringify(body) });
const answerReq = (thread: string, answer = "Yields rose after the hot CPI print, so stocks fell.", confidence = 60) =>
  post("/tutor/api/quiz/answer", { thread, answer, confidence });
const gradeReq = (thread: string) => post("/tutor/api/quiz/grade", { thread });
const body = async (r: Response) => (await r.json()) as Record<string, unknown>;
const messageCalls = () => fake.requests.filter((r) => r.path === "/v1/messages");
const countCalls = () => fake.requests.filter((r) => r.path === "/v1/messages/count_tokens");

describe("POST /tutor/api/quiz/answer", () => {
  it("stores the answer, makes one grade request of the item's shape, settles it and stores all five marks", async () => {
    const s = setup();
    const item = s.db.ask({ subject_key: causeDay, subject_date: causeDay });
    const r = await handleQuizAnswer(answerReq(item.thread_id), s.deps);
    expect(r.status).toBe(200);
    expect(await body(r)).toEqual({ ok: true, graded: true });
    expect(s.db.fns()).toEqual(["my_access", "chat_limits", "quiz_answer", "chat_reserve", "chat_settle", "quiz_grade"]);
    expect(s.db.arg("quiz_answer")).toEqual({ p_item: item.id, p_answer: "Yields rose after the hot CPI print, so stocks fell.", p_confidence: 60 });
    const reserve = s.db.arg("chat_reserve")!;
    expect(reserve).toMatchObject({ p_thread: item.thread_id, p_purpose: "grade", p_item: item.id });
    expect(s.db.arg("chat_settle")).toMatchObject({ p_opened: true, p_round: 1, p_model: "claude-sonnet-5-5" });

    expect(countCalls()).toHaveLength(1);
    expect(messageCalls()).toHaveLength(1);
    const sent = messageCalls()[0]!.body;
    expect(sent.system).toBe(GRADE_SYSTEM);
    expect(sent.tools).toBeUndefined();
    expect(sent.max_tokens).toBe(8000);
    expect(sent.thinking).toEqual({ type: "adaptive" });
    expect(sent.output_config.effort).toBe("medium");
    expect(sent.output_config.format.type).toBe("json_schema");
    expect(Object.keys(sent.output_config.format.schema.properties).sort()).toEqual(["alternative", "calibration", "direction", "evidence", "lesson", "mechanism"]);
    expect(sent.messages).toHaveLength(1);
    expect(sent.messages[0].content).toContain("<app_record>");
    expect(sent.messages[0].content).toContain('"confidence":60');
    // The count was of the same request.
    expect(countCalls()[0]!.body.output_config).toEqual(sent.output_config);

    expect(s.db.grades).toHaveLength(1);
    const g = s.db.grades[0]!;
    expect(g).toMatchObject({ mechanism: 2, direction: 2, evidence: 1, alternative: 0, calibration: 1, lesson_keepable: true, model: "claude-sonnet-5-5" });
    expect(typeof g.mechanism_reason).toBe("string");
  });

  it("a reasoning-only day asks for three marks and stores mechanism and direction as null", async () => {
    const s = setup();
    const item = s.db.ask({ subject_key: noCauseDay, subject_date: noCauseDay, reasoning_only: true });
    const r = await handleQuizAnswer(answerReq(item.thread_id), s.deps);
    expect(await body(r)).toEqual({ ok: true, graded: true });
    const sent = messageCalls()[0]!.body;
    expect(sent.system).toBe(GRADE_DAY_REASONING_SYSTEM);
    expect(Object.keys(sent.output_config.format.schema.properties).sort()).toEqual(["alternative", "calibration", "evidence", "lesson"]);
    expect(s.db.arg("quiz_grade")).toMatchObject({ p_mechanism: null, p_direction: null, p_evidence: 1, p_alternative: 0, p_calibration: 1 });
    expect(s.db.arg("quiz_grade")!.p_reasons).toMatchObject({ mechanism: null, direction: null });
  });

  it("a reasoning-only day stays reasoning-only, whatever its record holds now", async () => {
    const s = setup();
    const item = s.db.ask({ subject_key: causeDay, subject_date: causeDay, reasoning_only: true });
    await handleQuizAnswer(answerReq(item.thread_id), s.deps);
    expect(messageCalls()[0]!.body.system).toBe(GRADE_DAY_REASONING_SYSTEM);
    expect(s.db.grades[0]).toMatchObject({ mechanism: null, direction: null });
  });

  it("a view is graded on the facts stored when it was asked, never a read of the memory (it may be retired since)", async () => {
    const s = setup();
    const memory = randomUUID();
    const facts = { memory, text: "gold rises when real yields fall", change_my_mind: "real yields rise and gold holds", check_by: "2026-12-01", saved: "2026-11-01" };
    const item = s.db.ask({ subject_kind: "view", subject_key: `${memory}@2026-12-09`, subject_date: "2026-12-09", facts, reasoning_only: true });
    const r = await handleQuizAnswer(answerReq(item.thread_id, "It held: gold rose as real yields fell.", 70), s.deps);
    expect(await body(r)).toEqual({ ok: true, graded: true });
    expect(s.reads).toEqual([]);
    const sent = messageCalls()[0]!.body;
    expect(sent.system).toBe(GRADE_VIEW_SYSTEM);
    expect(sent.messages[0].content).toContain("<saved_view>");
    expect(sent.messages[0].content).toContain("gold rises when real yields fall");
    expect(sent.messages[0].content).not.toContain(memory);
    expect(s.db.grades[0]).toMatchObject({ mechanism: null, direction: null });
  });

  it("a view whose stored facts aren't a view's is record_changed, with nothing stored and nothing asked (it can never be graded)", async () => {
    const s = setup();
    const item = s.db.ask({ subject_kind: "view", subject_key: "x", subject_date: "2026-12-09", facts: { text: 1 }, reasoning_only: true });
    const r = await handleQuizAnswer(answerReq(item.thread_id), s.deps);
    expect([r.status, await r.json()]).toEqual([409, { ok: false, reason: "record_changed" }]);
    expect(s.db.fns()).not.toContain("quiz_answer");
    expect(s.db.fns()).not.toContain("chat_reserve");
    expect(fake.requests).toHaveLength(0);
  });

  it("refuses record_changed, storing nothing and asking nothing, when a full-grade day lost its cause or has no brief", async () => {
    for (const brief of [async () => structuredClone(briefs.get(noCauseDay)!), async () => null]) {
      const s = setup({ brief });
      const item = s.db.ask({ subject_key: causeDay, subject_date: causeDay });
      const r = await handleQuizAnswer(answerReq(item.thread_id), s.deps);
      expect(r.status).toBe(409);
      expect(await body(r)).toEqual({ ok: false, reason: "record_changed" });
      expect(s.db.fns()).toEqual(["my_access", "chat_limits"]);
      expect(s.db.answers).toHaveLength(0);
      expect(fake.requests).toHaveLength(0);
    }
    // A reasoning-only day needs only its brief.
    const s = setup({ brief: async () => null });
    const item = s.db.ask({ subject_key: noCauseDay, subject_date: noCauseDay, reasoning_only: true });
    expect(await body(await handleQuizAnswer(answerReq(item.thread_id), s.deps))).toEqual({ ok: false, reason: "record_changed" });
  });

  it("only an open quiz in an unarchived thread of the owner's takes an answer", async () => {
    const s = setup();
    expect((await handleQuizAnswer(answerReq(randomUUID()), s.deps)).status).toBe(404);

    const archived = s.db.ask({ subject_key: causeDay, subject_date: causeDay });
    s.db.threads.get(archived.thread_id)!.archived_at = TS;
    const ra = await handleQuizAnswer(answerReq(archived.thread_id), s.deps);
    expect([ra.status, (await body(ra)).reason]).toEqual([409, "archived"]);

    const skipped = s.db.ask({ subject_key: causeDay, subject_date: causeDay, skipped_at: TS });
    expect((await body(await handleQuizAnswer(answerReq(skipped.thread_id), s.deps))).reason).toBe("skipped");

    const answered = s.db.ask({ subject_key: causeDay, subject_date: causeDay });
    s.db.answers.push({ id: randomUUID(), quiz_item_id: answered.id, answer: "x", confidence: 1, answered_at: TS });
    expect((await body(await handleQuizAnswer(answerReq(answered.thread_id), s.deps))).reason).toBe("already_answered");

    expect(s.db.fns().filter((f) => f === "quiz_answer")).toEqual([]);
    expect(fake.requests).toHaveLength(0);
  });

  it("checks the body and the owner before reading anything", async () => {
    const s = setup();
    const item = s.db.ask({ subject_key: causeDay, subject_date: causeDay });
    const bad = [
      { thread: item.thread_id, answer: "x", confidence: 101 },
      { thread: item.thread_id, answer: "x", confidence: 50.5 },
      { thread: item.thread_id, answer: "x" },
      { thread: "nope", answer: "x", confidence: 50 },
      { thread: item.thread_id, answer: "x", confidence: 50, extra: 1 },
    ];
    for (const b of bad) expect((await handleQuizAnswer(post("/tutor/api/quiz/answer", b), s.deps)).status).toBe(400);
    for (const a of ["   ", "x".repeat(4001)]) {
      const r = await handleQuizAnswer(answerReq(item.thread_id, a), s.deps);
      expect([r.status, (await body(r)).reason]).toEqual([400, "bad_answer"]);
    }
    // 4,000 characters of three bytes each are within the cap.
    expect((await handleQuizAnswer(answerReq(item.thread_id, "€".repeat(4000)), s.deps)).status).toBe(200);

    const t = setup();
    t.db.access = "reader";
    const other = t.db.ask({ subject_key: causeDay, subject_date: causeDay });
    expect((await handleQuizAnswer(answerReq(other.thread_id), t.deps)).status).toBe(403);
    expect(t.db.fns()).toEqual(["my_access"]);
  });

  it("is off (503) with no key, before any quiz read", async () => {
    const s = setup({ env: { SITE_URL: SITE, VERCEL_ENV: "production" } });
    const item = s.db.ask({ subject_key: causeDay, subject_date: causeDay });
    const r = await handleQuizAnswer(answerReq(item.thread_id), s.deps);
    expect([r.status, (await body(r)).reason]).toEqual([503, "off"]);
    expect(s.db.answers).toHaveLength(0);
  });

  it("a request too large for the ceilings stores nothing and reserves nothing", async () => {
    const s = setup();
    const item = s.db.ask({ subject_key: causeDay, subject_date: causeDay });
    const r = await handleQuizAnswer(answerReq(item.thread_id, "Because yields rose. [[fake:tokens=150001]]"), s.deps);
    expect([r.status, (await body(r)).reason]).toEqual([409, "conversation_full"]);
    const big = await handleQuizAnswer(answerReq(item.thread_id, "Because yields rose. [[fake:tokens=170000]]"), s.deps);
    expect(big.status).toBe(409);
    expect(s.db.fns()).not.toContain("quiz_answer");
    expect(s.db.fns()).not.toContain("chat_reserve");
    expect(messageCalls()).toHaveLength(0);
  });

  it("a reserve refused at a cap keeps the answer and says when it resets; an unknown refusal is can't-grade", async () => {
    const s = setup();
    s.db.reserveRefusal = { ok: false, reason: "day_cap", resets_at: "2026-12-10T05:00:00Z" };
    const item = s.db.ask({ subject_key: causeDay, subject_date: causeDay });
    const r = await handleQuizAnswer(answerReq(item.thread_id), s.deps);
    expect(r.status).toBe(200);
    expect(await body(r)).toEqual({ ok: true, graded: false, reason: "day_cap", resets_at: "2026-12-10T05:00:00Z" });
    expect(s.db.answers).toHaveLength(1);
    expect(messageCalls()).toHaveLength(0);

    const t = setup();
    t.db.reserveRefusal = { ok: false, reason: "not_gradable" };
    const other = t.db.ask({ subject_key: causeDay, subject_date: causeDay });
    expect(await body(await handleQuizAnswer(answerReq(other.thread_id), t.deps))).toEqual({ ok: true, graded: false, reason: "cant_grade" });
    expect(t.logs).toContain("reserve_refused:not_gradable");
    expect(messageCalls()).toHaveLength(0);
  });

  it("the database's own per-request ceiling (chat_reserve over_call_max) keeps the answer, makes no request and says it's too long", async () => {
    const s = setup();
    s.db.reserveRefusal = { ok: false, reason: "over_call_max" };
    const item = s.db.ask({ subject_key: causeDay, subject_date: causeDay });
    const r = await handleQuizAnswer(answerReq(item.thread_id), s.deps);
    expect(r.status).toBe(200);
    expect(await body(r)).toEqual({ ok: true, graded: false, reason: "over_call_max" });
    expect(s.db.answers).toHaveLength(1);
    expect(s.db.fns()).not.toContain("quiz_grade");
    expect(messageCalls()).toHaveLength(0);
  });

  it("a reply that isn't a grade is settled and stores nothing; cut short is the same; a refusal is declined", async () => {
    for (const [marker, reason] of [["[[fake:bad_grade]]", "bad_grade"], ["[[fake:max_tokens]]", "bad_grade"], ["[[fake:stop=refusal]]", "declined"]] as const) {
      const s = setup();
      const item = s.db.ask({ subject_key: causeDay, subject_date: causeDay });
      const r = await handleQuizAnswer(answerReq(item.thread_id, `Yields rose. ${marker}`), s.deps);
      expect(await body(r)).toEqual({ ok: true, graded: false, reason });
      expect(s.db.arg("chat_settle")).toMatchObject({ p_opened: true });
      expect(s.db.fns()).not.toContain("quiz_grade");
      expect(s.db.answers).toHaveLength(1);
    }
  });

  it("follows the turn's money rules: 529 releases, 500 holds the estimate with no settle", async () => {
    const s = setup();
    const a = s.db.ask({ subject_key: causeDay, subject_date: causeDay });
    expect(await body(await handleQuizAnswer(answerReq(a.thread_id, "x [[fake:529]]"), s.deps))).toEqual({ ok: true, graded: false, reason: "unavailable" });
    expect(s.db.arg("chat_settle")).toMatchObject({ p_opened: false, p_cost_usd: 0 });

    const t = setup();
    const b = t.db.ask({ subject_key: causeDay, subject_date: causeDay });
    const held = await body(await handleQuizAnswer(answerReq(b.thread_id, "x [[fake:500]]"), t.deps));
    expect(held).toMatchObject({ ok: true, graded: false, reason: "failed" });
    expect(held.held_usd).toBeGreaterThan(0);
    expect(held.held_usd).toBeLessThanOrEqual(0.5);
    expect(t.db.fns()).not.toContain("chat_settle");
  });

  it("a refused key: on the count (a wrong key) it is 503 key_refused before anything is stored or reserved; on the stream it releases and says key_refused", async () => {
    const wrongEnv = { SITE_URL: SITE, ANTHROPIC_API_KEY: "sk-ant-wrong-key-for-tests", TUTOR_FAKE_URL: fake.url, VERCEL_ENV: "production" };
    const s = setup({ model: () => tutorModel(wrongEnv) });
    const a = s.db.ask({ subject_key: causeDay, subject_date: causeDay });
    const r = await handleQuizAnswer(answerReq(a.thread_id), s.deps);
    expect([r.status, (await body(r)).reason]).toEqual([503, "key_refused"]);
    expect(s.db.answers).toHaveLength(0);
    expect(s.db.fns()).not.toContain("chat_reserve");
    expect(messageCalls()).toHaveLength(0);
    expect(s.logs).toEqual(expect.arrayContaining(["count_failed", "api_status:401", "model_refused:401"]));
    expect(s.logs.join(" ")).not.toContain("sk-ant");

    for (const status of [401, 403]) {
      fake.reset();
      const t = setup();
      const b = t.db.ask({ subject_key: causeDay, subject_date: causeDay });
      expect([status, await body(await handleQuizAnswer(answerReq(b.thread_id, `x [[fake:status=${status}]]`), t.deps))])
        .toEqual([status, { ok: true, graded: false, reason: "key_refused" }]);
      expect([status, t.db.arg("chat_settle")]).toMatchObject([status, { p_opened: false, p_cost_usd: 0 }]);
      expect([status, t.logs]).toEqual([status, expect.arrayContaining([`api_status:${status}`, `model_refused:${status}`])]);
    }
  });

  it("works out keepable from the lesson: one with a figure is stored as not keepable", async () => {
    const s = setup();
    const item = s.db.ask({ subject_key: causeDay, subject_date: causeDay });
    await handleQuizAnswer(answerReq(item.thread_id, "Yields rose. [[fake:lesson_figure]]"), s.deps);
    expect(s.db.arg("quiz_grade")).toMatchObject({ p_lesson_keepable: false });
    expect(s.db.grades[0]).toMatchObject({ lesson_keepable: false });
  });

  it("a keepable check that throws after the paid reply still stores the grade, as not keepable, logged once by class", async () => {
    for (const [thrown, cls] of [[new RangeError("x"), "RangeError"], ["x", "string"]] as const) {
      keepable.throws = thrown;
      const s = setup();
      const item = s.db.ask({ subject_key: causeDay, subject_date: causeDay });
      const r = await handleQuizAnswer(answerReq(item.thread_id), s.deps);
      expect(await body(r)).toEqual({ ok: true, graded: true });
      expect(s.db.fns()).toEqual(["my_access", "chat_limits", "quiz_answer", "chat_reserve", "chat_settle", "quiz_grade"]);
      expect(s.db.arg("chat_settle")).toMatchObject({ p_opened: true });
      expect(s.db.arg("quiz_grade")).toMatchObject({ p_lesson_keepable: false });
      expect(s.db.grades[0]).toMatchObject({ lesson_keepable: false, mechanism: 2 });
      expect(s.logs).toEqual([`keepable_failed:${cls}`]);
    }
  });

  it("quiz_grade's already_graded is a success: the stored grade is the one shown", async () => {
    const s = setup();
    s.db.gradeReply = { ok: false, reason: "already_graded" };
    const item = s.db.ask({ subject_key: causeDay, subject_date: causeDay });
    expect(await body(await handleQuizAnswer(answerReq(item.thread_id), s.deps))).toEqual({ ok: true, graded: true });
  });

  it("quiz_grade's other refusals are can't-grade, logged by code", async () => {
    const s = setup();
    s.db.gradeReply = { ok: false, reason: "grade_shape" };
    const item = s.db.ask({ subject_key: causeDay, subject_date: causeDay });
    expect(await body(await handleQuizAnswer(answerReq(item.thread_id), s.deps))).toEqual({ ok: true, graded: false, reason: "cant_grade" });
    expect(s.logs).toContain("grade_refused:grade_shape");
  });
});

describe("POST /tutor/api/quiz/grade", () => {
  const answered = (s: ReturnType<typeof setup>, over: Partial<Item> = {}, text = "Yields rose after the hot CPI print.") => {
    const item = s.db.ask({ subject_key: causeDay, subject_date: causeDay, ...over });
    s.db.answers.push({ id: randomUUID(), quiz_item_id: item.id, answer: text, confidence: 40, answered_at: TS });
    return item;
  };

  it("grades the stored answer, with no quiz_answer", async () => {
    const s = setup();
    const item = answered(s);
    const r = await handleQuizGrade(gradeReq(item.thread_id), s.deps);
    expect(await body(r)).toEqual({ ok: true, graded: true });
    expect(s.db.fns()).toEqual(["my_access", "chat_limits", "chat_reserve", "chat_settle", "quiz_grade"]);
    expect(messageCalls()[0]!.body.messages[0].content).toContain('{"answer":"Yields rose after the hot CPI print.","confidence":40}');
    expect(s.db.arg("quiz_grade")).toMatchObject({ p_answer: s.db.answers[0]!.id });
  });

  it("a reserve refused because another request's grade was stored meanwhile is a success; with no grade there, can't-grade", async () => {
    const s = setup();
    const item = answered(s);
    const answer = s.db.answers[0]!.id;
    s.db.onReserve = () => {
      // The other request's grade, stored between this request's read and its reserve; chat_reserve then refuses.
      s.db.grades.push({
        id: randomUUID(), answer_id: answer, mechanism: 1, direction: 1, evidence: 1, alternative: 1, calibration: 1,
        mechanism_reason: null, direction_reason: null, evidence_reason: null, alternative_reason: null, calibration_reason: null,
        lesson: null, lesson_keepable: false, model: "claude-sonnet-5-5", graded_at: TS,
      });
      s.db.reserveRefusal = { ok: false, reason: "not_gradable" };
    };
    expect(await body(await handleQuizGrade(gradeReq(item.thread_id), s.deps))).toEqual({ ok: true, graded: true });
    expect(s.logs).toEqual(["reserve_refused:already_graded"]);
    expect(s.db.fns()).not.toContain("quiz_grade");
    expect(messageCalls()).toHaveLength(0);

    const t = setup();
    const other = answered(t);
    t.db.reserveRefusal = { ok: false, reason: "not_gradable" };
    expect(await body(await handleQuizGrade(gradeReq(other.thread_id), t.deps))).toEqual({ ok: true, graded: false, reason: "cant_grade" });
    expect(t.logs).toEqual(["reserve_refused:not_gradable"]);
  });

  it("a reserve refused as not gradable, and the read again fails: can't-grade, both logged", async () => {
    const s = setup();
    const item = answered(s);
    s.db.onReserve = () => {
      s.db.reserveRefusal = { ok: false, reason: "not_gradable" };
      s.db.selectQuizGrade = async () => ({ data: null, error: { code: "57014" } }) as never;
    };
    expect(await body(await handleQuizGrade(gradeReq(item.thread_id), s.deps))).toEqual({ ok: true, graded: false, reason: "cant_grade" });
    expect(s.logs).toEqual(["reread_failed", "reserve_refused:not_gradable"]);
  });

  it("a refused key grades nothing: 503 key_refused on the count, with no reserve and no request", async () => {
    const wrongEnv = { SITE_URL: SITE, ANTHROPIC_API_KEY: "sk-ant-wrong-key-for-tests", TUTOR_FAKE_URL: fake.url, VERCEL_ENV: "production" };
    const s = setup({ model: () => tutorModel(wrongEnv) });
    const item = answered(s);
    const r = await handleQuizGrade(gradeReq(item.thread_id), s.deps);
    expect([r.status, (await body(r)).reason]).toEqual([503, "key_refused"]);
    expect(s.db.fns()).not.toContain("chat_reserve");
    expect(messageCalls()).toHaveLength(0);
    expect(s.logs).toEqual(expect.arrayContaining(["model_refused:401"]));
  });

  it("an open quiz has nothing to grade; a graded one is already done, with no request", async () => {
    const s = setup();
    const open = s.db.ask({ subject_key: causeDay, subject_date: causeDay });
    const r = await handleQuizGrade(gradeReq(open.thread_id), s.deps);
    expect([r.status, (await body(r)).reason]).toEqual([409, "not_answered"]);

    const item = answered(s);
    await handleQuizGrade(gradeReq(item.thread_id), s.deps);
    fake.reset();
    expect(await body(await handleQuizGrade(gradeReq(item.thread_id), s.deps))).toEqual({ ok: true, graded: true });
    expect(fake.requests).toHaveLength(0);
  });

  it("two grades of one answer sent together store one grade, and both say graded", async () => {
    const s = setup();
    const item = answered(s);
    const replies = await Promise.all([handleQuizGrade(gradeReq(item.thread_id), s.deps), handleQuizGrade(gradeReq(item.thread_id), s.deps)]);
    for (const r of replies) expect(await body(r)).toEqual({ ok: true, graded: true });
    expect(s.db.grades).toHaveLength(1);
    expect(s.db.fns().filter((f) => f === "quiz_grade")).toHaveLength(2);
    // Both reached the model (a second 'grade' reservation is not refused); quiz_grade kept one.
    expect(messageCalls()).toHaveLength(2);
  });

  it("refuses record_changed for a full-grade day whose record lost its cause since it was answered", async () => {
    const s = setup({ brief: async () => structuredClone(briefs.get(noCauseDay)!) });
    const item = answered(s);
    const r = await handleQuizGrade(gradeReq(item.thread_id), s.deps);
    expect([r.status, (await body(r)).reason]).toEqual([409, "record_changed"]);
    expect(fake.requests).toHaveLength(0);
  });
});
