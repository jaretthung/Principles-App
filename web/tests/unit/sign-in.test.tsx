import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { readConfig, ConfigError } from "@/lib/config";
import { safeNext } from "@/lib/auth-shared";
import { INITIAL, MSG, normaliseCode, requestCode, verifyCode, type OtpClient, type SignInState } from "@/lib/sign-in";
import { SignInFields } from "@/components/SignInForm";

// ---------- Mocks for the gate: Next's request APIs and the Supabase client ----------

vi.mock("server-only", () => ({}));
const getClaims = vi.fn();
const headerStore = new Map<string, string>();
vi.mock("next/headers", () => ({
  headers: async () => ({ get: (k: string) => headerStore.get(k) ?? null }),
  cookies: async () => ({ getAll: () => [], set: () => {} }),
}));
class Redirect extends Error {
  constructor(public to: string) { super(`redirect ${to}`); }
}
vi.mock("next/navigation", () => ({
  redirect: (to: string) => { throw new Redirect(to); },
  notFound: () => { throw new Error("not found"); },
}));
const from = vi.fn();
// my_access(): the owner unless a test says otherwise.
const rpc = vi.fn();
beforeEach(() => { rpc.mockReset(); rpc.mockResolvedValue({ data: "owner", error: null }); });
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({ auth: { getClaims }, from, rpc }),
}));

const LIVE = { MCA_DATA_SOURCE: "supabase", SUPABASE_URL: "https://abc.supabase.co", SUPABASE_PUBLISHABLE_KEY: "sb_publishable_x" };
const jwt = (payload: object) =>
  ["e30", Buffer.from(JSON.stringify(payload)).toString("base64url"), "sig"].join(".");

function form(fields: Record<string, string>): FormData {
  const f = new FormData();
  for (const [k, v] of Object.entries(fields)) f.set(k, v);
  return f;
}

function client(over: Partial<{ otp: unknown; verify: unknown }> = {}) {
  const signInWithOtp = vi.fn(async () => (over.otp ?? { error: null }) as { error: null });
  const verifyOtp = vi.fn(async () => (over.verify ?? { data: { session: { access_token: "t" } }, error: null }) as never);
  return { db: { auth: { signInWithOtp, verifyOtp } } as unknown as OtpClient, signInWithOtp, verifyOtp };
}

const codeStep: SignInState = { step: "code", email: "me@example.com", notice: MSG.sent("me@example.com"), attempt: 1 };

// ---------- Configuration: explicit, and closed when in doubt ----------

