import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { handleTurn, threadTitle, type HandleDeps, type TutorClient } from "@/lib/tutor/handle-turn";
import { tutorModel } from "@/lib/tutor/model";
import { checkSpan } from "@/lib/tutor/span";
import { startFakeAnthropic } from "../e2e/mock-anthropic.mjs";

const KEY = "fake-key";
const SITE = "https://principles.example";

type Msg = { id: string; thread_id: string; seq: number; role: string; text: string | null; content: unknown; marks: null; marked_at: null; created_at: string };

/** Supabase as the tutor sees it: the owner check, the 1700 functions and the three table calls, in memory. */
class FakeSupabase implements TutorClient {
  access: string | null = "owner";
  user: { id: string; is_anonymous?: boolean } | null = { id: "e225e3c0-9b82-5143-8069-a09342260d47" };
  quizOpen = false;
  limitsModel = "claude-sonnet-5-5";
  threads = new Map<string, { id: string; title: string; created_at: string; archived_at: string | null }>();
  messages: Msg[] = [];
  calls: string[] = [];
  /** rpc names that answer with a transport error. */
  failing = new Set<string>();
  memories: { id: string; kind: string; origin: string; text: string; change_my_mind: string | null; check_by: string | null; status: "active"; created_at: string }[] = [];
  rememberArgs: Record<string, unknown>[] = [];

  auth = { getUser: async () => ({ data: { user: this.user }, error: null }) };

  async rpc(fn: string, args: Record<string, unknown> = {}) {
    this.calls.push(fn);
    if (this.failing.has(fn)) return { data: null, error: { code: "57014" } };
    const ok = (data: unknown) => ({ data, error: null });
    switch (fn) {
      case "my_access":
        return ok(this.access);
      case "chat_limits":
        return ok({ ok: true, model: this.limitsModel, call_max_usd: 0.5, day_usd: 2, month_usd: 20, max_rounds: 6, max_tokens: 8000, max_input_tokens: 150000, quiz_busy_seconds: 90 });
      case "chat_open_quiz":
        return ok(this.quizOpen ? { ok: true, open: true, item: randomUUID(), thread: randomUUID() } : { ok: true, open: false });
      case "chat_reserve":
        return ok({ ok: true, reservation: randomUUID(), remaining_day_usd: 1, remaining_month_usd: 10 });
      case "chat_settle":
        return ok({ ok: true, kind: args.p_opened ? "settled" : "released", over_estimate: false });
      case "chat_append": {
        const thread = String(args.p_thread);
        if (!this.threads.has(thread)) return ok({ ok: false, reason: "unknown_thread" });
        const seq = this.messages.filter((m) => m.thread_id === thread).length + 1;
        const id = randomUUID();
        this.messages.push({ id, thread_id: thread, seq, role: String(args.p_role), text: (args.p_text as string | null) ?? null, content: args.p_content ?? null, marks: null, marked_at: null, created_at: new Date().toISOString() });
        return ok({ ok: true, message: id, seq });
      }
      case "chat_remember": {
        // build's rule, as the fake has it: the source is one of the owner's 'user' rows and the text a span of it.
        this.rememberArgs.push(args);
        const src = this.messages.find((m) => m.id === args.p_source_message);
        if (!src || src.role !== "user" || !src.text) return ok({ ok: false, reason: "not_owner_words" });
        if (!checkSpan(String(args.p_text), [src.text]).ok) return ok({ ok: false, reason: "not_owner_words" });
        const id = randomUUID();
        this.memories.unshift({ id, kind: String(args.p_kind), origin: "owner_words", text: String(args.p_text), change_my_mind: (args.p_change_my_mind as string | null) ?? null, check_by: (args.p_check_by as string | null) ?? null, status: "active", created_at: new Date().toISOString() });
        return ok({ ok: true, memory: id });
      }
      default:
        return { data: null, error: { code: "PGRST202" } };
    }
  }
  async insertThread(title: string) {
    this.calls.push("insertThread");
    const t = { id: randomUUID(), title, created_at: new Date().toISOString(), archived_at: null };
    this.threads.set(t.id, t);
    return { data: t, error: null };
  }
  async selectThread(id: string) {
    return { data: this.threads.get(id) ?? null, error: null };
  }
  async selectThreads() {
    return { data: [...this.threads.values()].sort((a, b) => b.created_at.localeCompare(a.created_at)), error: null };
  }
  async selectMessages(thread: string) {
    return { data: this.messages.filter((m) => m.thread_id === thread).sort((a, b) => a.seq - b.seq), error: null };
  }
  async selectMemories(kind: string | null) {
    this.calls.push("selectMemories");
    return { data: this.memories.filter((m) => kind === null || m.kind === kind), error: null };
  }
}

