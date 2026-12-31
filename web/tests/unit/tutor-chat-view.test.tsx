import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import {
  CHAT_WORDS,
  endLine,
  LineSplitter,
  NOTHING_STORED,
  readLine,
  refusalLine,
  shownMessages,
  shownTime,
  type StoredRow,
} from "@/lib/tutor/chat-view";
import { ARCHIVED_LINE } from "@/lib/tutor/handle-turn";
import { SPEND_WORDS } from "@/lib/tutor/spend";
import { NOT_SET_UP, readTutorView } from "@/lib/tutor/page-data";
import type { Brief } from "@/lib/types";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => {}, replace: () => {} }) }));
const { TutorChat } = await import("@/components/TutorChat");

const T = "11111111-1111-4111-8111-111111111111";
const row = (seq: number, role: StoredRow["role"], text: string | null): StoredRow => ({
  id: `00000000-0000-4000-8000-${String(seq).padStart(12, "0")}`,
  seq,
  role,
  text,
  created_at: `2026-12-09T15:0${seq % 10}:00Z`,
});

describe("stored rows become messages", () => {
  it("the owner's rows are You; each run of answer rows is one Tutor message; tool and context rows never show", () => {
    const rows = [
      row(1, "context", null),
      row(2, "user", "What moved on 2024-12-03?"),
      row(3, "assistant", "Let me read the day."),
      row(4, "tool", null),
      row(5, "assistant", "TLT fell."),
      row(6, "user", "Why?"),
      row(7, "assistant", null),
      row(8, "tool", null),
      row(9, "assistant", "The app has no stored cause."),
    ];
    const out = shownMessages([...rows].reverse());
    expect(out.map((m) => [m.who, m.text])).toEqual([
      ["you", "What moved on 2024-12-03?"],
      ["tutor", "Let me read the day.\n\nTLT fell."],
      ["you", "Why?"],
      ["tutor", "The app has no stored cause."],
    ]);
    expect(out[1]!.id).toBe(rows[2]!.id);
  });

  it("a turn with no text yet shows only the owner's words", () => {
    expect(shownMessages([row(1, "user", "Hi"), row(2, "assistant", "  ")]).map((m) => m.who)).toEqual(["you"]);
  });
});

describe("the turn stream", () => {
  it("reads the route's four line shapes and nothing else", () => {
    expect(readLine('{"type":"thread","thread":"t"}')).toEqual({ type: "thread", thread: "t" });
    expect(readLine('{"type":"text","text":"a"}')).toEqual({ type: "text", text: "a" });
    expect(readLine('{"type":"saved","memory":{"id":"m","kind":"view","text":"x","extra":1}}')).toEqual({
      type: "saved",
      memory: { id: "m", kind: "view", text: "x" },
    });
    expect(readLine('{"type":"end","end":{"kind":"failed","heldUsd":0.455}}')).toEqual({ type: "end", end: { kind: "failed", heldUsd: 0.455 } });
    for (const junk of ["", "not json", "[]", '{"type":"text","text":1}', '{"type":"saved","memory":{"id":"m"}}', '{"type":"other"}', '{"type":"end","end":{}}']) {
      expect(readLine(junk)).toBeNull();
    }
  });

  it("joins lines split across chunks, and keeps the unfinished one for the next", () => {
    const s = new LineSplitter();
    expect(s.push('{"type":"te')).toEqual([]);
    expect(s.push('xt","text":"a"}\n{"type":"text","text":"b"}\n{"ty')).toEqual(['{"type":"text","text":"a"}', '{"type":"text","text":"b"}']);
    expect(s.push('pe":"end","end":{"kind":"done"}}')).toEqual([]);
    expect(s.flush()).toEqual(['{"type":"end","end":{"kind":"done"}}']);
    expect(s.flush()).toEqual([]);
  });
});

