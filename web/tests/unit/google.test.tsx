import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { googleOrigin } from "@/lib/config";
import { CALLBACK_PATH, GOOGLE_FAILED, NEXT_COOKIE } from "@/lib/auth-shared";
import { INITIAL } from "@/lib/sign-in";
import { GOOGLE_FORM, SignInFields } from "@/components/SignInForm";

// ---------- Mocks: Next's request APIs and the Supabase client ----------

vi.mock("server-only", () => ({}));
const jar = new Map<string, string>();
const setCookie = vi.fn((name: string, value: string) => { jar.set(name, value); });
const deleteCookie = vi.fn((o: { name: string }) => { jar.delete(o.name); });
const headerStore = new Map<string, string>();
vi.mock("next/headers", () => ({
  headers: async () => ({ get: (k: string) => headerStore.get(k) ?? null }),
  cookies: async () => ({
    getAll: () => [...jar].map(([name, value]) => ({ name, value })),
    get: (k: string) => (jar.has(k) ? { name: k, value: jar.get(k)! } : undefined),
    set: setCookie,
    delete: deleteCookie,
  }),
}));
class Redirect extends Error {
  constructor(public to: string) { super(`redirect ${to}`); }
}
vi.mock("next/navigation", () => ({
  redirect: (to: string) => { throw new Redirect(to); },
  notFound: () => { throw new Error("not found"); },
}));
const getClaims = vi.fn();
const rpc = vi.fn();
const signInWithOAuth = vi.fn();
const exchangeCodeForSession = vi.fn();
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({ auth: { getClaims, signInWithOAuth, exchangeCodeForSession }, rpc }),
  createStatelessClient: () => ({}),
}));

const LIVE = { MCA_DATA_SOURCE: "supabase", SUPABASE_URL: "https://abc.supabase.co", SUPABASE_PUBLISHABLE_KEY: "sb_publishable_x" };
/** Live, with Google sign-in switched on. */
const ON = { ...LIVE, GOOGLE_SIGN_IN: "on" };
const saved = { ...process.env };
beforeEach(() => {
  vi.resetModules();
  for (const f of [getClaims, rpc, signInWithOAuth, exchangeCodeForSession, setCookie, deleteCookie]) f.mockClear();
  getClaims.mockReset(); rpc.mockReset(); signInWithOAuth.mockReset(); exchangeCodeForSession.mockReset();
  jar.clear();
  headerStore.clear();
});
afterEach(() => { process.env = { ...saved }; });

const form = (fields: Record<string, string>) => {
  const f = new FormData();
  for (const [k, v] of Object.entries(fields)) f.set(k, v);
  return f;
};

// ---------- Where Google sends the reader back to ----------

