/**
 * Small pieces of the sign-in flow with no server dependencies, so the proxy,
 * the gate and the sign-in actions share them.
 */

/** The request header the proxy sets so the sign-in redirect can bring the reader back. */
export const PATH_HEADER = "x-mca-path";

/**
 * A safe place to return to after sign-in: a path on this site only.
 * Rejects absolute and protocol-relative URLs ("//evil.example", "/\\evil"),
 * anything with whitespace or control characters, and the sign-in page itself.
 */
export function safeNext(raw: unknown): string {
  // One leading slash, then no second slash or backslash, and no whitespace or
  // control characters anywhere: browsers drop tabs and newlines from URLs,
  // so "/\t/evil.example" would otherwise become "//evil.example".
  if (typeof raw !== "string" || !/^\/(?![/\\])[^\s\\\u0000-\u001f\u007f]*$/.test(raw)) return "/days";
  if (raw === "/sign-in" || raw.startsWith("/sign-in?") || raw.startsWith("/sign-in/")) return "/days";
  return raw;
}

/**
 * The cookie that carries the path to come back to across Google sign-in.
 * Sent only to /auth/callback, httpOnly, for ten minutes; the callback reads
 * it through safeNext and deletes it. Keeping it out of the return address
 * means that address is always exactly `${origin}/auth/callback`, as listed
 * in Supabase's allowed return addresses.
 */
export const NEXT_COOKIE = "mca-google-next";
export const CALLBACK_PATH = "/auth/callback";

/** What the sign-in page says when Google sign-in comes back without a session. */
export const GOOGLE_FAILED = "Google sign-in didn’t finish. Try again, or use a code by email if your account has one.";
