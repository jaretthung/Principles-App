import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { contextContent } from "@/lib/tutor/context";
import type { AppendRole, Refusal, TutorDb, Usage } from "@/lib/tutor/db";
import Anthropic from "@anthropic-ai/sdk";
import { failureOutcome, RELEASE_STATUSES, tutorModel, type TutorModel } from "@/lib/tutor/model";
import { replay, type StoredMessage } from "@/lib/tutor/replay";
import { sendAndSettle } from "@/lib/tutor/request";
import { actualCostUsd, LIMITS, requestEstimateUsd } from "@/lib/tutor/spend";
import { capToolResults, runTurn, TOOL_RESULT_MAX_CHARS, TOOL_ROUND_MAX_CHARS, type TurnDeps } from "@/lib/tutor/turn";
import { startFakeAnthropic } from "../e2e/mock-anthropic.mjs";

const KEY = "fake-key";
const THREAD = "4b50032e-c823-53dd-87f1-318306341c90";

type Res = { estimate: number; state: "open" | "settled" | "released"; cost?: number; round?: number; usage?: Usage };

/** build's 1700 functions, in memory, holding the reservation ledger the tests read back. */
class FakeDb implements TutorDb {
  calls: string[] = [];
  ledger = new Map<string, Res>();
  appended: { role: AppendRole; text: string | null; content: unknown }[] = [];
  refuseReserve: Refusal | null = null;
  refuseSettle: Refusal | null = null;
  refuseRelease: Refusal | null = null;
  failRelease = false;
  failAppend = false;
  onReserve: () => void = () => {};
  constructor(private seq: number) {}

  async limits() {
    return { ok: true as const, model: "claude-sonnet-5-5", call_max_usd: 0.5, day_usd: 2, month_usd: 20, max_rounds: 6, max_tokens: 8000, max_input_tokens: 150000, quiz_busy_seconds: 90 };
  }
  async reserve(_thread: string, estimateUsd: number) {
    this.calls.push("reserve");
    if (this.refuseReserve) return this.refuseReserve;
    const id = randomUUID();
    this.ledger.set(id, { estimate: estimateUsd, state: "open" });
    this.onReserve();
    return { ok: true as const, reservation: id, remaining_day_usd: 1, remaining_month_usd: 10 };
  }
  async settle(id: string, s: { costUsd: number; model: string; usage: Usage; round: number }) {
    this.calls.push("settle");
    if (this.refuseSettle) return this.refuseSettle;
    const r = this.ledger.get(id)!;
    Object.assign(r, { state: "settled", cost: s.costUsd, round: s.round, usage: s.usage });
    return { ok: true as const, kind: "settled" as const, over_estimate: s.costUsd > r.estimate };
  }
  async release(id: string, s: { model: string; round: number }) {
    this.calls.push("release");
    if (this.failRelease) throw new Error("network");
    if (this.refuseRelease) return this.refuseRelease;
    Object.assign(this.ledger.get(id)!, { state: "released", cost: 0, round: s.round });
    return { ok: true as const, kind: "released" as const, over_estimate: false };
  }
  async append(_thread: string, role: AppendRole, text: string | null, content: unknown) {
    this.calls.push(`append:${role}`);
    if (this.failAppend) throw new Error("network");
    this.appended.push({ role, text, content });
    return { ok: true as const, message: randomUUID(), seq: ++this.seq };
  }
  get reservations() {
    return [...this.ledger.values()];
  }
}

const rowsFor = (text: string): StoredMessage[] => [
  { seq: 1, role: "context", text: null, content: { ...contextContent({ today: "2026-12-09" }) } },
  { seq: 2, role: "user", text, content: null },
];

