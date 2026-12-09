import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { handleTurn, threadTitle, type HandleDeps, type TutorClient } from "@/lib/tutor/handle-turn";
import { tutorModel } from "@/lib/tutor/model";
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
  async selectMessages(thread: string) {
    return { data: this.messages.filter((m) => m.thread_id === thread).sort((a, b) => a.seq - b.seq), error: null };
  }
}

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
      runTool: async () => ({ content: "{}" }),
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

describe("a new thread's title", () => {
  it("is the start of the first message, on one line, at most 60 characters", () => {
    expect(threadTitle("Why did\n yields jump?")).toBe("Why did yields jump?");
    const t = threadTitle("word ".repeat(30));
    expect([...t].length).toBeLessThanOrEqual(60);
    expect(t.endsWith("…")).toBe(true);
  });
});
