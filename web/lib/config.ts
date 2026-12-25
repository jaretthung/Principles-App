/**
 * Where the app reads briefs from, decided once from the environment.
 *
 * The switch is explicit and fails closed. A live deployment cannot drop to
 * the fixtures, or to a view nobody signed in to, because a setting is
 * missing or mistyped: every doubtful case is a configuration error, and the
 * app shows that error instead of any data.
 *
 *   MCA_DATA_SOURCE=fixtures   saved synthetic briefs; no database, no secrets
 *   MCA_DATA_SOURCE=supabase   the live `briefs` table, signed-in readers only
 *
 * Unset is allowed only outside production (`next dev`, unit tests), where it
 * means fixtures. A production server (`next start`, any deployment) must say
 * which it is.
 *
 * Supabase settings are read on the server at request time and never sent to
 * the browser. Only the publishable key is accepted: a secret or service-role
 * key is refused, and so is its mere presence in this app's environment.
 */

import { normaliseEmail } from "./sign-in";

export type AppConfig =
  | { mode: "fixtures" }
  | { mode: "supabase"; url: string; publishableKey: string };

export class ConfigError extends Error {
  override name = "ConfigError";
}

type Env = Record<string, string | undefined>;

/** Names of keys that must never be in the web app's environment. */
const FORBIDDEN_KEYS = ["SUPABASE_SERVICE_ROLE_KEY", "SUPABASE_SECRET_KEY", "SERVICE_ROLE_KEY"];

/** True for a legacy JWT key whose role claim is service_role. */
function isServiceRoleJwt(key: string): boolean {
  const parts = key.split(".");
  if (parts.length !== 3) return false;
  try {
    const payload = JSON.parse(Buffer.from(parts[1]!, "base64url").toString("utf8")) as { role?: unknown };
    return payload.role === "service_role";
  } catch {
    return false;
  }
}

function checkUrl(raw: string): string {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    throw new ConfigError("SUPABASE_URL is not a web address. Copy the Project URL from the Supabase dashboard.");
  }
  const local = u.hostname === "localhost" || u.hostname === "127.0.0.1";
  if (u.protocol !== "https:" && !(local && u.protocol === "http:")) {
    throw new ConfigError("SUPABASE_URL must start with https://.");
  }
  return raw.replace(/\/+$/, "");
}

function checkKey(key: string): string {
  if (key.startsWith("sb_secret_") || isServiceRoleJwt(key)) {
    throw new ConfigError(
      "SUPABASE_PUBLISHABLE_KEY holds a secret key. Use the publishable key (sb_publishable_…); the web app must never hold a secret key.",
    );
  }
  return key;
}

export function readConfig(env: Env = process.env): AppConfig {
  const present = FORBIDDEN_KEYS.filter((k) => env[k]);
  if (present.length > 0) {
    throw new ConfigError(`Remove ${present.join(" and ")} from the web app's environment. It needs only the publishable key.`);
  }

  const raw = env.MCA_DATA_SOURCE?.trim();
  const url = env.SUPABASE_URL?.trim();
  const key = env.SUPABASE_PUBLISHABLE_KEY?.trim();

  if (raw === "supabase") {
    if (!url || !key) {
      const missing = [!url && "SUPABASE_URL", !key && "SUPABASE_PUBLISHABLE_KEY"].filter(Boolean).join(" and ");
      throw new ConfigError(`MCA_DATA_SOURCE is supabase, but ${missing} ${missing.includes(" and ") ? "are" : "is"} not set.`);
    }
    return { mode: "supabase", url: checkUrl(url), publishableKey: checkKey(key) };
  }

  const unset = raw === undefined || raw === "";
  if (raw === "fixtures" || (unset && env.NODE_ENV !== "production")) {
    if (url || key) {
      throw new ConfigError(
        "Supabase settings are present, but MCA_DATA_SOURCE is not supabase. Set MCA_DATA_SOURCE=supabase to read live briefs, or remove the Supabase settings to show the fixtures.",
      );
    }
    return { mode: "fixtures" };
  }

  if (unset) {
    throw new ConfigError("Set MCA_DATA_SOURCE to supabase (live briefs, sign-in required) or fixtures (synthetic demo).");
  }
  throw new ConfigError(`MCA_DATA_SOURCE is “${raw}”. Use supabase or fixtures.`);
}

/** readConfig, or the error to show in its place. Never throws. */
export function configOrError(env: Env = process.env): { config: AppConfig } | { error: ConfigError } {
  try {
    return { config: readConfig(env) };
  } catch (e) {
    if (e instanceof ConfigError) return { error: e };
    throw e;
  }
}

/**
 * The shared guest account's address, from GUEST_EMAIL on the server. Guest
 * sign-in signs in with this address and the password the guest types; the
 * form never carries an address, so that path reaches this account only.
 *
 * Null, and no guest sign-in, when the app reads fixtures (nobody signs in),
 * when the setting is broken, or when GUEST_EMAIL is unset or not an address.
 * It is an address, not a secret, but it is never sent to the browser and
 * never printed on a page: the header says "guest" instead (lib/auth.ts).
 */
export function guestEmail(env: Env = process.env): string | null {
  const r = configOrError(env);
  if ("error" in r || r.config.mode !== "supabase") return null;
  return normaliseEmail(env.GUEST_EMAIL);
}

/** The same address, however its letters are cased or spaced, is the guest account. */
export function isGuestEmail(email: string | null | undefined, guest: string | null): boolean {
  return typeof email === "string" && guest !== null && email.trim().toLowerCase() === guest.toLowerCase();
}

/**
 * Where Google sign-in sends the reader back to: this site's own address,
 * from SITE_URL on the server, never from the request's Host or forwarded
 * headers or a query parameter, which a request can set to anything.
 *
 * Null, and no Google button, sign-in step or callback, when:
 *   - GOOGLE_SIGN_IN is not "on" (letter case and spaces aside): the site's
 *     address is set for the tutor too, so it can't be what says that Google
 *     is set up in Supabase;
 *   - the app reads fixtures (nobody signs in);
 *   - SITE_URL is unset or not a plain https address (http only for
 *     localhost or 127.0.0.1, for development);
 *   - this is a Vercel preview or development deployment (VERCEL_ENV set
 *     and not "production"): previews have their own addresses, which are
 *     not on Supabase's list of allowed return addresses.
 * Only the origin is kept; a path, query or fragment in SITE_URL is dropped.
 */
export function googleOrigin(env: Env = process.env): string | null {
  if (env.GOOGLE_SIGN_IN?.trim().toLowerCase() !== "on") return null;
  const r = configOrError(env);
  if ("error" in r || r.config.mode !== "supabase") return null;
  const vercel = env.VERCEL_ENV?.trim();
  if (vercel && vercel !== "production") return null;
  const raw = env.SITE_URL?.trim();
  if (!raw) return null;
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return null;
  }
  const local = u.hostname === "localhost" || u.hostname === "127.0.0.1";
  if (u.protocol !== "https:" && !(local && u.protocol === "http:")) return null;
  if (u.username || u.password) return null;
  return u.origin;
}