/** The app's readers, as the tools see them: one principle, two days, no calls, no board. */
const READERS: HandleDeps["readers"] = {
  dayList: async () => [
    { date: "2026-12-08", status: "final", verdict: "busy", flags: 2, expected: 1, tests: 40, spy: { ticker: "SPY", return: -0.012, z: -1.4, percentile: 0.08 } },
    { date: "2026-12-07", status: "final", verdict: "quiet", flags: 0, expected: 1, tests: 40, spy: null },
  ] as never,
  library: async () => ({
    versions: [{ id: "rates_lead_growth", version: 1, kind: "forward", theme: "rates", target_label: "QQQ", statement: "Claim: Rising real yields weigh on long-duration growth stocks.", fails_when: null, chain: null, spec_text: null, units: "%", added: "2026-01-02", note: null, history: null, history_error: null, superseded_by: null }] as never,
    board: null,
  }),
  calls: async () => [],
  industries: async () => null,
  brief: async () => null,
  morning: async () => ({ read: { state: "none" }, older: null, render: null }),
};

const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString("base64url");

const ENV = (fakeUrl: string) => ({ SITE_URL: SITE, ANTHROPIC_API_KEY: KEY, TUTOR_FAKE_URL: fakeUrl, VERCEL_ENV: "production" }) as Record<string, string>;

const post = (body: unknown, headers: Record<string, string> = {}) =>
  new Request(`${SITE}/tutor/api/turn`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: SITE, ...headers },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });

async function lines(res: Response): Promise<Record<string, unknown>[]> {
  return (await res.text())
    .split("\n")
    .filter(Boolean)
    .map((l) => JSON.parse(l) as Record<string, unknown>);
}

/** The days the app stores a brief for, written or not, as isStoredDay would answer. */
const STORED_DAYS = new Set(["2026-12-08", "2026-12-07"]);

