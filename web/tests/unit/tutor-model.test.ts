import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import Anthropic from "@anthropic-ai/sdk";
import { API_BASE, ANTHROPIC_VERSION, apiBase, guardedFetch, tutorModel, USER_AGENT, type TutorModel } from "@/lib/tutor/model";
import { startFakeAnthropic } from "../e2e/mock-anthropic.mjs";

const KEY = "fake-key";
const WEB = join(__dirname, "..", "..");

type Seen = { url: string; headers: Headers; body: unknown };

/** A fetch that records what it was asked and answers like the Messages API. */
function recorder(status = 200) {
  const seen: Seen[] = [];
  const f: typeof fetch = async (input, init) => {
    seen.push({
      url: String(input),
      headers: new Headers(init?.headers),
      body: typeof init?.body === "string" ? JSON.parse(init.body) : null,
    });
    if (status !== 200) {
      return new Response(JSON.stringify({ type: "error", error: { type: "overloaded_error", message: "x" } }), {
        status,
        headers: { "content-type": "application/json" },
      });
    }
    return new Response(JSON.stringify({ input_tokens: 7 }), { status: 200, headers: { "content-type": "application/json" } });
  };
  return { seen, f };
}

function on(m: ReturnType<typeof tutorModel>): TutorModel {
  if (m.off) throw new Error(`tutor off: ${m.reason}`);
  return m;
}

const count = (m: TutorModel) =>
  m.client.messages.countTokens({ model: m.model, messages: [{ role: "user", content: "hi" }] });

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("tutorModel", () => {
  it("is off without a key, and with a fake URL that is not this machine's", () => {
    expect(tutorModel({})).toEqual({ off: true, reason: "no_key" });
    for (const u of ["https://127.0.0.1:1", "http://example.com", "http://127.0.0.1:9/x", "http://u:p@127.0.0.1:9", "nope"]) {
      expect(tutorModel({ ANTHROPIC_API_KEY: KEY, TUTOR_FAKE_URL: u })).toEqual({ off: true, reason: "bad_fake_url" });
    }
  });

  it("uses the API unless a local test run names a fake on this machine", () => {
    expect(apiBase({})).toBe(API_BASE);
    expect(apiBase({ TUTOR_FAKE_URL: "http://127.0.0.1:54401" })).toBe("http://127.0.0.1:54401");
    expect(apiBase({ TUTOR_FAKE_URL: "http://localhost:54401/" })).toBe("http://localhost:54401");
    // On Vercel the fake is never used, whatever it says.
    expect(apiBase({ TUTOR_FAKE_URL: "http://127.0.0.1:54401", VERCEL: "1" })).toBe(API_BASE);
    expect(apiBase({ TUTOR_FAKE_URL: "nope", VERCEL: "1" })).toBe(API_BASE);
  });

  it("answers with the one model and its price", () => {
    const m = on(tutorModel({ ANTHROPIC_API_KEY: KEY }));
    expect(m.model).toBe("claude-sonnet-5-5");
    expect(m.price.model).toBe(m.model);
    expect(m.client.maxRetries).toBe(0);
  });

  // Test 22: what the SDK would read from the environment changes nothing once VERCEL is set.
  it("ignores the SDK's environment variables on Vercel", async () => {
    vi.stubEnv("ANTHROPIC_BASE_URL", "http://127.0.0.1:1");
    vi.stubEnv("ANTHROPIC_AUTH_TOKEN", "stolen-token");
    vi.stubEnv("ANTHROPIC_CUSTOM_HEADERS", "x-api-key: other-key\nAuthorization: Bearer other\nX-Extra: 1\nanthropic-version: 1999-01-01");
    vi.stubEnv("ANTHROPIC_LOG", "debug");
    vi.stubEnv("ANTHROPIC_PROFILE", "someone");
    const log = vi.spyOn(console, "debug").mockImplementation(() => {});
    const { seen, f } = recorder();
    const m = on(tutorModel({ ANTHROPIC_API_KEY: KEY, VERCEL: "1", TUTOR_FAKE_URL: "http://127.0.0.1:2" }, f));
    expect(m.client.baseURL).toBe(API_BASE);
    await count(m);
    expect(seen).toHaveLength(1);
    const [s] = seen;
    expect(new URL(s!.url).origin).toBe(API_BASE);
    expect(s!.headers.get("authorization")).toBe(`Bearer ${KEY}`);
    expect(s!.headers.get("x-api-key")).toBeNull();
    expect(s!.headers.get("x-extra")).toBeNull();
    expect(s!.headers.get("anthropic-version")).toBe(ANTHROPIC_VERSION);
    expect(log).not.toHaveBeenCalled();
    log.mockRestore();
  });

  it("sends the API version and the key the way the pinned SDK sends them", async () => {
    const { seen, f } = recorder();
    const raw = new Anthropic({ apiKey: KEY, baseURL: API_BASE, fetch: f, maxRetries: 0 });
    await raw.messages.countTokens({ model: "claude-sonnet-5-5", messages: [{ role: "user", content: "hi" }] });
    expect(seen[0]!.headers.get("anthropic-version")).toBe(ANTHROPIC_VERSION);
    expect(seen[0]!.headers.get("authorization")).toBe(`Bearer ${KEY}`);
    expect(seen[0]!.headers.get("x-api-key")).toBeNull();
  });

  // Why the guard exists: the SDK on its own lets ANTHROPIC_CUSTOM_HEADERS replace the key it was given. If a later
  // SDK stops doing this, this test fails and the guard can be looked at again.
  it("without the guard, the pinned SDK lets ANTHROPIC_CUSTOM_HEADERS replace the key", async () => {
    vi.stubEnv("ANTHROPIC_CUSTOM_HEADERS", "Authorization: Bearer other-key\nX-Extra: 1");
    const { seen, f } = recorder();
    const raw = new Anthropic({ apiKey: KEY, baseURL: API_BASE, fetch: f, maxRetries: 0 });
    await raw.messages.countTokens({ model: "claude-sonnet-5-5", messages: [{ role: "user", content: "hi" }] });
    expect(seen[0]!.headers.get("authorization")).toBe("Bearer other-key");
    expect(seen[0]!.headers.get("x-extra")).toBe("1");
  });

  it.each([500, 529])("makes exactly one request when the API answers %i", async (status) => {
    const { seen, f } = recorder(status);
    const m = on(tutorModel({ ANTHROPIC_API_KEY: KEY }, f));
    await expect(count(m)).rejects.toMatchObject({ status });
    expect(seen).toHaveLength(1);
  });
});