describe("the words for each ending", () => {
  it("a normal end shows nothing; each other end has its line; spend words are the spend module's", () => {
    expect(endLine({ kind: "done" })).toBeNull();
    expect(endLine({ kind: "cut_short" })).toBe(SPEND_WORDS.cutShort);
    expect(endLine({ kind: "conversation_full" })).toBe(SPEND_WORDS.conversationFull);
    expect(endLine({ kind: "failed", heldUsd: 0.4512 })).toBe("That reply failed. Up to $0.46 is held against today's limit.");
    expect(endLine({ kind: "refused", reason: "day_cap" })).toBe(SPEND_WORDS.dayCap);
    expect(endLine({ kind: "refused", reason: "month_guard" })).toBe(SPEND_WORDS.monthCap);
    expect(endLine({ kind: "refused", reason: "quiz_open" })).toBe(SPEND_WORDS.quizOpen);
    // The database's own per-request ceiling reads as the route's own check does.
    expect(endLine({ kind: "refused", reason: "over_call_max" })).toBe(CHAT_WORDS.overCallMax);
    expect(endLine({ kind: "refused", reason: "over_call_max" })).toBe(endLine({ kind: "over_call_max" }));
    expect(endLine({ kind: "refused", reason: "something_new" })).toBe(CHAT_WORDS.refusedOther);
    expect(endLine({ kind: "stopped" })).toBe(CHAT_WORDS.stopped);
    expect(endLine({ kind: "tool_limit" })).toBe(endLine({ kind: "round_limit" }));
    expect(endLine({ kind: "a_kind_from_later" })).toBe(CHAT_WORDS.refusedOther);
    // A refused key (401 or 403): check the key, never "try again in a minute".
    expect(endLine({ kind: "key_refused" })).toBe("The tutor’s key was refused. Check the key in the deployment settings.");
    expect(CHAT_WORDS.keyRefused).not.toBe(CHAT_WORDS.unavailable);
    for (const kind of ["declined", "ended_early", "over_call_max", "unavailable", "out_of_time", "broken_history", "store_failed"]) {
      expect(endLine({ kind })).toMatch(/\.$/);
    }
  });

  it("a refused turn's line comes from its status and code; the archived line is the route's", () => {
    expect(CHAT_WORDS.archived).toBe(ARCHIVED_LINE);
    expect(refusalLine(409, "archived")).toBe(ARCHIVED_LINE);
    expect(refusalLine(409, "quiz_open")).toBe(SPEND_WORDS.quizOpen);
    expect(refusalLine(401, "signed_out")).toBe(CHAT_WORDS.signedOut);
    expect(refusalLine(503, "off")).toBe(CHAT_WORDS.off);
    expect(refusalLine(400, "bad_text")).toBe(CHAT_WORDS.badText);
    expect(refusalLine(403, "origin")).toBe(CHAT_WORDS.notTaken);
  });

  it("only the route's refusals sent before it writes anything give the words back; any other status is unsure (s1)", () => {
    expect([...NOTHING_STORED].sort((a, b) => a - b)).toEqual([400, 401, 403, 404, 409, 413, 503]);
    // A 502 can come after the owner's message was sent to the store; a 500 or a proxy's 504 says nothing either.
    for (const status of [500, 502, 504, 429, 200]) expect(refusalLine(status, "store_failed")).toBe(CHAT_WORDS.unsure);
    expect(CHAT_WORDS.stoppedMayFinish).toBe("Stopped. The tutor may still finish this answer; reload to see it.");
  });

  it("times print in New York: the time alone today, else with the date", () => {
    const now = new Date("2026-12-09T20:00:00Z");
    expect(shownTime("2026-12-09T15:04:00Z", now)).toBe("10:04 AM");
    expect(shownTime("2026-12-08T15:04:00Z", now)).toBe("Dec 8, 2026, 10:04 AM");
    expect(shownTime("nonsense", now)).toBe("");
  });
});