describe("the data source setting", () => {
  it("is fixtures only when asked, or unset outside production", () => {
    expect(readConfig({ MCA_DATA_SOURCE: "fixtures", NODE_ENV: "production" })).toEqual({ mode: "fixtures" });
    expect(readConfig({ NODE_ENV: "development" })).toEqual({ mode: "fixtures" });
    expect(readConfig({ NODE_ENV: "test" })).toEqual({ mode: "fixtures" });
  });
  it("is live with a URL and the publishable key", () => {
    expect(readConfig({ ...LIVE, NODE_ENV: "production" })).toEqual({
      mode: "supabase", url: "https://abc.supabase.co", publishableKey: "sb_publishable_x",
    });
  });
  it.each([
    ["unset in production", { NODE_ENV: "production" }, /Set MCA_DATA_SOURCE/],
    ["mistyped", { MCA_DATA_SOURCE: "live" }, /“live”/],
    ["wrong case", { MCA_DATA_SOURCE: "Supabase" }, /“Supabase”/],
    ["live without a key", { MCA_DATA_SOURCE: "supabase", SUPABASE_URL: "https://abc.supabase.co" }, /SUPABASE_PUBLISHABLE_KEY is not set/],
    ["live without either", { MCA_DATA_SOURCE: "supabase" }, /SUPABASE_URL and SUPABASE_PUBLISHABLE_KEY are not set/],
    ["live over plain http", { ...LIVE, SUPABASE_URL: "http://abc.supabase.co" }, /https/],
    ["fixtures with live settings present", { MCA_DATA_SOURCE: "fixtures", SUPABASE_URL: "https://abc.supabase.co" }, /Supabase settings are present/],
    ["unset with live settings present", { NODE_ENV: "development", SUPABASE_PUBLISHABLE_KEY: "sb_publishable_x" }, /Supabase settings are present/],
    ["a secret key as the key", { ...LIVE, SUPABASE_PUBLISHABLE_KEY: "sb_secret_abc" }, /secret key/],
    ["a service-role JWT as the key", { ...LIVE, SUPABASE_PUBLISHABLE_KEY: jwt({ role: "service_role" }) }, /secret key/],
    ["a service-role key anywhere in the environment", { ...LIVE, SUPABASE_SERVICE_ROLE_KEY: "x" }, /Remove SUPABASE_SERVICE_ROLE_KEY/],
    ["a secret key anywhere, even in fixture mode", { MCA_DATA_SOURCE: "fixtures", SUPABASE_SECRET_KEY: "x" }, /Remove SUPABASE_SECRET_KEY/],
  ])("refuses to run when %s", (_name, env, message) => {
    expect(() => readConfig(env)).toThrow(ConfigError);
    expect(() => readConfig(env)).toThrow(message);
  });
  it("accepts a legacy anon JWT and a local test server", () => {
    expect(readConfig({ ...LIVE, SUPABASE_URL: "http://127.0.0.1:54399", SUPABASE_PUBLISHABLE_KEY: jwt({ role: "anon" }) }).mode).toBe("supabase");
  });
});

describe("no secret key anywhere in web/", () => {
  it("source files never read a service-role or secret key", () => {
    const root = join(__dirname, "..", "..");
    const skip = new Set(["node_modules", ".next", "test-results", "tests"]);
    const offenders: string[] = [];
    const walk = (dir: string) => {
      for (const name of readdirSync(dir)) {
        if (skip.has(name)) continue;
        const p = join(dir, name);
        if (statSync(p).isDirectory()) walk(p);
        else if (/\.(ts|tsx|js|mjs)$/.test(name) && !p.endsWith(join("lib", "config.ts"))) {
          if (/service_role|SERVICE_ROLE|sb_secret_|SUPABASE_SECRET/.test(readFileSync(p, "utf8"))) offenders.push(p);
        }
      }
    };
    walk(root);
    expect(offenders).toEqual([]);
  });
});

// ---------- The return path ----------

describe("where sign-in returns to", () => {
  it.each([
    ["/days/2024-07-16", "/days/2024-07-16"],
    ["/days?verdict=quiet", "/days?verdict=quiet"],
    ["//evil.example", "/days"],
    ["/\\evil.example", "/days"],
    ["/\t/evil.example", "/days"],
    ["/\n/evil.example", "/days"],
    ["/ /evil.example", "/days"],
    ["/days\\..\\x", "/days"],
    ["https://evil.example", "/days"],
    ["/sign-in?next=/days", "/days"],
    [undefined, "/days"],
  ])("%s → %s", (raw, expected) => expect(safeNext(raw)).toBe(expected));
});

// ---------- The gate ----------

