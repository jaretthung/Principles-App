import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { guestEmail, isGuestEmail } from "@/lib/config";
import { GUEST_INITIAL, GUEST_MSG, GUEST_PASSWORD_MAX, guestSignIn, isGuestFieldError, type PasswordClient } from "@/lib/guest";
import { INITIAL, MSG } from "@/lib/sign-in";
import { GuestFields, SignInFields } from "@/components/SignInForm";
import { AccountLine } from "@/components/AccountLine";

// Guest sign-in: one shared account, opened with a password; the address is the server's, never the form's, and
// never printed on a page.

// ---------- Mocks: Next's request APIs and the Supabase client ----------

vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({
  headers: async () => ({ get: () => null }),
  cookies: async () => ({ getAll: () => [], set: () => {} }),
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
const signInWithPassword = vi.fn();
const signOut = vi.fn();
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({ auth: { getClaims, signInWithPassword, signOut }, rpc }),
  createStatelessClient: () => ({}),
}));

const LIVE = { MCA_DATA_SOURCE: "supabase", SUPABASE_URL: "https://abc.supabase.co", SUPABASE_PUBLISHABLE_KEY: "sb_publishable_x" };
const GUEST = "guest@example.com";
const saved = { ...process.env };
beforeEach(() => {
  vi.resetModules();
  for (const f of [getClaims, rpc, signInWithPassword, signOut]) f.mockReset();
  rpc.mockResolvedValue({ data: "reader", error: null });
});
afterEach(() => { process.env = { ...saved }; vi.restoreAllMocks(); });

const form = (fields: Record<string, string>) => {
  const f = new FormData();
  for (const [k, v] of Object.entries(fields)) f.set(k, v);
  return f;
};
const session = { data: { session: { access_token: "t" } }, error: null };
function client(result: unknown = session) {
  const call = vi.fn(async () => result as never);
  return { db: { auth: { signInWithPassword: call } } as unknown as PasswordClient, call };
}

// ---------- The setting ----------

describe("the guest account's address (guestEmail)", () => {
  it("is GUEST_EMAIL, live only", () => {
    expect(guestEmail({ ...LIVE, GUEST_EMAIL: GUEST })).toBe(GUEST);
    expect(guestEmail({ ...LIVE, GUEST_EMAIL: `  ${GUEST} ` })).toBe(GUEST);
  });
  it("is off when unset, malformed, on the synthetic copy, or with a broken setting", () => {
    expect(guestEmail({ ...LIVE })).toBeNull();
    expect(guestEmail({ ...LIVE, GUEST_EMAIL: "" })).toBeNull();
    expect(guestEmail({ ...LIVE, GUEST_EMAIL: "guest" })).toBeNull();
    expect(guestEmail({ ...LIVE, GUEST_EMAIL: "guest@example" })).toBeNull();
    expect(guestEmail({ ...LIVE, GUEST_EMAIL: "a b@example.com" })).toBeNull();
    expect(guestEmail({ MCA_DATA_SOURCE: "fixtures", GUEST_EMAIL: GUEST })).toBeNull();
    expect(guestEmail({ MCA_DATA_SOURCE: "supabase", GUEST_EMAIL: GUEST })).toBeNull();
  });
  it("matches a signed-in address however it is cased or spaced, and nothing when off", () => {
    expect(isGuestEmail("Guest@Example.com ", GUEST)).toBe(true);
    expect(isGuestEmail("guest@example.org", GUEST)).toBe(false);
    expect(isGuestEmail(null, GUEST)).toBe(false);
    expect(isGuestEmail(GUEST, null)).toBe(false);
  });
});

// ---------- Signing in (lib/guest.ts) ----------