describe("Google sign-in's return address (googleOrigin)", () => {
  it("is SITE_URL's origin, in production or with no Vercel setting at all", () => {
    expect(googleOrigin({ ...ON, SITE_URL: "https://mca.example.com" })).toBe("https://mca.example.com");
    expect(googleOrigin({ ...ON, SITE_URL: "https://mca.example.com/days?x=1#y", VERCEL_ENV: "production" })).toBe("https://mca.example.com");
    expect(googleOrigin({ ...ON, SITE_URL: "http://localhost:3000" })).toBe("http://localhost:3000");
    expect(googleOrigin({ ...ON, SITE_URL: "http://127.0.0.1:3101/" })).toBe("http://127.0.0.1:3101");
  });

  it("is off on previews, without SITE_URL, with an unsafe one, and on the synthetic copy", () => {
    expect(googleOrigin({ ...ON, SITE_URL: "https://mca.example.com", VERCEL_ENV: "preview" })).toBeNull();
    expect(googleOrigin({ ...ON, SITE_URL: "https://mca.example.com", VERCEL_ENV: "development" })).toBeNull();
    expect(googleOrigin({ ...ON })).toBeNull();
    expect(googleOrigin({ ...ON, SITE_URL: "  " })).toBeNull();
    expect(googleOrigin({ ...ON, SITE_URL: "mca.example.com" })).toBeNull();
    expect(googleOrigin({ ...ON, SITE_URL: "http://mca.example.com" })).toBeNull();
    expect(googleOrigin({ ...ON, SITE_URL: "javascript:alert(1)" })).toBeNull();
    expect(googleOrigin({ ...ON, SITE_URL: "https://user:pw@mca.example.com" })).toBeNull();
    expect(googleOrigin({ GOOGLE_SIGN_IN: "on", MCA_DATA_SOURCE: "fixtures", SITE_URL: "https://mca.example.com" })).toBeNull();
    // A broken data setting is a configuration error elsewhere; here it means no Google.
    expect(googleOrigin({ GOOGLE_SIGN_IN: "on", MCA_DATA_SOURCE: "supabase", SITE_URL: "https://mca.example.com" })).toBeNull();
  });

  it("is off unless GOOGLE_SIGN_IN is on, however well the rest is set", () => {
    const site = { ...LIVE, SITE_URL: "https://mca.example.com", VERCEL_ENV: "production" };
    expect(googleOrigin(site)).toBeNull();
    for (const v of ["", "off", "true", "1", "yes", "on please"]) expect(googleOrigin({ ...site, GOOGLE_SIGN_IN: v }), v).toBeNull();
    // Letter case and spaces around it don't matter, as for the tutor's CHAT.
    for (const v of ["on", "On", " ON "]) expect(googleOrigin({ ...site, GOOGLE_SIGN_IN: v }), v).toBe("https://mca.example.com");
  });
});

describe("with GOOGLE_SIGN_IN not on, everything Google is off together", () => {
  const code = { nextUrl: new URL(`https://mca.example.com${CALLBACK_PATH}?code=abc`) } as never;
  /** What the sign-in page hands its form: a Google action, or nothing. */
  const offered = async () => {
    vi.resetModules();
    getClaims.mockResolvedValue({ data: null, error: null });
    const { default: Page } = await import("@/app/sign-in/page");
    return ((await Page({ searchParams: Promise.resolve({}) } as never)) as { props: { google?: unknown } }).props.google;
  };

  it("no button, no trip to Google, no code traded", async () => {
    process.env = { ...saved, ...LIVE, SITE_URL: "https://mca.example.com" };
    expect(await offered()).toBeUndefined();
    const { googleAction } = await import("@/app/sign-in/actions");
    await expect(googleAction(form({}))).rejects.toMatchObject({ to: "/sign-in" });
    expect(signInWithOAuth).not.toHaveBeenCalled();
    const { GET } = await import("@/app/auth/callback/route");
    await expect(GET(code)).rejects.toMatchObject({ to: "/sign-in?google=failed" });
    expect(exchangeCodeForSession).not.toHaveBeenCalled();

    process.env = { ...saved, ...ON, SITE_URL: "https://mca.example.com" };
    expect(await offered(), "and with it on, the button is back").toBeTypeOf("function");
  });
});

// ---------- Access: my_access() ----------