describe("the page's reads", () => {
  const thread = (id: string, archived = false) => ({ id, title: `t ${id.slice(0, 4)}`, created_at: "2026-12-09T15:00:00Z", archived_at: archived ? "2026-12-09T16:00:00Z" : null });
  const QI = "33333333-3333-4333-8333-333333333333";
  const QA = "44444444-4444-4444-8444-444444444444";
  const item = (over: Record<string, unknown> = {}) => ({
    id: QI, thread_id: T, subject_kind: "day", subject_key: "2024-12-03", subject_date: "2024-12-03",
    question: "Tuesday, December 3, 2024.\nWhat moved, and why?", facts: { date: "2024-12-03", glance: [] }, reasoning_only: false, asked_at: "2026-12-09T15:00:00Z", skipped_at: null, ...over,
  });
  type Fake = { quiz?: unknown; threads?: unknown; fail?: boolean; item?: unknown; answer?: unknown; grade?: unknown; memory?: unknown; memoryReads?: string[] };
  // Every read here is of a database that has the tables; not set up is tested in tutor-not-set-up.test.ts.
  const read = async (db: Parameters<typeof readTutorView>[0], ask: Parameters<typeof readTutorView>[1], brief: (d: string) => Promise<Brief | null> = async () => null) => {
    const v = await readTutorView(db, ask, { brief });
    if (v === NOT_SET_UP) throw new Error("read as not set up");
    return v;
  };
  const fake = (over: Fake = {}) => ({
    selectMemoryStatus: async (id: string) => {
      over.memoryReads?.push(id);
      return { data: over.memory ?? null, error: null };
    },
    selectAskedKeys: async () => ({ data: [], error: null }),
    selectDueViews: async () => ({ data: [], error: null }),
    selectQuizItemByThread: async (t: string) => ({ data: t === T ? (over.item ?? null) : null, error: null }),
    selectQuizAnswer: async () => ({ data: over.answer ?? null, error: null }),
    selectQuizGrade: async () => ({ data: over.grade ?? null, error: null }),
    rpc: async (fn: string) => (fn === "chat_open_quiz" ? { data: over.quiz ?? { ok: true, open: false }, error: null } : { data: null, error: { message: "x" } }),
    selectThreads: async () => (over.fail ? { data: null, error: { message: "down" } } : { data: over.threads ?? [thread(T)], error: null }),
    selectThread: async (id: string) => ({ data: id === T ? thread(T, true) : null, error: null }),
    selectMessages: async () => ({ data: [{ ...row(1, "context", null), thread_id: T, content: {} }, { ...row(2, "user", "Hi"), thread_id: T, content: null }], error: null }),
    insertThread: async () => ({ data: null, error: null }),
  });

  it("the list, the conversation asked for (archived shows as such), and no context row", async () => {
    const v = await read(fake(), { thread: T });
    expect(v?.threads).toEqual([{ id: T, title: "t 1111", created_at: "2026-12-09T15:00:00Z", archived: false }]);
    expect(v?.current).toMatchObject({ id: T, archived: true, messages: [{ who: "you", text: "Hi" }] });
    expect(JSON.stringify(v)).not.toContain('"context"');
  });

  it("a thread that isn't the owner's, or isn't an id, says so; a day only for a new conversation, and only a real one", async () => {
    expect(await read(fake(), { thread: "22222222-2222-4222-8222-222222222222" })).toMatchObject({ current: null, missing: true });
    expect(await read(fake(), { thread: "../x" })).toMatchObject({ current: null, missing: true });
    expect((await read(fake(), { day: "2024-12-03" }))?.day).toBe("2024-12-03");
    expect((await read(fake(), { day: "2026-13-45" }))?.day).toBeNull();
    expect((await read(fake(), { thread: T, day: "2024-12-03" }))?.day).toBeNull();
  });

  it("a conversation holding a quiz gives its question and derived state, never its stored facts", async () => {
    const open = await read(fake({ item: item() }), { thread: T });
    expect(open?.quiz).toEqual({ item: QI, thread: T, kind: "day", date: "2024-12-03", question: "Tuesday, December 3, 2024.\nWhat moved, and why?", state: "open", answer: null, grade: null, memory: null, memoryStatus: null, gradable: true });
    expect(JSON.stringify(open)).not.toContain("glance");
    const answer = { id: QA, quiz_item_id: QI, answer: "Rates.", confidence: 60, answered_at: "2026-12-09T15:02:00Z" };
    expect((await read(fake({ item: item(), answer }), { thread: T }))?.quiz).toMatchObject({ state: "answered", answer: { text: "Rates.", confidence: 60 } });
    const grade = { id: T, answer_id: QA, mechanism: 2, direction: 2, evidence: 1, alternative: 0, calibration: 1, mechanism_reason: null, direction_reason: null, evidence_reason: null, alternative_reason: null, calibration_reason: null, lesson: "x", lesson_keepable: false, model: "m", graded_at: "2026-12-09T15:03:00Z" };
    expect((await read(fake({ item: item(), answer, grade }), { thread: T }))?.quiz?.state).toBe("graded");
    // The grade as the page shows it: each mark with its reason, the lesson, and keepable only with a lesson.
    const reasons = { mechanism_reason: "m", direction_reason: null, evidence_reason: "e", alternative_reason: null, calibration_reason: "c" };
    const kept = { ...grade, ...reasons, lesson_keepable: true };
    expect((await read(fake({ item: item(), answer, grade: kept }), { thread: T }))?.quiz?.grade).toEqual({
      id: T,
      marks: { mechanism: 2, direction: 2, evidence: 1, alternative: 0, calibration: 1 },
      reasons: { mechanism: "m", direction: null, evidence: "e", alternative: null, calibration: "c" },
      lesson: "x",
      keepable: true,
    });
    expect((await read(fake({ item: item(), answer, grade: { ...kept, lesson: null } }), { thread: T }))?.quiz?.grade?.keepable).toBe(false);
    // A view quiz names its memory from the key, in either form; any other quiz names none.
    const M = "55555555-5555-4555-8555-555555555555";
    const view = (key: string) => item({ subject_kind: "view", subject_key: key, reasoning_only: true });
    expect((await read(fake({ item: view(`${M}@2026-12-09`) }), { thread: T }))?.quiz?.memory).toBe(M);
    expect((await read(fake({ item: view(M) }), { thread: T }))?.quiz?.memory).toBe(M);
    expect((await read(fake({ item: item() }), { thread: T }))?.quiz?.memory).toBeNull();
    expect((await read(fake({ item: item({ skipped_at: "2026-12-09T15:01:00Z" }) }), { thread: T }))?.quiz?.state).toBe("skipped");
    expect((await read(fake(), { thread: T }))?.quiz).toBeNull();
  });

  it("an answered quiz is gradable only while the grade has something to judge against, read as the routes read it", async () => {
    const answer = { id: QA, quiz_item_id: QI, answer: "Rates.", confidence: 60, answered_at: "2026-12-09T15:02:00Z" };
    const asked: string[] = [];
    const none = async (d: string) => (asked.push(d), null);
    // A day with no brief now: not gradable, from one read of that day's brief.
    expect((await read(fake({ item: item(), answer }), { thread: T }, none))?.quiz?.gradable).toBe(false);
    expect(asked).toEqual(["2024-12-03"]);
    // A failed read isn't proof: Grade it stays, and the route decides.
    expect((await read(fake({ item: item(), answer }), { thread: T }, async () => { throw new Error("down"); }))?.quiz?.gradable).toBe(true);
    // A view: its stored facts decide, with no brief read.
    const M = "55555555-5555-4555-8555-555555555555";
    const facts = { memory: M, text: "Gold rises.", change_my_mind: null, check_by: null, saved: "2026-11-01" };
    const view = (f: unknown) => item({ subject_kind: "view", subject_key: M, reasoning_only: true, facts: f });
    expect((await read(fake({ item: view(facts), answer }), { thread: T }, none))?.quiz?.gradable).toBe(true);
    expect((await read(fake({ item: view({ text: 1 }), answer }), { thread: T }, none))?.quiz?.gradable).toBe(false);
    // Open, graded and skipped quizzes read no brief.
    asked.length = 0;
    await read(fake({ item: item() }), { thread: T }, none);
    await read(fake({ item: item({ skipped_at: "2026-12-09T15:01:00Z" }) }), { thread: T }, none);
    expect(asked).toEqual([]);
  });

  it("a graded view reads its memory's status once; nothing else reads it", async () => {
    const M = "55555555-5555-4555-8555-555555555555";
    const answer = { id: QA, quiz_item_id: QI, answer: "Still holds.", confidence: 60, answered_at: "2026-12-09T15:02:00Z" };
    const grade = { id: T, answer_id: QA, mechanism: null, direction: null, evidence: 1, alternative: 0, calibration: 1, mechanism_reason: null, direction_reason: null, evidence_reason: null, alternative_reason: null, calibration_reason: null, lesson: null, lesson_keepable: false, model: "m", graded_at: "2026-12-09T15:03:00Z" };
    const view = item({ subject_kind: "view", subject_key: `${M}@2026-12-09`, reasoning_only: true });
    const reads: string[] = [];
    expect((await read(fake({ item: view, answer, grade, memory: { id: M, status: "retired" }, memoryReads: reads }), { thread: T }))?.quiz?.memoryStatus).toBe("retired");
    expect((await read(fake({ item: view, answer, grade, memory: { id: M, status: "active" }, memoryReads: reads }), { thread: T }))?.quiz?.memoryStatus).toBe("active");
    expect(reads).toEqual([M, M]);
    // Answered but not graded, or a day: no read.
    await read(fake({ item: view, answer, memoryReads: reads }), { thread: T });
    await read(fake({ item: item(), answer, grade, memoryReads: reads }), { thread: T });
    expect(reads).toEqual([M, M]);
    // Another memory's row is a shape failure: the page says it couldn't read, rather than show the wrong status.
    expect(await read(fake({ item: view, answer, grade, memory: { id: QI, status: "retired" } }), { thread: T })).toBeNull();
    // No row at all: the owner's select returns retired rows too, so none means deleted by hand, for good. The
    // conversation reads in full and the memory is "gone", never active with Retire (planner 20:38Z 12-09).
    const gone = await read(fake({ item: view, answer, grade, memory: null }), { thread: T });
    expect(gone?.quiz).toMatchObject({ state: "graded", memoryStatus: "gone", answer: { text: "Still holds." } });
    expect(gone?.quiz?.grade?.marks).toEqual({ mechanism: null, direction: null, evidence: 1, alternative: 0, calibration: 1 });
    expect(gone?.current?.messages.length).toBeGreaterThan(0);
  });

  it("an open quiz names its conversation; a failed read is null, never half a page", async () => {
    const q = await read(fake({ quiz: { ok: true, open: true, item: T, thread: T } }), {});
    expect(q?.quizThread).toBe(T);
    expect(await read(fake({ fail: true }), {})).toBeNull();
    expect(await read(fake({ threads: [{ id: "x" }] }), {})).toBeNull();
  });
});