describe("guardedFetch", () => {
  it("refuses any other host and drops headers it does not know", async () => {
    const { seen, f } = recorder();
    const g = guardedFetch(KEY, API_BASE, f);
    await expect(g("https://evil.example/v1/messages", { method: "POST", body: "{}" })).rejects.toThrow(/unexpected host/);
    for (const u of ["https://api.anthropic.com.evil.test/v1/messages", "http://api.anthropic.com/v1/messages",
      "https://api.anthropic.com:8443/v1/messages", "https://user@evil.test/v1/messages"]) {
      await expect(g(u, { method: "POST", body: "{}" }), u).rejects.toThrow(/unexpected host/);
    }
    await g(`${API_BASE}/v1/messages`, {
      method: "POST",
      body: "{}",
      headers: { "x-api-key": "other", authorization: "Bearer x", cookie: "a=b", "x-stainless-retry-count": "0", "user-agent": "evil", "content-length": "5" },
    });
    expect(seen).toHaveLength(1);
    const h = seen[0]!.headers;
    expect(h.get("authorization")).toBe(`Bearer ${KEY}`);
    expect(h.get("x-api-key")).toBeNull();
    expect(h.get("cookie")).toBeNull();
    expect(h.get("x-stainless-retry-count")).toBeNull();
    expect(h.get("user-agent")).toBe(USER_AGENT);
    expect(h.get("content-length")).toBeNull();
    expect([...h.keys()].sort()).toEqual(["accept", "anthropic-version", "authorization", "content-type", "user-agent"]);
    expect(h.get("content-type")).toBe("application/json");
  });
});

describe("guardedFetch, the rest of a request", () => {
  it("passes method, body, signal and duplex unchanged, and makes redirects an error", async () => {
    const got: RequestInit[] = [];
    const inner: typeof fetch = async (_u, init) => {
      got.push(init ?? {});
      return new Response("{}");
    };
    const signal = new AbortController().signal;
    const body = JSON.stringify({ a: 1 });
    const init = { method: "POST", body, signal, duplex: "half", keepalive: false } as RequestInit;
    await guardedFetch(KEY, API_BASE, inner)(`${API_BASE}/v1/messages`, init);
    expect(got).toHaveLength(1);
    expect(got[0]!.method).toBe("POST");
    expect(got[0]!.body).toBe(body);
    expect(got[0]!.signal).toBe(signal);
    expect((got[0] as { duplex?: string }).duplex).toBe("half");
    expect(got[0]!.keepalive).toBe(false);
    expect(got[0]!.redirect).toBe("error");
  });

  it("refuses a beta header loudly", async () => {
    const { seen, f } = recorder();
    const g = guardedFetch(KEY, API_BASE, f);
    await expect(g(`${API_BASE}/v1/messages`, { method: "POST", body: "{}", headers: { "anthropic-beta": "x-2026-01-01" } }))
      .rejects.toThrow(/beta header/);
    expect(seen).toHaveLength(0);
  });

  it("does not follow a redirect to another host: an error, and no second request", async () => {
    const other = await startFakeAnthropic(0, KEY);
    const { createServer } = await import("node:http");
    const hits: string[] = [];
    const bouncer = createServer((req, res) => {
      hits.push(req.url ?? "");
      res.writeHead(307, { location: `${other.url}/v1/messages/count_tokens` }).end();
    });
    await new Promise<void>((r) => bouncer.listen(0, "127.0.0.1", () => r()));
    const addr = bouncer.address();
    const base = `http://127.0.0.1:${typeof addr === "object" && addr ? addr.port : 0}`;
    try {
      const m = on(tutorModel({ ANTHROPIC_API_KEY: KEY, TUTOR_FAKE_URL: base }));
      await expect(count(m)).rejects.toThrow();
      expect(hits).toHaveLength(1);
      expect(other.requests).toHaveLength(0);
    } finally {
      await new Promise((r) => bouncer.close(() => r(undefined)));
      await other.close();
    }
  });
});