describe("signing in as the guest", () => {
  it("signs in the server's address with the password as typed, and returns to the page asked for", async () => {
    const { db, call } = client();
    const r = await guestSignIn(db, GUEST, GUEST_INITIAL, form({ password: "  open sesame ", next: "/days/2024-07-16" }));
    expect(r).toEqual({ ok: true, next: "/days/2024-07-16" });
    expect(call).toHaveBeenCalledWith({ email: GUEST, password: "  open sesame " });
  });

  it("never signs in an address from the form", async () => {
    const { db, call } = client();
    await guestSignIn(db, GUEST, GUEST_INITIAL, form({ password: "pw", email: "owner@example.com" }));
    expect(call).toHaveBeenCalledWith({ email: GUEST, password: "pw" });
  });

  it("never returns to another site", async () => {
    for (const next of ["//evil.example", "https://evil.example", "/\\evil.example", "/sign-in"]) {
      const { db } = client();
      expect(await guestSignIn(db, GUEST, GUEST_INITIAL, form({ password: "pw", next }))).toEqual({ ok: true, next: "/days" });
    }
  });

  it("asks for the password when none was typed, without calling Supabase", async () => {
    const { db, call } = client();
    expect(await guestSignIn(db, GUEST, GUEST_INITIAL, form({}))).toEqual({ ok: false, state: { error: GUEST_MSG.empty, attempt: 1 } });
    expect(await guestSignIn(db, GUEST, { attempt: 1 }, form({ password: "" }))).toEqual({ ok: false, state: { error: GUEST_MSG.empty, attempt: 2 } });
    expect(call).not.toHaveBeenCalled();
  });

  it("takes up to 200 characters, counted as typed; a longer one is wrong, without calling Supabase", async () => {
    const { db, call } = client();
    expect(await guestSignIn(db, GUEST, GUEST_INITIAL, form({ password: "é".repeat(GUEST_PASSWORD_MAX) }))).toMatchObject({ ok: true });
    expect(await guestSignIn(db, GUEST, GUEST_INITIAL, form({ password: "😀".repeat(GUEST_PASSWORD_MAX) }))).toMatchObject({ ok: true });
    expect(call).toHaveBeenCalledTimes(2);
    expect(await guestSignIn(db, GUEST, GUEST_INITIAL, form({ password: "x".repeat(GUEST_PASSWORD_MAX + 1) })))
      .toEqual({ ok: false, state: { error: GUEST_MSG.wrong, attempt: 1 } });
    expect(call).toHaveBeenCalledTimes(2);
  });

  it.each([
    ["a wrong password", { code: "invalid_credentials", status: 400 }, GUEST_MSG.wrong],
    ["too many requests", { code: "over_request_rate_limit", status: 429 }, MSG.tooManyRequests],
    ["a 429 with no code", { status: 429 }, MSG.tooManyRequests],
    ["Supabase failing", { code: "unexpected_failure", status: 500 }, MSG.unavailable],
    ["Supabase out of reach", { name: "AuthRetryableFetchError", status: 0 }, MSG.unavailable],
    ["an account not set up as expected", { code: "email_not_confirmed", status: 400 }, MSG.unavailable],
  ])("says plainly what went wrong, never in Supabase's words: %s", async (_name, error, message) => {
    const { db } = client({ data: null, error: { ...error, message: "Supabase's own words" } });
    expect(await guestSignIn(db, GUEST, { attempt: 3 }, form({ password: "pw" }))).toEqual({ ok: false, state: { error: message, attempt: 4 } });
  });

  it("no session, or a request that threw, is sign-in not working, never a wrong password", async () => {
    expect(await guestSignIn(client({ data: { session: null }, error: null }).db, GUEST, GUEST_INITIAL, form({ password: "pw" })))
      .toEqual({ ok: false, state: { error: MSG.unavailable, attempt: 1 } });
    const db = { auth: { signInWithPassword: async () => { throw new Error("fetch failed"); } } } as unknown as PasswordClient;
    expect(await guestSignIn(db, GUEST, GUEST_INITIAL, form({ password: "pw" }))).toEqual({ ok: false, state: { error: MSG.unavailable, attempt: 1 } });
  });

  it("only what was typed marks the field invalid", () => {
    expect(isGuestFieldError(GUEST_MSG.empty)).toBe(true);
    expect(isGuestFieldError(GUEST_MSG.wrong)).toBe(true);
    expect(isGuestFieldError(MSG.tooManyRequests)).toBe(false);
    expect(isGuestFieldError(MSG.unavailable)).toBe(false);
    expect(isGuestFieldError(undefined)).toBe(false);
  });

  it("logs the reason for the owner: code and status, never the password or the address", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    await guestSignIn(client({ data: null, error: { code: "invalid_credentials", status: 400, message: `bad ${GUEST}` } }).db,
      GUEST, GUEST_INITIAL, form({ password: "hunter2-secret" }));
    const thrower = { auth: { signInWithPassword: async () => { throw new Error(`fetch failed for ${GUEST}`); } } } as unknown as PasswordClient;
    await guestSignIn(thrower, GUEST, GUEST_INITIAL, form({ password: "hunter2-secret" }));
    const logged = warn.mock.calls.map((c) => c.join(" ")).join("\n");
    expect(logged).toContain("[sign-in] guest: invalid_credentials (400)");
    expect(logged).toContain("[sign-in] guest: network (no status)");
    expect(logged).not.toContain("hunter2");
    expect(logged).not.toContain(GUEST);
  });
});