describe("access, from the database's my_access()", () => {
  const live = () => {
    process.env = { ...saved, ...LIVE };
    getClaims.mockResolvedValue({ data: { claims: { sub: "u1", email: "me@example.com" } }, error: null });
  };

  it("reads only the three words; anything else, or an error, is unknown", async () => {
    const { accessOf } = await import("@/lib/auth");
    expect(accessOf({ data: "owner", error: null })).toBe("owner");
    expect(accessOf({ data: "reader", error: null })).toBe("reader");
    expect(accessOf({ data: "none", error: null })).toBe("none");
    expect(accessOf({ data: "Owner", error: null })).toBe("unknown");
    expect(accessOf({ data: ["owner"], error: null })).toBe("unknown");
    expect(accessOf({ data: null, error: null })).toBe("unknown");
    expect(accessOf({ data: "owner", error: { message: "x" } })).toBe("unknown");
  });

  it("lets the owner and an invited reader through", async () => {
    live();
    rpc.mockResolvedValue({ data: "reader", error: null });
    const { requireReader, isInvitedReader } = await import("@/lib/auth");
    const r = await requireReader();
    expect(r).toEqual({ kind: "user", email: "me@example.com", access: "reader", guest: false });
    expect(isInvitedReader(r)).toBe(true);
    expect(rpc).toHaveBeenCalledWith("my_access");
  });

  it.each([
    ["an account that isn't invited", () => rpc.mockResolvedValue({ data: "none", error: null })],
    ["a check that failed", () => rpc.mockResolvedValue({ data: null, error: { message: "function my_access() does not exist" } })],
    ["a check that threw", () => rpc.mockRejectedValue(new Error("fetch failed"))],
  ])("sends %s to /not-invited, never to the data", async (_name, arrange) => {
    live();
    arrange();
    headerStore.set("x-mca-path", "/days/2024-07-16");
    const { requireReader } = await import("@/lib/auth");
    await expect(requireReader()).rejects.toMatchObject({ to: "/not-invited" });
  });

  it("doesn't ask for access when nobody is signed in", async () => {
    process.env = { ...saved, ...LIVE };
    getClaims.mockResolvedValue({ data: null, error: null });
    const { requireReader } = await import("@/lib/auth");
    await expect(requireReader()).rejects.toMatchObject({ to: "/sign-in" });
    expect(rpc).not.toHaveBeenCalled();
  });
});

// ---------- Continue with Google ----------

describe("“Continue with Google” (googleAction)", () => {
  it("asks for Google with PKCE, returning to SITE_URL's callback only, and keeps the way back in a short cookie", async () => {
    process.env = { ...saved, ...ON, SITE_URL: "https://mca.example.com" };
    signInWithOAuth.mockResolvedValue({ data: { url: "https://abc.supabase.co/auth/v1/authorize?provider=google" }, error: null });
    headerStore.set("host", "evil.example");
    headerStore.set("x-forwarded-host", "evil.example");
    const { googleAction } = await import("@/app/sign-in/actions");
    await expect(googleAction(form({ next: "/days/2024-07-16" }))).rejects.toMatchObject({
      to: "https://abc.supabase.co/auth/v1/authorize?provider=google",
    });
    expect(signInWithOAuth).toHaveBeenCalledWith({
      provider: "google",
      options: { redirectTo: `https://mca.example.com${CALLBACK_PATH}`, queryParams: { prompt: "select_account" } },
    });
    expect(setCookie).toHaveBeenCalledWith(NEXT_COOKIE, "/days/2024-07-16", {
      httpOnly: true, sameSite: "lax", secure: true, path: CALLBACK_PATH, maxAge: 600,
    });
  });

  it("keeps only a safe way back", async () => {
    process.env = { ...saved, ...ON, SITE_URL: "https://mca.example.com" };
    signInWithOAuth.mockResolvedValue({ data: { url: "https://abc.supabase.co/auth/v1/authorize" }, error: null });
    const { googleAction } = await import("@/app/sign-in/actions");
    await expect(googleAction(form({ next: "//evil.example" }))).rejects.toBeInstanceOf(Redirect);
    expect(jar.get(NEXT_COOKIE)).toBe("/days");
  });

  it("is off on a preview, and says so on the sign-in page when Supabase refuses", async () => {
    process.env = { ...saved, ...ON, SITE_URL: "https://mca.example.com", VERCEL_ENV: "preview" };
    let { googleAction } = await import("@/app/sign-in/actions");
    await expect(googleAction(form({}))).rejects.toMatchObject({ to: "/sign-in" });
    expect(signInWithOAuth).not.toHaveBeenCalled();

    vi.resetModules();
    process.env = { ...saved, ...ON, SITE_URL: "https://mca.example.com" };
    signInWithOAuth.mockResolvedValue({ data: { url: null }, error: { code: "provider_disabled", status: 400 } });
    ({ googleAction } = await import("@/app/sign-in/actions"));
    vi.spyOn(console, "warn").mockImplementation(() => {});
    await expect(googleAction(form({}))).rejects.toMatchObject({ to: "/sign-in?google=failed" });
    expect(setCookie).not.toHaveBeenCalled();
  });
});

// ---------- The callback ----------