describe("the gate (lib/auth.ts)", () => {
  const saved = { ...process.env };
  beforeEach(() => {
    vi.resetModules();
    getClaims.mockReset();
    from.mockReset();
    headerStore.clear();
  });
  afterEach(() => { process.env = { ...saved }; });

  it("in fixture mode lets every reader through without asking Supabase", async () => {
    process.env = { ...saved, MCA_DATA_SOURCE: "fixtures" };
    const { requireReader } = await import("@/lib/auth");
    await expect(requireReader()).resolves.toEqual({ kind: "fixtures" });
    expect(getClaims).not.toHaveBeenCalled();
  });

  it("in live mode returns the verified reader", async () => {
    process.env = { ...saved, ...LIVE };
    getClaims.mockResolvedValue({ data: { claims: { sub: "u1", email: "me@example.com" } }, error: null });
    const { requireReader } = await import("@/lib/auth");
    await expect(requireReader()).resolves.toEqual({ kind: "user", email: "me@example.com", access: "owner", guest: false });
    expect(rpc).toHaveBeenCalledWith("my_access");
  });

  it.each([
    ["no session", { data: null, error: null }],
    ["an invalid token", { data: null, error: { message: "invalid JWT" } }],
    ["an anonymous session", { data: { claims: { sub: "u2", is_anonymous: true } }, error: null }],
  ])("in live mode sends %s to sign-in, with the way back", async (_name, result) => {
    process.env = { ...saved, ...LIVE };
    getClaims.mockResolvedValue(result);
    headerStore.set("x-mca-path", "/days/2024-07-16");
    const { requireReader } = await import("@/lib/auth");
    await expect(requireReader()).rejects.toMatchObject({ to: "/sign-in?next=%2Fdays%2F2024-07-16" });
  });

  it("never reads a live brief before the gate passes", async () => {
    process.env = { ...saved, ...LIVE };
    getClaims.mockResolvedValue({ data: null, error: null });
    const { listBriefs, getBrief } = await import("@/lib/briefs");
    await expect(listBriefs()).rejects.toBeInstanceOf(Redirect);
    await expect(getBrief("2024-07-16")).rejects.toMatchObject({ to: "/sign-in" });
    expect(from).not.toHaveBeenCalled();
  });

  it("the newest day, for /: fixtures, live (one date, nothing else), and never before the gate", async () => {
    process.env = { ...saved, MCA_DATA_SOURCE: "fixtures" };
    let m = await import("@/lib/briefs");
    await expect(m.newestBriefDate()).resolves.toBe("2024-12-03");

    vi.resetModules();
    process.env = { ...saved, ...LIVE };
    getClaims.mockResolvedValue({ data: { claims: { sub: "u1", email: "me@example.com" } }, error: null });
    const calls: unknown[][] = [];
    const q = {
      select: (...a: unknown[]) => { calls.push(["select", ...a]); return q; },
      order: (...a: unknown[]) => { calls.push(["order", ...a]); return q; },
      limit: (...a: unknown[]) => { calls.push(["limit", ...a]); return Promise.resolve({ data: [{ date: "2026-12-01" }], error: null }); },
    };
    from.mockImplementation((t: string) => { calls.push(["from", t]); return q; });
    m = await import("@/lib/briefs");
    await expect(m.newestBriefDate()).resolves.toBe("2026-12-01");
    expect(calls).toEqual([["from", "briefs"], ["select", "date"], ["order", "date", { ascending: false }], ["limit", 1]]);

    q.limit = () => Promise.resolve({ data: [], error: null });
    await expect(m.newestBriefDate()).resolves.toBeNull();

    vi.resetModules();
    from.mockReset();
    getClaims.mockResolvedValue({ data: null, error: null });
    m = await import("@/lib/briefs");
    await expect(m.newestBriefDate()).rejects.toBeInstanceOf(Redirect);
    expect(from).not.toHaveBeenCalled();
  });

  it("the day list, live: only the counts and the glance, no written text; SPY by ticker", async () => {
    process.env = { ...saved, ...LIVE };
    getClaims.mockResolvedValue({ data: { claims: { sub: "u1", email: "me@example.com" } }, error: null });
    const spy = { ticker: "SPY", return: -0.0215, z: -2.4, percentile: 0.96, n_history: 2520, n_as_extreme: 104 };
    const rows = [
      { date: "2023-12-19", status: "complete", verdict: "unusual", flags: "29", expected: "5", tests: "100",
        glance: [{ ticker: "QQQ", return: 0.01 }, spy], written_by: "code", fallback_reason: "unreachable" },
      { date: "2023-12-18", status: "stats_only", verdict: "quiet", flags: "2", expected: "5", tests: "100",
        glance: [{ ticker: "QQQ", return: 0.01 }], written_by: "code", fallback_reason: null },
      { date: "2023-12-15", status: "stats_only", verdict: "quiet", flags: "2", expected: "5", tests: "100", glance: null },
    ];
    let selected = "";
    const q = {
      select: (cols: string) => { selected = cols; return q; },
      order: () => q,
      limit: (n: number) => { expect(n).toBe(250); return Promise.resolve({ data: rows, error: null }); },
    };
    from.mockImplementation(() => q);
    const { listBriefs } = await import("@/lib/briefs");
    const out = await listBriefs();
    expect(selected.split(",")).toEqual([
      "date", "status",
      "verdict:data_pack->chance->>verdict", "flags:data_pack->chance->flags", "expected:data_pack->chance->expected",
      "tests:data_pack->chance->tests", "glance:data_pack->glance",
      "written_by:rendered->>written_by", "fallback_reason:rendered->>fallback_reason",
    ]);
    expect(out[0]).toEqual({ date: "2023-12-19", status: "complete", verdict: "unusual", flags: 29, expected: 5, tests: 100, spy, byCode: "in_place" });
    expect(out[1]).toMatchObject({ spy: null, byCode: "by_design" });
    expect(out[2]).toMatchObject({ spy: null, byCode: null });
  });

  it("with a broken setting, reads nothing and falls back to nothing", async () => {
    process.env = { ...saved, MCA_DATA_SOURCE: "supabase", NODE_ENV: "production" };
    const { listBriefs } = await import("@/lib/briefs");
    await expect(listBriefs()).rejects.toMatchObject({ name: "ConfigError" });
    expect(getClaims).not.toHaveBeenCalled();
    expect(from).not.toHaveBeenCalled();
  });
});