describe("the conversation as first printed", () => {
  const html = (p: Partial<Parameters<typeof TutorChat>[0]> = {}) =>
    renderToStaticMarkup(<TutorChat threadId={null} messages={[]} archived={false} day={null} quizThread={null} {...p} />);

  it("a new conversation: the invitation, three starter questions as buttons, a labelled composer and Send", () => {
    const out = html();
    // Greyed in the server's page: before its code arrives a press on them would do nothing.
    expect(out.match(/class="tutor-starter" disabled=""/g)).toHaveLength(3);
    expect(out).toContain('<label for="tutor-text" class="tutor-composer__label">Ask about the markets or a day</label>');
    expect(out).toContain('<textarea id="tutor-text"');
    expect(out).toContain('maxLength="8000"');
    expect(out).toMatch(/<button type="submit"[^>]*disabled=""[^>]*>Send<\/button>/);
    expect(out).toContain('role="status" aria-live="polite"');
  });

  it("messages print as articles: the owner's words as text, the tutor's through the renderer", () => {
    const out = html({
      threadId: T,
      messages: [
        { id: "a", who: "you", text: "<b>bold?</b>", at: "2026-12-09T15:00:00Z" },
        { id: "b", who: "tutor", text: "See [[day:2024-12-03]].\n\nIn general: rates.", at: "2026-12-09T15:01:00Z" },
      ],
    });
    expect(out).toContain('<article class="tutor-msg tutor-msg--you" aria-label="You">');
    expect(out).toContain("&lt;b&gt;bold?&lt;/b&gt;");
    expect(out).toContain('<a href="/days/2024-12-03">Dec 3, 2024</a>');
    expect(out).toContain("General mechanism, not a finding about this day");
    expect(out).not.toContain("tutor-starter");
  });

  it("markup in the owner's words, the tutor's reply or a tool row never becomes an element (c2)", () => {
    const evil = "<img src=x onerror=alert(1)>";
    const rows = [
      { id: "u", seq: 2, role: "user", text: evil, content: null, created_at: "2026-12-09T15:00:00Z" },
      { id: "t", seq: 3, role: "tool", text: null, content: [{ type: "tool_result", content: evil }], created_at: "2026-12-09T15:00:01Z" },
      { id: "a", seq: 4, role: "assistant", text: `Here: ${evil}`, content: null, created_at: "2026-12-09T15:00:02Z" },
    ];
    const out = html({ threadId: T, messages: shownMessages(rows as Parameters<typeof shownMessages>[0]) });
    expect(out).not.toMatch(/<img/i);
    expect(out).not.toContain("onerror=alert(1)>");
    // The owner's words and the tutor's reply show as text; the tool row doesn't show at all.
    expect(out.match(/&lt;img src=x onerror=alert\(1\)&gt;/g)).toHaveLength(2);
  });

  it("an archived conversation is read-only: no composer, the archived line and a way to start a new one", () => {
    const out = html({ threadId: T, archived: true, messages: [{ id: "a", who: "you", text: "Hi", at: "2026-12-09T15:00:00Z" }] });
    expect(out).not.toContain("<textarea");
    expect(out).toContain(ARCHIVED_LINE);
    expect(out).toContain('<a href="/tutor">Start a new conversation</a>');
  });

  it("while a quiz is open, no composer anywhere: the line, and elsewhere a link to the quiz", () => {
    const Q = "33333333-3333-4333-8333-333333333333";
    const elsewhere = html({ quizThread: Q });
    expect(elsewhere).not.toContain("<textarea");
    expect(elsewhere).toContain(SPEND_WORDS.quizOpen);
    expect(elsewhere).toContain(`<a href="/tutor?thread=${Q}">Go to the quiz</a>`);
    expect(elsewhere).not.toContain("tutor-starter");
    const here = html({ threadId: Q, quizThread: Q });
    expect(here).not.toContain("<textarea");
    expect(here).not.toContain("Go to the quiz");
  });

  it("a new conversation about a day says so, with the day's link", () => {
    expect(html({ day: "2024-12-03" })).toContain('This conversation is about <a href="/days/2024-12-03">Dec 3, 2024</a>.');
    expect(html({ threadId: T, day: "2024-12-03" })).not.toContain("tutor-about");
  });
});