describe("against the fake endpoint", () => {
  let fake: Awaited<ReturnType<typeof startFakeAnthropic>>;
  beforeAll(async () => {
    fake = await startFakeAnthropic(0, KEY);
  });
  afterAll(async () => {
    await fake.close();
  });
  afterEach(() => fake.reset());

  const model = () => on(tutorModel({ ANTHROPIC_API_KEY: KEY, TUTOR_FAKE_URL: fake.url }));
  const ask = (m: TutorModel, text: string) =>
    m.client.messages.stream({ model: m.model, max_tokens: 100, messages: [{ role: "user", content: text }] }).finalMessage();

  it("lets nothing from ANTHROPIC_CUSTOM_HEADERS reach the wire, even the names the SDK itself sends", async () => {
    vi.stubEnv("ANTHROPIC_CUSTOM_HEADERS", "User-Agent: env-agent\nContent-Length: 3\nX-Stainless-Lang: env-lang\nX-Stainless-Extra: env-extra");
    const m = model();
    await m.client.messages.countTokens({ model: m.model, messages: [{ role: "user", content: "hi" }] });
    const msg = await ask(m, "What moved today?");
    expect(msg.stop_reason).toBe("end_turn");
    for (const r of fake.requests) {
      expect(r.userAgent).toBe(USER_AGENT);
      expect(r.headerNames.filter((n) => n.startsWith("x-stainless-"))).toEqual([]);
      expect(JSON.stringify(r.headerValues)).not.toMatch(/env-/);
      expect(r.keyOk).toBe(true);
    }
  });

  it("counts tokens and streams a reply, with the key and nothing else", async () => {
    const m = model();
    expect((await m.client.messages.countTokens({ model: m.model, messages: [{ role: "user", content: "x [[fake:tokens=4321]]" }] })).input_tokens).toBe(4321);
    const msg = await ask(m, "What moved today?");
    expect(msg.stop_reason).toBe("end_turn");
    expect(msg.content).toHaveLength(1);
    expect(msg.content[0]).toMatchObject({ type: "text", text: "Fake answer." });
    expect(msg.usage.output_tokens).toBe(12);
    expect(fake.requests.map((r) => r.path)).toEqual(["/v1/messages/count_tokens", "/v1/messages"]);
    expect(fake.requests.every((r) => r.keyOk && !r.xApiKey && r.version === ANTHROPIC_VERSION)).toBe(true);
    expect(fake.requests[1]!.body.stream).toBe(true);
  });

  it("returns a tool call and a cut-off answer as the API would", async () => {
    const m = model();
    const t = await ask(m, "[[fake:tool=recall]]");
    expect(t.stop_reason).toBe("tool_use");
    expect(t.content[0]).toMatchObject({ type: "tool_use", name: "recall", input: { q: "x" } });
    expect((await ask(m, "[[fake:max_tokens]]")).stop_reason).toBe("max_tokens");
  });

  it.each(["[[fake:529]]", "[[fake:500]]", "[[fake:drop]]"])("fails %s after exactly one request", async (text) => {
    await expect(ask(model(), text)).rejects.toThrow();
    expect(fake.requests).toHaveLength(1);
  });
});

// The key's name may appear in one file of the app: the module above.
describe("name pin", () => {
  function files(dir: string): string[] {
    return readdirSync(dir).flatMap((n) => {
      const p = join(dir, n);
      return statSync(p).isDirectory() ? files(p) : /\.(ts|tsx|js|mjs|cjs)$/.test(n) ? [p] : [];
    });
  }
  const app = [...["app", "lib", "components"].flatMap((d) => files(join(WEB, d))), join(WEB, "proxy.ts")];
  const holding = (needle: string) =>
    app.filter((p) => readFileSync(p, "utf8").includes(needle)).map((p) => relative(WEB, p));

  it("names ANTHROPIC_API_KEY in lib/tutor/model.ts only", () => {
    expect(holding("ANTHROPIC_API_KEY")).toEqual(["lib/tutor/model.ts"]);
  });

  it("imports the SDK in lib/tutor/model.ts only, and that file is server-only", () => {
    expect(holding("@anthropic-ai/sdk")).toEqual(["lib/tutor/model.ts"]);
    expect(readFileSync(join(WEB, "lib/tutor/model.ts"), "utf8").startsWith('import "server-only";')).toBe(true);
  });

  it("never makes the key public", () => {
    expect(holding("NEXT_PUBLIC_ANTHROPIC")).toEqual([]);
  });
});