// ---------- Live written briefs: the row as the briefs table stores it ----------

describe("a live day's written brief", () => {
  const saved = { ...process.env };
  let selected = "";
  function serve(row: Record<string, unknown> | null) {
    const maybeSingle = vi.fn(async () => ({ data: row, error: null }));
    from.mockImplementation(() => ({
      select: (cols: string) => { selected = cols; return { eq: () => ({ maybeSingle }) }; },
    }));
  }
  // A row of the real shape: briefs.date, status, pack_hash, data_pack, rendered, validator
  // (migration 0400), written by the model, with no gists on its sources.
  async function realRow(over: { rendered?: Record<string, unknown> | null; pack_hash?: string | null } = {}) {
    const packs = (await import("@/fixtures/briefs.json")).default.briefs;
    const samples = (await import("@/fixtures/rendered-briefs.json")).default.briefs;
    const pack = packs.find((b) => b.date === "2024-10-11")!;
    const sample = samples.find((b) => b.date === "2024-10-11")!;
    const rendered = {
      ...sample.rendered, written_by: "model", fallback_reason: null,
      sources: sample.rendered.sources.map((x) => ({ ...x, gist: null })),
    };
    return {
      date: "2024-10-11", status: "validated", pack_hash: pack.pack_hash, data_pack: pack.data_pack,
      rendered: "rendered" in over ? over.rendered : rendered,
      validator: { ok: true, errors: [], warnings: [] },
      ...("pack_hash" in over ? { pack_hash: over.pack_hash } : {}),
    };
  }
  beforeEach(() => {
    vi.resetModules();
    getClaims.mockReset(); from.mockReset(); headerStore.clear();
    process.env = { ...saved, ...LIVE };
    getClaims.mockResolvedValue({ data: { claims: { sub: "u1", email: "me@example.com" } }, error: null });
  });
  afterEach(() => { process.env = { ...saved }; });

  it("is read with its pack hash and shown when it passes the checks", async () => {
    const row = await realRow();
    serve(row);
    const { getBrief } = await import("@/lib/briefs");
    const { checkWritten } = await import("@/lib/written");
    const { cardId } = await import("@/lib/describe");
    const brief = (await getBrief("2024-10-11"))!;
    expect(selected).toBe("date,status,pack_hash,data_pack,rendered,validator");
    expect(brief.pack_hash).toBe(row.pack_hash);
    expect(brief.written).toMatchObject({ date: "2024-10-11", pack_hash: row.pack_hash, validator: { ok: true } });
    const w = checkWritten(brief.written, brief.date, brief.data_pack.cards.map(cardId), brief.pack_hash);
    expect(w.state === "withheld" ? w.reasons : []).toEqual([]);
    expect(w.state).toBe("shown");
  });

  it("is no brief when the row has none yet", async () => {
    serve(await realRow({ rendered: null }));
    const { getBrief } = await import("@/lib/briefs");
    expect((await getBrief("2024-10-11"))!.written).toBeNull();
  });

  it("is withheld, with the reason, when its version is unknown or it was rendered from another pack", async () => {
    const { checkWritten } = await import("@/lib/written");
    const { cardId } = await import("@/lib/describe");
    const base = await realRow();
    for (const [row, reason] of [
      [await realRow({ rendered: { ...(base.rendered as object), version: "brief-draft/9" } }), 'its shape version "brief-draft/9" is not known'],
      [await realRow({ pack_hash: `sha256:${"0".repeat(64)}` }), "rendered.pack_hash differs from the pack's"],
    ] as const) {
      vi.resetModules();
      serve(row);
      const { getBrief } = await import("@/lib/briefs");
      const brief = (await getBrief("2024-10-11"))!;
      const w = checkWritten(brief.written, brief.date, brief.data_pack.cards.map(cardId), brief.pack_hash);
      expect(w).toMatchObject({ state: "withheld", reasons: expect.arrayContaining([reason]) });
    }
  });
});