describe("the Google callback (/auth/callback)", () => {
  const request = (query: string) => ({ nextUrl: new URL(`https://mca.example.com${CALLBACK_PATH}${query}`) }) as never;
  beforeEach(() => { process.env = { ...saved, ...ON, SITE_URL: "https://mca.example.com" }; });

  it("trades the code for a session and goes back where the reader was, deleting the cookie", async () => {
    jar.set(NEXT_COOKIE, "/days/2024-07-16");
    exchangeCodeForSession.mockResolvedValue({ data: { session: {} }, error: null });
    const { GET } = await import("@/app/auth/callback/route");
    await expect(GET(request("?code=abc"))).rejects.toMatchObject({ to: "/days/2024-07-16" });
    expect(exchangeCodeForSession).toHaveBeenCalledWith("abc");
    expect(deleteCookie).toHaveBeenCalledWith({ name: NEXT_COOKIE, path: CALLBACK_PATH });
  });

  it("goes to /days when the saved way back is missing or unsafe", async () => {
    exchangeCodeForSession.mockResolvedValue({ data: { session: {} }, error: null });
    jar.set(NEXT_COOKIE, "https://evil.example/");
    const { GET } = await import("@/app/auth/callback/route");
    await expect(GET(request("?code=abc"))).rejects.toMatchObject({ to: "/days" });
    await expect(GET(request("?code=abc"))).rejects.toMatchObject({ to: "/days" });
  });

  it("sends every failure to the sign-in page with one fixed message, showing nothing from the query", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const { GET } = await import("@/app/auth/callback/route");
    await expect(GET(request("?error=access_denied&error_description=%3Cb%3Ehi%3C%2Fb%3E"))).rejects.toMatchObject({ to: "/sign-in?google=failed" });
    expect(exchangeCodeForSession).not.toHaveBeenCalled();
    exchangeCodeForSession.mockResolvedValue({ data: { session: null }, error: { code: "bad_code_verifier", status: 400 } });
    await expect(GET(request("?code=stolen"))).rejects.toMatchObject({ to: "/sign-in?google=failed" });
  });

  it("is off where Google sign-in is off", async () => {
    process.env = { ...saved, ...ON, SITE_URL: "https://mca.example.com", VERCEL_ENV: "preview" };
    const { GET } = await import("@/app/auth/callback/route");
    await expect(GET(request("?code=abc"))).rejects.toMatchObject({ to: "/sign-in?google=failed" });
    expect(exchangeCodeForSession).not.toHaveBeenCalled();
  });
});

// ---------- The sign-in form ----------

describe("the sign-in form with Google on", () => {
  it("puts “Continue with Google” first, submitting its own form, so Enter in the email field still asks for a code", () => {
    const html = renderToStaticMarkup(<SignInFields state={INITIAL} google />);
    expect(html).toContain(`<button type="submit" form="${GOOGLE_FORM}" class="button button--google" data-testid="google-sign-in">`);
    expect(html).toContain("Continue with Google");
    expect(html.indexOf("google-sign-in")).toBeLessThan(html.indexOf('id="email"'));
    // The email step's own button has no form attribute: it is the form's default.
    const request = html.match(/<button[^>]*value="request"[^>]*>/)?.[0];
    expect(request).toBeDefined();
    expect(request).not.toContain("form=");
  });

  it("without Google, is the email form as before", () => {
    const html = renderToStaticMarkup(<SignInFields state={INITIAL} />);
    expect(html).not.toContain("google");
    expect(html).toContain("We’ll email you a six-digit code");
  });

  it("says when Google sign-in came back without a session, in fixed words", () => {
    const html = renderToStaticMarkup(<SignInFields state={INITIAL} google googleFailed />);
    expect(html).toContain('data-testid="google-failed"');
    expect(html).toContain(GOOGLE_FAILED);
  });

  it("doesn't offer Google on the code step", () => {
    const html = renderToStaticMarkup(
      <SignInFields state={{ step: "code", email: "a@b.co", notice: "sent", attempt: 1 }} google />,
    );
    expect(html).not.toContain("google-sign-in");
  });
});