// ---------- The server action ----------

describe("the guest action", () => {
  it("refuses with one plain line, never calling Supabase or falling back to any address, when no guest account is set up", async () => {
    const envs = [{ ...LIVE }, { ...LIVE, GUEST_EMAIL: "not an address" }, { MCA_DATA_SOURCE: "fixtures", GUEST_EMAIL: GUEST },
      { MCA_DATA_SOURCE: "supabase", GUEST_EMAIL: GUEST }];
    for (const env of envs) {
      process.env = { ...saved, ...env };
      vi.resetModules();
      const { guestAction } = await import("@/app/sign-in/actions");
      expect(await guestAction({ attempt: 2 }, form({ password: "pw", email: "owner@example.com" }))).toEqual({ error: GUEST_MSG.off, attempt: 3 });
    }
    expect(signInWithPassword).not.toHaveBeenCalled();
    expect(isGuestFieldError(GUEST_MSG.off)).toBe(false);
  });

  it("signs in the configured address with the cookie client and goes where it was asked", async () => {
    process.env = { ...saved, ...LIVE, GUEST_EMAIL: GUEST };
    signInWithPassword.mockResolvedValue(session);
    const { guestAction } = await import("@/app/sign-in/actions");
    await expect(guestAction(GUEST_INITIAL, form({ password: "pw", email: "owner@example.com", next: "/calls" })))
      .rejects.toMatchObject({ to: "/calls" });
    expect(signInWithPassword).toHaveBeenCalledWith({ email: GUEST, password: "pw" });
  });

  it("stays on the page with the message when the password is wrong", async () => {
    process.env = { ...saved, ...LIVE, GUEST_EMAIL: GUEST };
    signInWithPassword.mockResolvedValue({ data: null, error: { code: "invalid_credentials", status: 400 } });
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const { guestAction } = await import("@/app/sign-in/actions");
    expect(await guestAction(GUEST_INITIAL, form({ password: "pw" }))).toEqual({ error: GUEST_MSG.wrong, attempt: 1 });
  });

  it("signing out ends this browser's session only, so other guests stay signed in", async () => {
    process.env = { ...saved, ...LIVE, GUEST_EMAIL: GUEST };
    const { signOutAction } = await import("@/app/sign-in/actions");
    await expect(signOutAction()).rejects.toMatchObject({ to: "/sign-in?signed_out=1" });
    expect(signOut).toHaveBeenCalledWith({ scope: "local" });
  });
});

// ---------- Who is signed in ----------