// ---------- Step 1: asking for a code ----------

describe("asking for a code", () => {
  beforeEach(() => { vi.spyOn(console, "warn").mockImplementation(() => {}); });

  it("never creates an account", async () => {
    const { db, signInWithOtp } = client();
    const s = await requestCode(db, INITIAL, form({ email: " me@example.com ", intent: "request" }));
    expect(signInWithOtp).toHaveBeenCalledWith({ email: "me@example.com", options: { shouldCreateUser: false } });
    expect(s).toEqual({ step: "code", email: "me@example.com", notice: MSG.sent("me@example.com"), attempt: 1 });
  });

  it("checks the address shape before calling Supabase", async () => {
    const { db, signInWithOtp } = client();
    const s = await requestCode(db, INITIAL, form({ email: "me.example.com", intent: "request" }));
    expect(signInWithOtp).not.toHaveBeenCalled();
    expect(s).toMatchObject({ step: "email", error: MSG.emailFormat, email: "me.example.com" });
  });

  it.each([
    ["no account, sign-ups off for OTP", { code: "otp_disabled", status: 422 }],
    ["sign-ups disabled", { code: "signup_disabled", status: 422 }],
    ["user not found", { code: "user_not_found", status: 404 }],
    ["the per-address email limit, which only known addresses hit", { code: "over_email_send_rate_limit", status: 429 }],
    ["an address the default mailer will not send to", { code: "email_address_not_authorized", status: 400 }],
    ["a failed send", { code: "unexpected_failure", status: 500 }],
  ])("reads exactly like success for %s, so no address is revealed", async (_name, error) => {
    const ok = await requestCode(client().db, INITIAL, form({ email: "me@example.com", intent: "request" }));
    const s = await requestCode(client({ otp: { error } }).db, INITIAL, form({ email: "me@example.com", intent: "request" }));
    expect(s).toEqual(ok);
  });

  it("says plainly when this connection has made too many requests", async () => {
    const { db } = client({ otp: { error: { code: "over_request_rate_limit", status: 429 } } });
    const s = await requestCode(db, INITIAL, form({ email: "me@example.com", intent: "request" }));
    expect(s).toMatchObject({ step: "email", error: MSG.tooManyRequests });
  });

  it("says plainly when Supabase cannot be reached", async () => {
    const { db } = client({ otp: { error: { name: "AuthRetryableFetchError", status: 0 } } });
    const s = await requestCode(db, INITIAL, form({ email: "me@example.com", intent: "request" }));
    expect(s).toMatchObject({ step: "email", error: MSG.unavailable });
  });

  it("a new code stays on the code step and says to use the newest", async () => {
    const s = await requestCode(client().db, codeStep, form({ email: "me@example.com", intent: "resend" }));
    expect(s).toEqual({ step: "code", email: "me@example.com", notice: MSG.resent("me@example.com"), attempt: 2 });
  });

  it("logs the reason for the owner, never the address", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    await requestCode(client({ otp: { error: { code: "otp_disabled", status: 422 } } }).db, INITIAL, form({ email: "me@example.com" }));
    expect(warn).toHaveBeenCalledWith("[sign-in] request: otp_disabled (422)");
    expect(JSON.stringify(warn.mock.calls)).not.toContain("me@example.com");
  });
});