describe("one owner turn, against the fake endpoint", () => {
  let fake: Awaited<ReturnType<typeof startFakeAnthropic>>;
  let m: TutorModel;
  beforeAll(async () => {
    fake = await startFakeAnthropic(0, KEY);
    const t = tutorModel({ ANTHROPIC_API_KEY: KEY, TUTOR_FAKE_URL: fake.url });
    if (t.off) throw new Error(t.reason);
    m = t;
  });
  afterAll(async () => {
    await fake.close();
  });
  afterEach(() => fake.reset());

  const messageRequests = () => fake.requests.filter((r) => r.path === "/v1/messages");
  const countRequests = () => fake.requests.filter((r) => r.path === "/v1/messages/count_tokens");

  function setup(text: string, over: Partial<TurnDeps> = {}) {
    const db = new FakeDb(2);
    const tools: string[] = [];
    const streamed: string[] = [];
    const logged: string[] = [];
    const rows = rowsFor(text);
    const deps: TurnDeps = {
      db,
      client: m.client,
      model: m.model,
      price: m.price,
      system: "You are the tutor.",
      tools: [{ name: "read_day", description: "Read a stored day.", input_schema: { type: "object", properties: { q: { type: "string" } } } }],
      runTool: async (c) => {
        tools.push(c.name);
        return { content: '{"date":"2024-12-04"}' };
      },
      callMaxUsd: 0.5,
      now: () => Date.now(),
      stopped: () => false,
      onText: (d) => streamed.push(d),
      log: (e) => logged.push(e),
      ...over,
    };
    const run = (startedAt = Date.now()) => runTurn(deps, { thread: THREAD, rows, startedAt });
    return { db, tools, streamed, logged, rows, deps, run };
  }

  it("a plain answer: count, reserve, one request, settle at the actual cost, keep the reply", async () => {
    const { db, streamed, run } = setup("What moved today?");
    const r = await run();
    expect(r.end).toEqual({ kind: "done" });
    expect(r.assistantMessages).toHaveLength(1);
    expect(db.calls).toEqual(["reserve", "settle", "append:assistant"]);
    expect(countRequests()).toHaveLength(1);
    expect(messageRequests()).toHaveLength(1);
    expect(fake.requests.map((q) => q.path)).toEqual(["/v1/messages/count_tokens", "/v1/messages"]);
    const [res] = db.reservations;
    expect(res!.state).toBe("settled");
    expect(res!.round).toBe(1);
    expect(res!.cost).toBe(actualCostUsd(res!.usage!, m.price));
    expect(streamed.join("")).toBe("Fake answer.");
    expect(db.appended[0]).toMatchObject({ role: "assistant", text: "Fake answer." });
  });

  it("reserves exactly the estimate for the counted tokens", async () => {
    const { db, run } = setup("How big a move? [[fake:tokens=120000]]");
    await run();
    expect(db.reservations[0]!.estimate).toBe(requestEstimateUsd(120_000, m.price));
  });

  it("sends the agreed request: the model, 8,000 max tokens, adaptive thinking, low effort, one cache breakpoint", async () => {
    const { run } = setup("What moved today?");
    await run();
    const body = messageRequests()[0]!.body;
    expect(body).toMatchObject({ model: "claude-sonnet-5-5", max_tokens: 8000, thinking: { type: "adaptive" }, output_config: { effort: "low" }, stream: true });
    expect(JSON.stringify(body.messages).match(/cache_control/g)).toHaveLength(1);
    expect(body.messages[0].content[0].text).toContain("<app_context>");
    expect(countRequests()[0]!.body.messages).toEqual(body.messages);
  });

  it("a tool round: the tool runs, its row is stored, and the next request carries the result", async () => {
    const { db, tools, run } = setup("Read the day. [[fake:tool=read_day]]");
    const r = await run();
    expect(r.end).toEqual({ kind: "done" });
    expect(tools).toEqual(["read_day"]);
    expect(db.calls).toEqual(["reserve", "settle", "append:assistant", "append:tool", "reserve", "settle", "append:assistant"]);
    expect(db.reservations.map((x) => [x.state, x.round])).toEqual([["settled", 1], ["settled", 2]]);
    const second = messageRequests()[1]!.body.messages;
    expect(second.at(-1).content[0]).toMatchObject({ type: "tool_result", content: '{"date":"2024-12-04"}' });
  });

  it("the stored rows replay after a tool round", async () => {
    const { db, rows, run } = setup("Read the day. [[fake:tool=read_day]]");
    await run();
    const stored: StoredMessage[] = [...rows, ...db.appended.map((a, i) => ({ seq: 3 + i, role: a.role, text: a.text, content: a.content as unknown[] }))];
    expect(replay(stored).ok).toBe(true);
  });

  it("over 150,000 tokens: 'conversation full', before any reservation or request", async () => {
    const { db, run } = setup("Long. [[fake:tokens=150001]]");
    expect((await run()).end).toEqual({ kind: "conversation_full" });
    expect(db.calls).toEqual([]);
    expect(messageRequests()).toHaveLength(0);
  });

  it("an estimate over call_max is refused, never clamped, before any reservation", async () => {
    const { db, run } = setup("Hi.", { callMaxUsd: 0.01 });
    const r = await run();
    expect(r.end.kind).toBe("over_call_max");
    expect(db.calls).toEqual([]);
    expect(messageRequests()).toHaveLength(0);
  });

  it("a refused reservation makes no request: an open quiz, or the day cap with when it resets", async () => {
    for (const refusal of [
      { ok: false as const, reason: "quiz_open", resetsAt: null },
      { ok: false as const, reason: "day_cap", resetsAt: "2026-12-10T05:00:00+00:00" },
      // The database's own per-request ceiling, and a reason this code doesn't know: both fail closed.
      { ok: false as const, reason: "over_call_max", resetsAt: null },
      { ok: false as const, reason: "something_new", resetsAt: null },
    ]) {
      const { db, run } = setup("Hi.");
      db.refuseReserve = refusal;
      expect((await run()).end).toEqual({ kind: "refused", reason: refusal.reason, resetsAt: refusal.resetsAt });
      expect(messageRequests()).toHaveLength(0);
      fake.reset();
    }
  });

  it("an error status before streaming (529): the request never reached the model, so the reservation is released", async () => {
    const { db, run } = setup("Hi. [[fake:529]]");
    expect((await run()).end).toEqual({ kind: "unavailable" });
    expect(db.calls).toEqual(["reserve", "release"]);
    expect(db.reservations[0]!.state).toBe("released");
  });

  it("every status on the release list, answered before any stream event, releases", async () => {
    for (const status of RELEASE_STATUSES) {
      const { db, run } = setup(`Hi. [[fake:status=${status}]]`);
      // 401 and 403 refuse the key itself: the owner is told to check it, not to try again.
      const kind = status === 401 || status === 403 ? "key_refused" : "unavailable";
      expect([status, (await run()).end]).toEqual([status, { kind }]);
      expect([status, db.calls]).toEqual([status, ["reserve", "release"]]);
      fake.reset();
    }
  });

  it("a refused key on the stream (401, 403): released, logged with the status only, and the turn ends key_refused", async () => {
    for (const status of [401, 403]) {
      const { db, logged, run } = setup(`Hi. [[fake:status=${status}]]`);
      expect([status, (await run()).end]).toEqual([status, { kind: "key_refused" }]);
      expect([status, db.reservations[0]!.state]).toEqual([status, "released"]);
      expect([status, logged]).toEqual([status, [`api_status:${status}`, `model_refused:${status}`]]);
      fake.reset();
    }
  });

  it("a refused key on the count (401, 403), before any reserve: nothing reserved or sent, logged with the status only", async () => {
    for (const status of [401, 403]) {
      const { db, logged, run } = setup(`Hi. [[fake:count_status=${status}]]`);
      expect([status, (await run()).end]).toEqual([status, { kind: "key_refused" }]);
      expect([status, db.calls]).toEqual([status, []]);
      expect([status, messageRequests()]).toEqual([status, []]);
      expect([status, logged]).toEqual([status, ["count_failed", `api_status:${status}`, `model_refused:${status}`]]);
      fake.reset();
    }
  });

  it("a wrong key: the fake's count answers 401, so the turn ends key_refused with nothing reserved or sent, and the key is never logged", async () => {
    const wrong = tutorModel({ ANTHROPIC_API_KEY: "sk-ant-wrong-key-for-tests", TUTOR_FAKE_URL: fake.url });
    if (wrong.off) throw new Error(wrong.reason);
    const { db, logged, run } = setup("Hi.", { client: wrong.client });
    expect((await run()).end).toEqual({ kind: "key_refused" });
    expect(db.calls).toEqual([]);
    expect(countRequests().map((q) => q.keyOk)).toEqual([false]);
    expect(messageRequests()).toEqual([]);
    expect(logged).toEqual(["count_failed", "api_status:401", "model_refused:401"]);
    expect(logged.join(" ")).not.toContain("sk-ant");
  });

  it("any other count failure stays unavailable: 500 and 529 are logged with their status, and nothing is reserved", async () => {
    for (const status of [500, 529]) {
      const { db, logged, run } = setup(`Hi. [[fake:count_status=${status}]]`);
      expect([status, (await run()).end]).toEqual([status, { kind: "unavailable" }]);
      expect([status, db.calls]).toEqual([status, []]);
      expect([status, logged]).toEqual([status, ["count_failed", `api_status:${status}`]]);
      fake.reset();
    }
  });

  it("a 5xx or an unlisted status is held, never released: 500, 502, 503, 504, 409, 418, 422", async () => {
    for (const status of [500, 502, 503, 504, 409, 418, 422]) {
      const { db, run } = setup(`Hi. [[fake:status=${status}]]`);
      const r = await run();
      expect([status, r.end]).toEqual([status, { kind: "failed", heldUsd: db.reservations[0]!.estimate }]);
      expect([status, db.calls, db.reservations[0]!.state]).toEqual([status, ["reserve"], "open"]);
      fake.reset();
    }
  });

  it("settles with the model the response names; one this app has no price for is held, never priced as another", async () => {
    const ok = setup("Hi.");
    await ok.run();
    expect(ok.db.calls).toEqual(["reserve", "settle", "append:assistant"]);
    fake.reset();
    const { db, logged, run } = setup("Hi. [[fake:model=claude-opus-5-5]]");
    expect((await run()).end).toEqual({ kind: "failed", heldUsd: db.reservations[0]!.estimate });
    expect(db.calls).toEqual(["reserve"]);
    expect(db.reservations[0]!.state).toBe("open");
    expect(logged).toContain("model_not_priced");
  });

  it("an SSE error event after message_start (no HTTP status) is held", async () => {
    const { db, run } = setup("Hi. [[fake:sse_error]]");
    const r = await run();
    expect(r.end.kind).toBe("failed");
    expect(db.calls).toEqual(["reserve"]);
    expect(db.reservations[0]!.state).toBe("open");
  });

  it("a stream that drops part-way is never settled: the reservation stays open at its estimate", async () => {
    const { db, run } = setup("Hi. [[fake:drop]]");
    const r = await run();
    expect(r.end).toEqual({ kind: "failed", heldUsd: db.reservations[0]!.estimate });
    expect(db.calls).toEqual(["reserve"]);
    expect(db.reservations[0]!.state).toBe("open");
  });

  it("g2: a request still streaming at the deadline is abandoned, left open, never released", async () => {
    const { db, logged, run } = setup("Hi. [[fake:stall=3000]]");
    const r = await run(Date.now() - LIMITS.deadlineMs + 300);
    expect(r.end).toEqual({ kind: "failed", heldUsd: db.reservations[0]!.estimate });
    expect(db.calls).toEqual(["reserve"]);
    expect(db.reservations[0]!.state).toBe("open");
    expect(logged).toContain("deadline");
  });

  it("g2: a client-side timeout before any response is left open too, never released", async () => {
    const hanging = tutorModel({ ANTHROPIC_API_KEY: KEY, TUTOR_FAKE_URL: fake.url }, async (input, init) => {
      if (String(input).includes("count_tokens")) return new Response('{"input_tokens":10}', { headers: { "content-type": "application/json" } });
      return new Promise<Response>((_, reject) => init?.signal?.addEventListener("abort", () => reject(init.signal?.reason)));
    });
    if (hanging.off) throw new Error(hanging.reason);
    const { db, run } = setup("Hi.", { client: hanging.client });
    const r = await run(Date.now() - LIMITS.deadlineMs + 200);
    expect(r.end.kind).toBe("failed");
    expect(db.calls).toEqual(["reserve"]);
    expect(db.reservations[0]!.state).toBe("open");
  });

  it("g2: an error with no HTTP status (connection lost, SDK timeout) may have reached the model: left open", async () => {
    const broken = tutorModel({ ANTHROPIC_API_KEY: KEY, TUTOR_FAKE_URL: fake.url }, async (input) => {
      if (String(input).includes("count_tokens")) return new Response('{"input_tokens":10}', { headers: { "content-type": "application/json" } });
      throw new TypeError("fetch failed");
    });
    if (broken.off) throw new Error(broken.reason);
    const { db, logged, run } = setup("Hi.", { client: broken.client });
    const r = await run();
    expect(r.end.kind).toBe("failed");
    expect(db.calls).toEqual(["reserve"]);
    expect(db.reservations[0]!.state).toBe("open");
    expect(logged).toContain("stream_failed");
  });

  it("Stop never aborts: the reply is read to its usage, settled and kept, and nothing more streams to the page", async () => {
    let stop = false;
    const { db, streamed, run } = setup("Hi.", { stopped: () => stop });
    db.onReserve = () => {
      stop = true;
    };
    const r = await run();
    expect(r.end).toEqual({ kind: "stopped" });
    expect(db.calls).toEqual(["reserve", "settle", "append:assistant"]);
    expect(streamed).toEqual([]);
    expect(messageRequests()).toHaveLength(1);
  });

  it("a stopped request that ended in tool_use is settled but not stored, so the thread stays replayable", async () => {
    let stop = false;
    const { db, tools, rows, run } = setup("Read. [[fake:tool=read_day]]", { stopped: () => stop });
    db.onReserve = () => {
      stop = true;
    };
    const r = await run();
    expect(r.end).toEqual({ kind: "stopped" });
    expect(db.calls).toEqual(["reserve", "settle"]);
    expect(tools).toEqual([]);
    expect(replay(rows).ok).toBe(true);
  });

  it("max_tokens: the cut reply is kept and the page says it was cut short", async () => {
    const { db, run } = setup("Hi. [[fake:max_tokens]]");
    expect((await run()).end).toEqual({ kind: "cut_short" });
    expect(db.calls).toEqual(["reserve", "settle", "append:assistant"]);
  });

  it("at most six requests a turn; the sixth's tool_use is answered 'not run' so the thread replays", async () => {
    const { db, tools, rows, run } = setup("Loop. [[fake:always_tool=read_day]]");
    const r = await run();
    expect(r.end).toEqual({ kind: "round_limit" });
    expect(messageRequests()).toHaveLength(LIMITS.maxRequestsPerTurn);
    expect(tools).toHaveLength(LIMITS.maxRequestsPerTurn - 1);
    expect(db.reservations.map((x) => x.round)).toEqual([1, 2, 3, 4, 5, 6]);
    const last = db.appended.at(-1)!;
    expect(last.role).toBe("tool");
    expect(last.content).toEqual([expect.objectContaining({ is_error: true, content: expect.stringContaining("Not run") })]);
    const stored: StoredMessage[] = [...rows, ...db.appended.map((a, i) => ({ seq: 3 + i, role: a.role, text: a.text, content: a.content as unknown[] }))];
    expect(replay(stored).ok).toBe(true);
  });

  it("no new request after 40 seconds: the pending tool_use is answered 'not run'", async () => {
    let clock = Date.now();
    const startedAt = clock;
    const { db, tools, run } = setup("Loop. [[fake:always_tool=read_day]]", { now: () => clock });
    db.onReserve = () => {
      clock = startedAt + LIMITS.noNewRequestAfterMs + 1;
    };
    const r = await run(startedAt);
    expect(r.end).toEqual({ kind: "out_of_time" });
    expect(messageRequests()).toHaveLength(1);
    expect(tools).toEqual([]);
    expect(db.calls).toEqual(["reserve", "settle", "append:assistant", "append:tool"]);
  });

  it("no new request after 40 seconds, even when the time passed while a tool ran", async () => {
    let clock = Date.now();
    const startedAt = clock;
    const { db, tools, run } = setup("Read. [[fake:tool=read_day]]", {
      now: () => clock,
      runTool: async (c) => {
        tools.push(c.name);
        clock = startedAt + LIMITS.noNewRequestAfterMs;
        return { content: "{}" };
      },
    });
    const r = await run(startedAt);
    expect(r.end).toEqual({ kind: "out_of_time" });
    expect(tools).toEqual(["read_day"]);
    expect(messageRequests()).toHaveLength(1);
    expect(db.calls).toEqual(["reserve", "settle", "append:assistant", "append:tool"]);
  });

  it("no time left before round 2 is sent: round 1 stays settled, round 2 is released at round 2, one request, the turn ends", async () => {
    let clock = Date.now();
    const startedAt = clock;
    const { db, tools, logged, run } = setup("Read. [[fake:tool=read_day]]", { now: () => clock });
    // Round 2 starts inside 40 seconds, so its count and reserve run; the clock reaches the deadline as it reserves.
    let reserves = 0;
    db.onReserve = () => {
      if (++reserves === 2) clock = startedAt + LIMITS.deadlineMs;
    };
    const r = await run(startedAt);
    expect(r.end).toEqual({ kind: "unavailable" });
    expect(r.assistantMessages).toHaveLength(1);
    expect(tools).toEqual(["read_day"]);
    expect(db.calls).toEqual(["reserve", "settle", "append:assistant", "append:tool", "reserve", "release"]);
    const [one, two] = db.reservations;
    expect(one).toMatchObject({ state: "settled", round: 1 });
    expect(one!.cost).toBeGreaterThan(0);
    expect(two).toMatchObject({ state: "released", cost: 0, round: 2 });
    expect(messageRequests()).toHaveLength(1);
    expect(countRequests()).toHaveLength(2);
    expect(logged.filter((e) => e === "deadline_before_send")).toHaveLength(1);
  });

  it("a refused settle stops the turn and stores nothing", async () => {
    const { db, run } = setup("Hi.");
    db.refuseSettle = { ok: false, reason: "model_not_priced", resetsAt: null };
    expect((await run()).end).toEqual({ kind: "store_failed" });
    expect(db.appended).toEqual([]);
  });

  it("a store that fails after round 1 of a tool turn ends the turn: one settled request, no round 2", async () => {
    const { db, tools, run } = setup("Read. [[fake:tool=read_day]]");
    db.failAppend = true;
    expect((await run()).end).toEqual({ kind: "store_failed" });
    expect(db.reservations.map((x) => x.state)).toEqual(["settled"]);
    expect(messageRequests()).toHaveLength(1);
    expect(tools).toEqual([]);
  });

  it("every stop_reason settles at the actual cost and is stored; an unknown one ends the turn", async () => {
    for (const [stop, kind] of [
      ["end_turn", "done"],
      ["stop_sequence", "done"],
      ["refusal", "declined"],
      ["max_tokens", "cut_short"],
      ["pause_turn", "ended_early"],
      ["something_new", "ended_early"],
    ] as const) {
      const { db, run } = setup(`Hi. [[fake:stop=${stop}]]`);
      expect([stop, (await run()).end]).toEqual([stop, { kind }]);
      expect([stop, db.calls]).toEqual([stop, ["reserve", "settle", "append:assistant"]]);
      expect(messageRequests()).toHaveLength(1);
      fake.reset();
    }
  });

  it("a reply cut off inside a tool_use is stored with a 'not run' answer, so the thread replays", async () => {
    const { db, tools, rows, run } = setup("Read. [[fake:tool_cut]]");
    expect((await run()).end).toEqual({ kind: "cut_short" });
    expect(tools).toEqual([]);
    expect(db.calls).toEqual(["reserve", "settle", "append:assistant", "append:tool"]);
    const stored: StoredMessage[] = [...rows, ...db.appended.map((a, i) => ({ seq: 3 + i, role: a.role, text: a.text, content: a.content as unknown[] }))];
    expect(replay(stored).ok).toBe(true);
  });

  it("a failed append stops the turn; the request is already settled", async () => {
    const { db, run } = setup("Hi.");
    db.failAppend = true;
    expect((await run()).end).toEqual({ kind: "store_failed" });
    expect(db.reservations[0]!.state).toBe("settled");
  });

  it("a thread that will not replay makes no request", async () => {
    const { db, deps } = setup("Hi.");
    const r = await runTurn(deps, { thread: THREAD, rows: [{ seq: 1, role: "assistant", text: "x", content: [] }], startedAt: Date.now() });
    expect(r.end).toEqual({ kind: "broken_history" });
    expect(db.calls).toEqual([]);
    expect(fake.requests).toHaveLength(0);
  });
});