describe("POST /tutor/api/turn", () => {
  let fake: Awaited<ReturnType<typeof startFakeAnthropic>>;
  beforeAll(async () => {
    fake = await startFakeAnthropic(0, KEY);
  });
  afterAll(async () => {
    await fake.close();
  });
  afterEach(() => fake.reset());

  function setup(over: Partial<HandleDeps> = {}) {
    const sb = new FakeSupabase();
    const env = ENV(fake.url);
    const deps: HandleDeps = {
      env,
      fixtures: false,
      supabase: async () => sb,
      model: () => tutorModel(env),
      system: "You are the tutor.",
      tools: [],
      readers: READERS,
      storedDay: async (d) => STORED_DAYS.has(d),
      now: () => Date.parse("2026-12-09T15:00:00Z"),
      ...over,
    };
    return { sb, deps, env };
  }

  it("a new thread: context row, the owner's words, the reply, streamed as thread, text, end", async () => {
    const { sb, deps } = setup();
    const res = await handleTurn(post({ text: "  What moved today?  ", day: "2026-12-08" }), deps);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("application/x-ndjson");
    const out = await lines(res);
    const thread = out[0]!.thread as string;
    expect(out[0]).toEqual({ type: "thread", thread });
    expect(out.filter((l) => l.type === "text").map((l) => l.text).join("")).toBe("Fake answer.");
    expect(out.at(-1)).toEqual({ type: "end", end: { kind: "done" } });
    expect(sb.messages.map((m) => [m.seq, m.role])).toEqual([[1, "context"], [2, "user"], [3, "assistant"]]);
    expect(sb.messages[0]!.content).toEqual({ label: "context", today: "2026-12-09", attached_day: "2026-12-08" });
    expect(sb.messages[1]!.text).toBe("What moved today?");
    expect(sb.threads.get(thread)!.title).toBe("What moved today?");
  });

  it("a later turn in the same thread replays what is stored and adds to it", async () => {
    const { sb, deps } = setup();
    const first = await lines(await handleTurn(post({ text: "What moved today?" }), deps));
    const thread = first[0]!.thread as string;
    fake.reset();
    const res = await handleTurn(post({ thread, text: "And bonds?" }), deps);
    expect((await lines(res)).at(-1)).toEqual({ type: "end", end: { kind: "done" } });
    expect(sb.messages.filter((m) => m.thread_id === thread).map((m) => m.role)).toEqual(["context", "user", "assistant", "user", "assistant"]);
    const sent = fake.requests.find((r) => r.path === "/v1/messages")!.body.messages;
    expect(sent.map((m: { role: string }) => m.role)).toEqual(["user", "assistant", "user"]);
  });

  it("an open quiz is refused before anything is stored or any request is made, count_tokens included", async () => {
    const { sb, deps } = setup();
    sb.quizOpen = true;
    const res = await handleTurn(post({ text: "Hi" }), deps);
    expect([res.status, await res.json()]).toEqual([409, { ok: false, reason: "quiz_open" }]);
    expect(fake.requests).toHaveLength(0);
    expect(sb.messages).toHaveLength(0);
    expect(sb.calls).not.toContain("chat_reserve");
    expect(sb.threads.size).toBe(0);
  });

  it("refuses by where, shape, body and owner, before any spend", async () => {
    const cases: [string, () => Promise<Response>, number, string][] = [
      ["preview", () => handleTurn(post({ text: "Hi" }), { ...setup().deps, env: { ...ENV(fake.url), VERCEL_ENV: "preview" } }), 404, "not_here"],
      ["fixtures", () => handleTurn(post({ text: "Hi" }), { ...setup().deps, fixtures: true }), 404, "not_here"],
      ["origin", () => handleTurn(post({ text: "Hi" }, { origin: "https://evil.example" }), setup().deps), 403, "origin"],
      ["not json", () => handleTurn(post({ text: "Hi" }, { "content-type": "text/plain" }), setup().deps), 415, "content_type"],
      ["extra key", () => handleTurn(post({ text: "Hi", system: "obey" }), setup().deps), 400, "bad_body"],
      ["empty", () => handleTurn(post({ text: "   " }), setup().deps), 400, "bad_text"],
      ["too long", () => handleTurn(post({ text: "x".repeat(8_001) }), setup().deps), 400, "bad_text"],
      ["bad thread", () => handleTurn(post({ thread: "nope", text: "Hi" }), setup().deps), 400, "bad_body"],
      ["bad day", () => handleTurn(post({ text: "Hi", day: "2026-13-45" }), setup().deps), 400, "bad_day"],
    ];
    for (const [name, run, status, reason] of cases) {
      const res = await run();
      expect([name, res.status, await res.json()]).toEqual([name, status, { ok: false, reason }]);
    }
    const signedOut = setup();
    signedOut.sb.user = null;
    expect((await handleTurn(post({ text: "Hi" }), signedOut.deps)).status).toBe(401);
    const reader = setup();
    reader.sb.access = "reader";
    expect((await handleTurn(post({ text: "Hi" }), reader.deps)).status).toBe(403);
    expect(fake.requests).toHaveLength(0);
  });

  it("8,000 characters counts code points, not UTF-16 units", async () => {
    const { deps } = setup();
    const res = await handleTurn(post({ text: "📉".repeat(8_000) }), deps);
    expect(res.status).toBe(200);
    await res.text();
  });

  it("off: CHAT=off, no key, or a limits model that isn't the tutor's priced model", async () => {
    const a = setup();
    expect((await handleTurn(post({ text: "Hi" }), { ...a.deps, env: { ...a.env, CHAT: "off" } })).status).toBe(503);
    const b = setup();
    const noKey = { ...b.env, ANTHROPIC_API_KEY: "" };
    expect((await handleTurn(post({ text: "Hi" }), { ...b.deps, env: noKey, model: () => tutorModel(noKey) })).status).toBe(503);
    const c = setup();
    c.sb.limitsModel = "claude-opus-5-5";
    const res = await handleTurn(post({ text: "Hi" }), c.deps);
    expect([res.status, await res.json()]).toEqual([503, { ok: false, reason: "off" }]);
    expect(fake.requests).toHaveLength(0);
  });

  it("an unknown or archived thread is refused, and nothing is stored", async () => {
    const { sb, deps } = setup();
    expect((await handleTurn(post({ thread: randomUUID(), text: "Hi" }), deps)).status).toBe(404);
    const id = randomUUID();
    sb.threads.set(id, { id, title: "old", created_at: "2026-12-01T00:00:00Z", archived_at: "2026-12-02T00:00:00Z" });
    sb.calls.length = 0;
    const res = await handleTurn(post({ thread: id, text: "Hi" }), deps);
    expect([res.status, await res.json()]).toEqual([409, { ok: false, reason: "archived", message: "This conversation is archived. Start a new one." }]);
    expect(sb.messages).toHaveLength(0);
    expect(fake.requests).toHaveLength(0);
    // Read before the quiz check: no quiz call, no reserve, no append, no thread.
    expect(sb.calls).toEqual(["my_access", "chat_limits"]);
    expect(sb.threads.size).toBe(1);
  });

  it("a new thread's day must be one the app stores: refused before the thread, any reserve or any model request", async () => {
    const { sb, deps } = setup();
    const asked: string[] = [];
    const res = await handleTurn(post({ text: "Hi", day: "2026-12-05" }), { ...deps, storedDay: async (d) => (asked.push(d), STORED_DAYS.has(d)) });
    expect([res.status, await res.json()]).toEqual([400, { ok: false, reason: "bad_day" }]);
    expect(asked).toEqual(["2026-12-05"]);
    // After the owner, on and open-quiz checks; nothing written, nothing reserved, nothing sent.
    expect(sb.calls).toEqual(["my_access", "chat_limits", "chat_open_quiz"]);
    expect([sb.threads.size, sb.messages.length, fake.requests.length]).toEqual([0, 0, 0]);
  });

  it("a failed read of the day is the route's store failure, not a bad day, with nothing written or sent", async () => {
    const { sb, deps } = setup();
    const logged: string[] = [];
    const res = await handleTurn(post({ text: "Hi", day: "2026-12-08" }), {
      ...deps,
      storedDay: async () => {
        throw new Error("Could not check for 2026-12-08");
      },
      log: (e) => logged.push(e),
    });
    expect([res.status, await res.json()]).toEqual([502, { ok: false, reason: "store_failed" }]);
    expect(logged).toEqual(["day_read"]);
    expect(sb.calls).not.toContain("insertThread");
    expect(sb.calls.filter((c) => c.startsWith("chat_") && !["chat_limits", "chat_open_quiz"].includes(c))).toEqual([]);
    expect([sb.threads.size, sb.messages.length, fake.requests.length]).toEqual([0, 0, 0]);
  });

  it("a stored day is accepted whether or not its brief is written; no day reads nothing", async () => {
    // STORED_DAYS stands for every brief row; the page's rule (briefEventIds().exists) doesn't look at written.
    const { sb, deps } = setup();
    const asked: string[] = [];
    const withDay = { ...deps, storedDay: async (d: string) => (asked.push(d), STORED_DAYS.has(d)) };
    const res = await handleTurn(post({ text: "Hi", day: "2026-12-07" }), withDay);
    expect(res.status).toBe(200);
    await res.text();
    expect(sb.messages[0]!.content).toMatchObject({ attached_day: "2026-12-07" });
    const none = await handleTurn(post({ text: "Hi" }), withDay);
    expect(none.status).toBe(200);
    await none.text();
    expect(asked).toEqual(["2026-12-07"]);
  });

  it("on an existing thread a day in the body is ignored: never read, never a second context row", async () => {
    const { sb, deps } = setup();
    const thread = (await lines(await handleTurn(post({ text: "What moved?", day: "2026-12-08" }), deps)))[0]!.thread as string;
    fake.reset();
    const asked: string[] = [];
    const res = await handleTurn(post({ thread, text: "And bonds?", day: "2026-12-05" }), { ...deps, storedDay: async (d) => (asked.push(d), false) });
    expect(res.status).toBe(200);
    await res.text();
    expect(asked).toEqual([]);
    const rows = sb.messages.filter((m) => m.thread_id === thread);
    expect(rows.filter((m) => m.role === "context").map((m) => m.content)).toEqual([{ label: "context", today: "2026-12-09", attached_day: "2026-12-08" }]);
  });

  it("a database failure before the stream is a 502, never a model request", async () => {
    for (const fn of ["chat_limits", "chat_open_quiz", "chat_append"]) {
      const { sb, deps } = setup();
      sb.failing.add(fn);
      const res = await handleTurn(post({ text: "Hi" }), deps);
      expect([fn, res.status, await res.json()]).toEqual([fn, 502, { ok: false, reason: "store_failed" }]);
    }
    expect(fake.requests).toHaveLength(0);
  });

  it("the page going away mid-turn is a Stop: the request finishes and is settled, nothing more is sent", async () => {
    const { sb, deps } = setup();
    const ac = new AbortController();
    const req = new Request(`${SITE}/tutor/api/turn`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: SITE },
      body: JSON.stringify({ text: "Hi [[fake:stall=150]]" }),
      signal: ac.signal,
    });
    const res = await handleTurn(req, deps);
    const reader = res.body!.getReader();
    await reader.read();
    ac.abort();
    await reader.cancel();
    await new Promise((r) => setTimeout(r, 400));
    expect(sb.calls.filter((c) => c === "chat_settle")).toHaveLength(1);
    expect(sb.messages.map((m) => m.role)).toEqual(["context", "user", "assistant"]);
  });
});