// ---------- Step 2: entering the code ----------

describe("entering the code", () => {
  beforeEach(() => { vi.spyOn(console, "warn").mockImplementation(() => {}); });

  it("signs in and returns to the page asked for", async () => {
    const { db, verifyOtp } = client();
    const r = await verifyCode(db, codeStep, form({ email: "me@example.com", code: "123 456", next: "/days/2024-07-16" }));
    expect(verifyOtp).toHaveBeenCalledWith({ email: "me@example.com", token: "123456", type: "email" });
    expect(r).toEqual({ ok: true, next: "/days/2024-07-16" });
  });

  it("never returns to another site", async () => {
    const r = await verifyCode(client().db, codeStep, form({ email: "me@example.com", code: "123456", next: "//evil.example" }));
    expect(r).toEqual({ ok: true, next: "/days" });
  });

  it.each(["12345", "1234567", "abcdef", ""])("asks for six digits when given %j, without calling Supabase", async (code) => {
    const { db, verifyOtp } = client();
    const r = await verifyCode(db, codeStep, form({ email: "me@example.com", code }));
    expect(verifyOtp).not.toHaveBeenCalled();
    expect(r).toMatchObject({ ok: false, state: { step: "code", error: MSG.codeFormat } });
  });

  it("says the code is wrong or expired, keeping the notice", async () => {
    const { db } = client({ verify: { data: null, error: { code: "otp_expired", status: 403 } } });
    const r = await verifyCode(db, codeStep, form({ email: "me@example.com", code: "000000" }));
    expect(r).toEqual({ ok: false, state: { ...codeStep, error: MSG.wrongOrExpired, attempt: 2 } });
  });

  it("says when there have been too many tries", async () => {
    const { db } = client({ verify: { data: null, error: { code: "over_request_rate_limit", status: 429 } } });
    const r = await verifyCode(db, codeStep, form({ email: "me@example.com", code: "000000" }));
    expect(r).toMatchObject({ ok: false, state: { error: MSG.tooManyTries } });
  });

  it("says when Supabase is down", async () => {
    const { db } = client({ verify: { data: null, error: { status: 503, name: "AuthRetryableFetchError" } } });
    const r = await verifyCode(db, codeStep, form({ email: "me@example.com", code: "000000" }));
    expect(r).toMatchObject({ ok: false, state: { error: MSG.unavailable } });
  });

  it("an address with no account gets the same answer as a wrong code", async () => {
    // Supabase answers otp_expired for both; the page must not differ either.
    const known = await verifyCode(client({ verify: { data: null, error: { code: "otp_expired", status: 403 } } }).db, codeStep, form({ email: "me@example.com", code: "111111" }));
    const unknown = await verifyCode(client({ verify: { data: null, error: { code: "otp_expired", status: 403 } } }).db, codeStep, form({ email: "me@example.com", code: "111111" }));
    expect(unknown).toEqual(known);
  });

  it("reads six digits however they were pasted", () => {
    expect(normaliseCode(" 123-456 ")).toBe("123456");
    expect(normaliseCode("123 4567")).toBeNull();
  });
});