describe("tool results are capped on the serialized row", () => {
  const out = (n: number) => ({ content: "x".repeat(n) });

  it("one result over 6,000 characters is replaced, not cut", () => {
    const [b] = capToolResults([{ id: "t1", out: out(TOOL_RESULT_MAX_CHARS + 1) }]);
    expect(b).toMatchObject({ tool_use_id: "t1", is_error: true });
    expect(b!.content).not.toContain("xxx");
  });

  it("the round stays within 12,000 characters, every tool_use still answered", () => {
    const blocks = capToolResults([1, 2, 3].map((i) => ({ id: `t${i}`, out: out(5_000) })));
    expect(blocks.map((b) => b.tool_use_id)).toEqual(["t1", "t2", "t3"]);
    expect(blocks.map((b) => Boolean(b.is_error))).toEqual([false, false, true]);
    expect(JSON.stringify(blocks).length).toBeLessThanOrEqual(TOOL_ROUND_MAX_CHARS);
  });
});

describe("what a failed request does to its reservation", () => {
  const err = (status: number | undefined) => new Anthropic.APIError(status, { type: "error" }, "x", new Headers());

  it("a listed status before any stream event releases; the same status after one is held", () => {
    for (const status of RELEASE_STATUSES) {
      expect([status, failureOutcome(err(status), false)]).toEqual([status, "released"]);
      expect([status, failureOutcome(err(status), true)]).toEqual([status, "held"]);
    }
  });

  it("an unlisted status, no status, or a non-API error is held either way", () => {
    for (const e of [err(500), err(503), err(418), err(undefined), new Anthropic.APIConnectionTimeoutError(), new Error("deadline"), "x", null]) {
      expect(failureOutcome(e, false)).toBe("held");
      expect(failureOutcome(e, true)).toBe("held");
    }
  });
});

