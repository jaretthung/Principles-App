// A stand-in for the few Supabase endpoints the web app calls, so the live
// sign-in flow can run end to end with no project and no secrets.
//
//   POST /auth/v1/otp      owner@example.com gets a code; busy@example.com is
//                          rate limited; any other address has no account.
//   POST /auth/v1/verify   246810 is the owner's code; 999999 is "too many
//                          tries"; anything else is wrong or expired.
//   GET  /auth/v1/user     validates an access token (getClaims with a
//                          symmetric key falls back to this).
//   POST /auth/v1/logout   ends the session.
//   GET  /rest/v1/briefs   the fixtures, but only to a signed-in reader, as
//                          the least-privilege grants and row level security do.
//
// Error bodies follow Supabase Auth's shape ({ error_code, msg }).
import { createServer } from "node:http";
import { readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";

const PORT = Number(process.env.MOCK_SUPABASE_PORT ?? 54399);
const OWNER = "owner@example.com";
const CODE = "246810";
const briefs = JSON.parse(readFileSync(new URL("../../fixtures/briefs.json", import.meta.url), "utf8")).briefs;

const tokens = new Map(); // access token -> user
const user = { id: "00000000-0000-4000-8000-000000000001", aud: "authenticated", role: "authenticated", email: OWNER,
  email_confirmed_at: "2026-01-01T00:00:00Z", app_metadata: { provider: "email" }, user_metadata: {}, identities: [],
  created_at: "2026-01-01T00:00:00Z", updated_at: "2026-01-01T00:00:00Z", is_anonymous: false };

const b64 = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
function accessToken() {
  const now = Math.floor(Date.now() / 1000);
  const t = [b64({ alg: "HS256", typ: "JWT" }), b64({ sub: user.id, email: OWNER, role: "authenticated", aud: "authenticated",
    iat: now, exp: now + 3600, session_id: randomUUID(), is_anonymous: false, aal: "aal1" }), "mock-signature"].join(".");
  tokens.set(t, user);
  return t;
}

function send(res, status, body, headers = {}) {
  res.writeHead(status, { "content-type": "application/json", ...headers });
  res.end(body === undefined ? "" : JSON.stringify(body));
}
const authError = (res, status, code, msg) => send(res, status, { code: status, error_code: code, msg });
const bearer = (req) => (req.headers.authorization ?? "").replace(/^Bearer /, "");

async function body(req) {
  let s = "";
  for await (const chunk of req) s += chunk;
  return s ? JSON.parse(s) : {};
}

function summary(b) {
  const c = b.data_pack.chance;
  return { date: b.date, status: b.status, verdict: c.verdict, flags: c.flags, expected: c.expected, tests: c.tests };
}

createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host}`);
  const path = url.pathname;

  if (path === "/health") return send(res, 200, { ok: true });

  if (req.method === "POST" && path === "/auth/v1/otp") {
    const { email, create_user } = await body(req);
    if (create_user !== false) return authError(res, 400, "validation_failed", "The web app must never create users");
    if (email === "busy@example.com") return authError(res, 429, "over_request_rate_limit", "Request rate limit reached");
    if (email !== OWNER) return authError(res, 422, "otp_disabled", "Signups not allowed for otp");
    return send(res, 200, {});
  }

  if (req.method === "POST" && path === "/auth/v1/verify") {
    const { email, token, type } = await body(req);
    if (type !== "email") return authError(res, 400, "validation_failed", "Unexpected type");
    if (token === "999999") return authError(res, 429, "over_request_rate_limit", "Request rate limit reached");
    if (email !== OWNER || token !== CODE) return authError(res, 403, "otp_expired", "Token has expired or is invalid");
    const now = Math.floor(Date.now() / 1000);
    return send(res, 200, { access_token: accessToken(), token_type: "bearer", expires_in: 3600, expires_at: now + 3600,
      refresh_token: randomUUID(), user });
  }

  if (req.method === "GET" && path === "/auth/v1/user") {
    const u = tokens.get(bearer(req));
    return u ? send(res, 200, u) : authError(res, 403, "bad_jwt", "invalid JWT");
  }

  if (req.method === "POST" && path === "/auth/v1/logout") {
    tokens.delete(bearer(req));
    res.writeHead(204);
    return res.end();
  }

  if (req.method === "GET" && path === "/rest/v1/briefs") {
    if (!tokens.has(bearer(req))) {
      return send(res, 401, { code: "42501", message: "permission denied for table briefs", details: null, hint: null });
    }
    let rows = [...briefs].sort((a, b) => b.date.localeCompare(a.date));
    const date = url.searchParams.get("date");
    if (date) rows = rows.filter((b) => `eq.${b.date}` === date);
    const verdict = url.searchParams.get("data_pack->chance->>verdict");
    if (verdict) rows = rows.filter((b) => `eq.${b.data_pack.chance.verdict}` === verdict);
    const limit = Number(url.searchParams.get("limit") ?? rows.length);
    rows = rows.slice(0, limit);
    const select = url.searchParams.get("select") ?? "";
    const out = select.includes("verdict:") ? rows.map(summary) : rows.map(({ date, status, data_pack }) => ({ date, status, data_pack }));
    return send(res, 200, out, { "content-range": `0-${Math.max(out.length - 1, 0)}/*` });
  }

  send(res, 404, { message: `mock-supabase: no route for ${req.method} ${path}` });
}).listen(PORT, "127.0.0.1", () => console.log(`mock-supabase listening on ${PORT}`));