describe("the guest, once signed in", () => {
  const signedIn = (email: string) => getClaims.mockResolvedValue({ data: { claims: { sub: "g1", email } }, error: null });

  it("is marked as the guest, with no address kept, decided from the verified claims", async () => {
    process.env = { ...saved, ...LIVE, GUEST_EMAIL: GUEST };
    signedIn("Guest@Example.com");
    const { currentReader, isInvitedReader } = await import("@/lib/auth");
    const r = await currentReader();
    expect(r).toEqual({ kind: "user", email: null, access: "reader", guest: true });
    // An invited reader in every other way: reads everything, records nothing.
    expect(isInvitedReader(r)).toBe(true);
  });

  it("any other account keeps its address and is not the guest; so is the guest's address when guest sign-in is off", async () => {
    process.env = { ...saved, ...LIVE, GUEST_EMAIL: GUEST };
    signedIn("me@example.com");
    let { currentReader } = await import("@/lib/auth");
    expect(await currentReader()).toEqual({ kind: "user", email: "me@example.com", access: "reader", guest: false });
    vi.resetModules();
    process.env = { ...saved, ...LIVE };
    signedIn(GUEST);
    ({ currentReader } = await import("@/lib/auth"));
    expect(await currentReader()).toEqual({ kind: "user", email: GUEST, access: "reader", guest: false });
  });

  it("the header says Guest, at every width, and never the address", () => {
    const html = renderToStaticMarkup(
      <AccountLine user={{ kind: "user", email: null, access: "reader", guest: true }} signOut={async () => {}} />,
    );
    expect(html).toContain('<span class="account__who">Signed in as</span>');
    expect(html).toContain('<span class="account__role" data-testid="guest-badge">Guest</span>');
    expect(html).not.toContain("reader-badge");
    expect(html).not.toContain("title=");
    expect(html).not.toContain("@");
  });

  it("an invited reader's header is as before", () => {
    const html = renderToStaticMarkup(
      <AccountLine user={{ kind: "user", email: "me@example.com", access: "reader", guest: false }} signOut={async () => {}} />,
    );
    expect(html).toContain('title="me@example.com"');
    expect(html).toContain('<span class="account__as">Signed in as </span><span class="account__email">me@example.com</span>');
    expect(html).toContain("Invited reader");
    expect(html).not.toContain("guest-badge");
  });

  it("a guest account left off the invite list is told guest access is off, without its address", async () => {
    process.env = { ...saved, ...LIVE, GUEST_EMAIL: GUEST };
    signedIn(GUEST);
    rpc.mockResolvedValue({ data: "none", error: null });
    const { default: NotInvitedPage } = await import("@/app/not-invited/page");
    const html = renderToStaticMarkup(await NotInvitedPage());
    expect(html).toContain("You’re signed in as a guest, but guest access isn’t switched on. Tell the person who gave you the password.");
    expect(html).not.toContain("invited readers only");
    expect(html).not.toContain(GUEST);
    expect(html).not.toContain("@");
  });
});

// ---------- The sign-in page's guest block ----------

describe("the guest block", () => {
  it("a labelled password field, its hint tied to it, and one clear action", () => {
    const html = renderToStaticMarkup(<GuestFields state={GUEST_INITIAL} next="/calls" />);
    expect(html).toContain('<h2 id="guest-title">Guest access</h2>');
    expect(html).toContain('<label for="guest-password">Guest password</label>');
    const input = html.match(/<input id="guest-password"[^>]*>/)?.[0] ?? "";
    for (const a of ['type="password"', 'autoComplete="current-password"', 'name="password"', "required"]) expect(input).toContain(a);
    expect(html).toContain('aria-describedby="guest-hint"');
    expect(html).not.toContain("aria-invalid");
    expect(html).toContain('<input type="hidden" name="next" value="/calls"/>');
    expect(html).toContain(">Enter as guest</button>");
    expect(html).toContain('<p id="guest-hint" class="field__hint">Guests can read every day and card. Recording calls is for the app’s owner.</p>');
    // No address anywhere in the block, and no field that could carry one.
    expect(html).not.toContain("@");
    expect(html).not.toContain('name="email"');
  });

  it("a wrong password: announced, tied to the field, field marked invalid", () => {
    const html = renderToStaticMarkup(<GuestFields state={{ error: GUEST_MSG.wrong, attempt: 1 }} />);
    expect(html).toContain(`role="alert" data-testid="guest-error">${GUEST_MSG.wrong}</p>`);
    expect(html).toContain('aria-invalid="true"');
    expect(html).toContain('aria-describedby="guest-error guest-hint"');
  });

  it("a problem with the service is announced but never marks the password wrong", () => {
    for (const error of [MSG.tooManyRequests, MSG.unavailable]) {
      const html = renderToStaticMarkup(<GuestFields state={{ error, attempt: 1 }} />);
      expect(html).toContain('role="alert"');
      expect(html).not.toContain("aria-invalid");
    }
  });

  it("while waiting, the button says what is happening", () => {
    expect(renderToStaticMarkup(<GuestFields state={GUEST_INITIAL} pending />)).toContain(">Checking…</button>");
  });

  it("with a guest password on the page, the ledes no longer say there is none", () => {
    const lede = (google: boolean, guest: boolean) => renderToStaticMarkup(<SignInFields state={INITIAL} google={google} guest={guest} />);
    expect(lede(false, false)).toContain("We’ll email you a six-digit code to sign in with. There’s no password.");
    expect(lede(true, false)).toContain("or get a six-digit code by email. There’s no password.");
    expect(lede(false, true)).toContain("We’ll email you a six-digit code to sign in with.</p>");
    expect(lede(true, true)).toContain("or get a six-digit code by email.</p>");
    expect(lede(true, true)).not.toContain("no password");
  });
});