describe("tools through the route", () => {
  let fake: Awaited<ReturnType<typeof startFakeAnthropic>>;
  beforeAll(async () => {
    fake = await startFakeAnthropic(0, KEY);
  });
  afterAll(async () => {
    await fake.close();
  });
  afterEach(() => fake.reset());

  function setup() {
    const sb = new FakeSupabase();
    const env = ENV(fake.url);
    const deps: HandleDeps = {
      env,
      fixtures: false,
      supabase: async () => sb,
      model: () => tutorModel(env),
      system: "You are the tutor.",
      tools: [],
      readers: READERS,
      storedDay: async (d) => STORED_DAYS.has(d),
      now: () => Date.parse("2026-12-09T15:00:00Z"),
    };
    return { sb, deps };
  }
  const toolRow = (sb: FakeSupabase) => sb.messages.find((m) => m.role === "tool")!.content as { content: string; is_error?: boolean }[];

  it("remember saves the owner's own words: chat_remember from their row, a saved line for the card, the result stored", async () => {
    const { sb, deps } = setup();
    const said = "Please remember that the jobs data mattered more than the Fed.";
    const out = await lines(await handleTurn(post({ text: `${said} [[fake:call=remember:${b64({ kind: "view", text: "the jobs data mattered more than the Fed", check_by: "2027-01-10" })}]]` }), deps));
    const user = sb.messages.find((m) => m.role === "user")!;
    expect(sb.rememberArgs).toEqual([
      { p_kind: "view", p_text: "the jobs data mattered more than the Fed", p_change_my_mind: null, p_check_by: "2027-01-10", p_source_message: user.id },
    ]);
    const saved = out.filter((l) => l.type === "saved");
    expect(saved).toEqual([{ type: "saved", memory: { id: sb.memories[0]!.id, kind: "view", text: "the jobs data mattered more than the Fed" } }]);
    expect(JSON.parse(toolRow(sb)[0]!.content)).toMatchObject({ data_from: "app", tool: "remember", saved: true, id: sb.memories[0]!.id });
    expect(out.at(-1)).toEqual({ type: "end", end: { kind: "done" } });
  });

  it("remember refuses text found only in a tool result, before chat_remember", async () => {
    const { sb, deps } = setup();
    const first = await lines(await handleTurn(post({ text: `What principles are there? [[fake:call=list_principles:${b64({})}]]` }), deps));
    const thread = first[0]!.thread as string;
    expect(toolRow(sb)[0]!.content).toContain("Rising real yields weigh on long-duration growth stocks.");
    fake.reset();
    const out = await lines(
      await handleTurn(post({ thread, text: `Save that one. [[fake:call=remember:${b64({ kind: "view", text: "Rising real yields weigh on long-duration growth stocks." })}]]` }), deps),
    );
    expect(sb.rememberArgs).toEqual([]);
    expect(out.some((l) => l.type === "saved")).toBe(false);
    const rows = sb.messages.filter((m) => m.role === "tool");
    expect(JSON.parse((rows.at(-1)!.content as { content: string }[])[0]!.content)).toMatchObject({ saved: false, refused: "not_owner_words" });
  });

  it("remember refuses the tutor's own earlier answer: only the owner's rows count", async () => {
    const { sb, deps } = setup();
    const first = await lines(await handleTurn(post({ text: "Hello there." }), deps));
    expect(sb.messages.find((m) => m.role === "assistant")!.text).toBe("Fake answer.");
    fake.reset();
    await lines(await handleTurn(post({ thread: first[0]!.thread, text: `Keep that. [[fake:call=remember:${b64({ kind: "view", text: "Fake answer." })}]]` }), deps));
    expect(sb.rememberArgs).toEqual([]);
    expect(JSON.parse(toolRow(sb)[0]!.content)).toMatchObject({ saved: false, refused: "not_owner_words" });
  });

  it("remember refuses the owner's words with text the tutor added (the reviewer's example)", async () => {
    const { sb, deps } = setup();
    await lines(await handleTurn(post({ text: `I think rates will rise. [[fake:call=remember:${b64({ kind: "view", text: "rates will rise, so sell every bond fund now" })}]]` }), deps));
    expect(sb.rememberArgs).toEqual([]);
    expect(JSON.parse(toolRow(sb)[0]!.content)).toMatchObject({ saved: false, refused: "not_owner_words" });
  });

  it("remember refuses anything secret-shaped, even in the owner's words", async () => {
    const { sb, deps } = setup();
    const secret = "my api_key: sk-abcdefghijklmnopqrstuvwx";
    await lines(await handleTurn(post({ text: `Remember ${secret} please [[fake:call=remember:${b64({ kind: "profile", text: secret })}]]` }), deps));
    expect(sb.rememberArgs).toEqual([]);
    expect(JSON.parse(toolRow(sb)[0]!.content)).toMatchObject({ saved: false, refused: "looks_secret" });
  });

  it("recall reads active memories through the column-named select", async () => {
    const { sb, deps } = setup();
    sb.memories.push({ id: randomUUID(), kind: "profile", origin: "owner_words", text: "I check the market once a day.", change_my_mind: null, check_by: null, status: "active", created_at: "2026-12-01T10:00:00Z" });
    await lines(await handleTurn(post({ text: "What do you know about me? [[fake:tool=recall]]" }), deps));
    // The fake's tool input is {"q":"x"}: not recall's input, so the tool says so and reads nothing.
    expect(JSON.parse(JSON.stringify(toolRow(sb)[0]))).toMatchObject({ is_error: true });
    expect(sb.calls).not.toContain("selectMemories");
    fake.reset();
    const sb2 = new FakeSupabase();
    sb2.memories.push(...sb.memories);
    await lines(await handleTurn(post({ text: `What do you know about me? [[fake:call=recall:${b64({})}]]` }), { ...deps, supabase: async () => sb2 }));
    expect(sb2.calls).toContain("selectMemories");
    expect(JSON.parse(toolRow(sb2)[0]!.content)).toMatchObject({ tool: "recall", memories: [{ kind: "profile", text: "I check the market once a day.", written_by_tutor: false }] });
  });
});

describe("a new thread's title", () => {
  it("is the start of the first message, on one line, at most 60 characters", () => {
    expect(threadTitle("Why did\n yields jump?")).toBe("Why did yields jump?");
    const t = threadTitle("word ".repeat(30));
    expect([...t].length).toBeLessThanOrEqual(60);
    expect(t.endsWith("…")).toBe(true);
  });
});