// ---------- The form, as drawn ----------

describe("the sign-in form", () => {
  it("email step: a labelled email field, autocomplete, and one clear action", () => {
    const html = renderToStaticMarkup(<SignInFields state={INITIAL} />);
    expect(html).toContain('<label for="email">Email address</label>');
    expect(html).toMatch(/<input[^>]*id="email"[^>]*type="email"[^>]*autoComplete="email"/);
    expect(html).toContain("Email me a code");
    expect(html).not.toContain('role="alert"');
    expect(html).not.toContain("aria-invalid");
  });

  it("email step error: announced, tied to the field, field marked invalid", () => {
    const html = renderToStaticMarkup(<SignInFields state={{ ...INITIAL, error: MSG.emailFormat, attempt: 1 }} />);
    expect(html).toMatch(/<p id="email-error"[^>]*role="alert"[^>]*>Enter your email address/);
    expect(html).toMatch(/<input[^>]*aria-invalid="true"[^>]*aria-describedby="email-error"/);
  });

  it("code step: numeric keyboard, one-time-code autofill, the email carried along", () => {
    const html = renderToStaticMarkup(<SignInFields state={codeStep} next="/days/2024-07-16" />);
    expect(html).toContain('<label for="code">Six-digit code</label>');
    expect(html).toMatch(/<input[^>]*id="code"[^>]*inputMode="numeric"[^>]*autoComplete="one-time-code"/);
    expect(html).toContain('<input type="hidden" name="email" value="me@example.com"/>');
    expect(html).toContain('<input type="hidden" name="next" value="/days/2024-07-16"/>');
    expect(html).toMatch(/role="status"[^>]*>If me@example.com has an account/);
    expect(html).toContain("Send a new code");
    expect(html).toContain("Use a different email");
  });

  it("code step error: announced and tied to the field", () => {
    const html = renderToStaticMarkup(<SignInFields state={{ ...codeStep, error: MSG.wrongOrExpired }} />);
    expect(html).toMatch(/<p id="code-error"[^>]*role="alert"[^>]*>That code is wrong or has expired/);
    expect(html).toMatch(/aria-invalid="true"[^>]*aria-describedby="code-error code-hint"/);
  });

  it.each([MSG.tooManyRequests, MSG.unavailable])("a service error on the email step is announced, but the address is not marked wrong: %s", (error) => {
    const html = renderToStaticMarkup(<SignInFields state={{ ...INITIAL, email: "me@example.com", error, attempt: 1 }} />);
    expect(html).toMatch(/<p id="email-error"[^>]*role="alert"/);
    expect(html).toMatch(/<input[^>]*aria-describedby="email-error"/);
    expect(html).not.toContain("aria-invalid");
  });

  it.each([MSG.tooManyTries, MSG.tooManyRequests, MSG.unavailable])("a service error on the code step is announced, but the code is not marked wrong: %s", (error) => {
    const html = renderToStaticMarkup(<SignInFields state={{ ...codeStep, error }} />);
    expect(html).toMatch(/<p id="code-error"[^>]*role="alert"/);
    expect(html).toMatch(/aria-describedby="code-error code-hint"/);
    expect(html).not.toContain("aria-invalid");
  });

  it("after signing out, says so once", () => {
    expect(renderToStaticMarkup(<SignInFields state={INITIAL} signedOut />)).toContain(MSG.signedOut);
    expect(renderToStaticMarkup(<SignInFields state={{ ...INITIAL, attempt: 1 }} signedOut />)).not.toContain(MSG.signedOut);
  });

  it("while waiting, the button says what is happening", () => {
    expect(renderToStaticMarkup(<SignInFields state={INITIAL} pending />)).toContain("Sending…");
    expect(renderToStaticMarkup(<SignInFields state={codeStep} pending />)).toContain("Checking…");
  });
});