describe("sendAndSettle and the deadline (planner 18:36Z 12-09)", () => {
  let fake: Awaited<ReturnType<typeof startFakeAnthropic>>;
  let m: TutorModel;
  beforeAll(async () => {
    fake = await startFakeAnthropic(0, KEY);
    const t = tutorModel({ ANTHROPIC_API_KEY: KEY, TUTOR_FAKE_URL: fake.url });
    if (t.off) throw new Error(t.reason);
    m = t;
  });
  afterAll(async () => {
    await fake.close();
  });
  afterEach(() => fake.reset());

  const send = async (remainingMs: number, text = "Hi.") => {
    const db = new FakeDb(0);
    const logged: string[] = [];
    const r = await db.reserve(THREAD, 0.1);
    if (!r.ok) throw new Error("reserve");
    const sent = await sendAndSettle({
      db,
      client: m.client,
      price: m.price,
      params: { model: m.model, max_tokens: 100, messages: [{ role: "user", content: text }] },
      reservation: r.reservation,
      estimateUsd: 0.1,
      remainingMs,
      round: 1,
      log: (e) => logged.push(e),
    });
    return { db, logged, sent };
  };

  it("no time left before sending: one release at 0, no model request, unavailable, and its own log line", async () => {
    for (const ms of [0, -1, -5_000]) {
      fake.reset();
      const { db, logged, sent } = await send(ms);
      expect(sent, String(ms)).toEqual({ kind: "unavailable" });
      expect(db.calls, String(ms)).toEqual(["reserve", "release"]);
      expect(db.reservations[0], String(ms)).toMatchObject({ state: "released", cost: 0, round: 1 });
      expect(fake.requests, String(ms)).toHaveLength(0);
      expect(logged, String(ms)).toEqual(["deadline_before_send"]);
    }
  });

  it("no time left, and the release is refused or fails: logged, still unavailable, the reservation left open at its estimate", async () => {
    for (const how of ["refused", "throws"] as const) {
      fake.reset();
      const db = new FakeDb(0);
      const logged: string[] = [];
      const r = await db.reserve(THREAD, 0.1);
      if (!r.ok) throw new Error("reserve");
      if (how === "refused") db.refuseRelease = { ok: false, reason: "not_open", resetsAt: null };
      else db.failRelease = true;
      const sent = await sendAndSettle({
        db, client: m.client, price: m.price,
        params: { model: m.model, max_tokens: 100, messages: [{ role: "user", content: "Hi." }] },
        reservation: r.reservation, estimateUsd: 0.1, remainingMs: 0, round: 1, log: (e) => logged.push(e),
      });
      expect(sent, how).toEqual({ kind: "unavailable" });
      expect(db.calls, how).toEqual(["reserve", "release"]);
      expect(db.reservations[0], how).toEqual({ estimate: 0.1, state: "open" });
      expect(fake.requests, how).toHaveLength(0);
      expect(logged, how).toEqual(["deadline_before_send", how === "refused" ? "release_refused:not_open" : "release_failed"]);
    }
  });

  it("the deadline after the request is sent still holds: abandoned, left open at its estimate, never released", async () => {
    const { db, logged, sent } = await send(300, "Hi. [[fake:stall=3000]]");
    expect(sent).toEqual({ kind: "failed", heldUsd: 0.1 });
    expect(db.calls).toEqual(["reserve"]);
    expect(db.reservations[0]!.state).toBe("open");
    expect(fake.requests.filter((q) => q.path === "/v1/messages")).toHaveLength(1);
    expect(logged).toContain("deadline");
    expect(logged).not.toContain("deadline_before_send");
  });
});
