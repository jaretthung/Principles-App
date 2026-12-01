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
//                          Each row has the table's columns (migration 0400):
//                          date, status, pack_hash, data_pack, rendered,
//                          validator, the last two from the sample written
//                          briefs. 2023-12-19 has none yet (rendered null), as a
//                          live day before the writer ran. Selecting a column
//                          the table lacks is refused, as PostgREST does.
//   POST /rest/v1/market_views  a call, only from a signed-in reader and only
//                          with the granted columns (else "permission denied");
//                          a reason containing "not the owner" is refused as
//                          row level security refuses a reader who is not the owner.
//   GET  /rest/v1/market_views  the reader's calls, newest first; two scored or
//                          dated calls are there from the start.
//   GET  /rest/v1/case_studies  fixtures/case-studies.json, to a signed-in
//                          reader, filtered by ticker=in.(…) and day=in.(…).
//                          Selecting model, usage, cost_usd or the whole
//                          validator is refused (the page must never ask),
//                          and so is ok:validator->ok, as the column grants of
//                          migration 20261201001200 refuse it;
//                          ok:validator_ok reads the generated column
//                          (validator -> 'ok') = true. A read
//                          that includes ACN fails as a database without
//                          migration 20261201001000 would (42703).
//
// 2024-12-03 carries fixtures/event-explainers.json (the analyst's synthetic
// explainers, built for 2026-02-25) in place of its own empty section, so the
// Events today band and panel run end to end; the dates inside are the
// fixture's. Every other day keeps its own, with no event that reacted.
//
// Error bodies follow Supabase Auth's shape ({ error_code, msg }).
import { createServer } from "node:http";
import { readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";

const PORT = Number(process.env.MOCK_SUPABASE_PORT ?? 54399);
const OWNER = "owner@example.com";
const CODE = "246810";
const fixtureJson = (f) => JSON.parse(readFileSync(new URL(`../../fixtures/${f}`, import.meta.url), "utf8")).briefs;
const written = new Map(fixtureJson("rendered-briefs.json").map((w) => [w.date, w]));
const NOT_WRITTEN_YET = "2023-12-19";
const EVENTS_DAY = "2024-12-03";
const explainers = JSON.parse(readFileSync(new URL("../../fixtures/event-explainers.json", import.meta.url), "utf8")).event_explainers;
const briefs = fixtureJson("briefs.json").map((b) => {
  const w = b.date === NOT_WRITTEN_YET ? null : written.get(b.date) ?? null;
  const data_pack = b.date === EVENTS_DAY ? { ...b.data_pack, event_explainers: explainers } : b.data_pack;
  return { date: b.date, status: b.status, pack_hash: b.pack_hash ?? null, data_pack, rendered: w?.rendered ?? null, validator: w?.validator ?? null };
});
const BRIEF_COLUMNS = ["date", "status", "pack_hash", "data_pack", "rendered", "validator"];
const caseStudies = JSON.parse(readFileSync(new URL("../../fixtures/case-studies.json", import.meta.url), "utf8")).rows;
const CASE_COLUMNS = ["ticker", "day", "research", "sources", "research_version", "researched_at", "hindsight", "superseded_at", "superseded_reason"];
const NEVER_SELECTED = ["model", "usage", "cost_usd", "validator"];
const inList = (v) => (v && v.startsWith("in.(") ? v.slice(4, -1).split(",").map((x) => x.replace(/^"|"$/g, "")) : null);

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

const GRANTED = ["instrument", "benchmark", "direction", "horizon", "reason", "cause_type", "principle_id"];
const views = [
  { id: 1, created_at: "2026-11-02T21:30:00Z", instrument: "SMH", benchmark: "SPY", direction: "over", horizon: 5, reason: "Chips led the tape",
    cause_type: "peer_read_through", principle_id: null, start_date: "2026-11-03", closes_at: "2026-11-10", move: 1.84, hit: true,
    outcome: { units: "percentage points (target minus benchmark)" }, scored_at: "2026-11-10T22:00:00Z" },
  { id: 2, created_at: "2026-11-27T21:30:00Z", instrument: "TLT", benchmark: null, direction: "down", horizon: 20, reason: "Yields keep rising",
    cause_type: null, principle_id: null, start_date: "2026-11-30", closes_at: "2026-12-29", move: null, hit: null, outcome: null, scored_at: null },
];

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
    let out;
    if (select.includes("verdict:")) out = rows.map(summary);
    else {
      const cols = select.split(",").map((c) => c.trim()).filter(Boolean);
      const unknown = cols.find((c) => !BRIEF_COLUMNS.includes(c));
      if (unknown) return send(res, 400, { code: "42703", message: `column briefs.${unknown} does not exist`, details: null, hint: null });
      out = rows.map((r) => Object.fromEntries(cols.map((c) => [c, r[c]])));
    }
    return send(res, 200, out, { "content-range": `0-${Math.max(out.length - 1, 0)}/*` });
  }

  if (req.method === "GET" && path === "/rest/v1/case_studies") {
    if (!tokens.has(bearer(req))) {
      return send(res, 401, { code: "42501", message: "permission denied for table case_studies", details: null, hint: null });
    }
    const cols = (url.searchParams.get("select") ?? "").split(",").map((c) => c.trim()).filter(Boolean);
    const never = cols.find((c) => NEVER_SELECTED.includes(c));
    if (never) return send(res, 400, { code: "MOCK1", message: `the page must never select case_studies.${never}`, details: null, hint: null });
    if (cols.some((c) => c.includes("validator->"))) {
      return send(res, 401, { code: "42501", message: "permission denied for table case_studies", details: null, hint: null });
    }
    const unknown = cols.find((c) => c !== "ok:validator_ok" && !CASE_COLUMNS.includes(c));
    if (unknown) return send(res, 400, { code: "42703", message: `column case_studies.${unknown} does not exist`, details: null, hint: null });
    const tickers = inList(url.searchParams.get("ticker"));
    const days = inList(url.searchParams.get("day"));
    if (tickers?.includes("ACN")) {
      return send(res, 400, { code: "42703", message: "column case_studies.superseded_at does not exist", details: null, hint: null });
    }
    const rows = caseStudies
      .filter((r) => (!tickers || tickers.includes(r.ticker)) && (!days || days.includes(r.day)))
      .map((r) => Object.fromEntries(cols.map((c) => (c === "ok:validator_ok" ? ["ok", r.validator ? r.validator.ok === true : null] : [c, r[c] ?? null]))));
    return send(res, 200, rows, { "content-range": `0-${Math.max(rows.length - 1, 0)}/*` });
  }

  if (path === "/rest/v1/market_views" && (req.method === "POST" || req.method === "GET")) {
    if (!tokens.has(bearer(req))) {
      return send(res, 401, { code: "42501", message: "permission denied for table market_views", details: null, hint: null });
    }
    if (req.method === "GET") {
      const rows = [...views].sort((a, b) => b.created_at.localeCompare(a.created_at));
      return send(res, 200, rows, { "content-range": `0-${Math.max(rows.length - 1, 0)}/*` });
    }
    const row = await body(req);
    const extra = Object.keys(row).filter((k) => !GRANTED.includes(k));
    if (extra.length) return send(res, 401, { code: "42501", message: `permission denied for table market_views (${extra.join(", ")})`, details: null, hint: null });
    if (String(row.reason ?? "").includes("not the owner")) {
      return send(res, 403, { code: "42501", message: 'new row violates row-level security policy for table "market_views"', details: null, hint: null });
    }
    const saved = { id: views.length + 1, created_at: new Date().toISOString(), principle_id: null, ...row,
      start_date: null, closes_at: null, move: null, hit: null, outcome: null, scored_at: null };
    views.push(saved);
    const one = (req.headers.accept ?? "").includes("vnd.pgrst.object");
    return send(res, 201, one ? { id: saved.id } : [{ id: saved.id }]);
  }

  send(res, 404, { message: `mock-supabase: no route for ${req.method} ${path}` });
}).listen(PORT, "127.0.0.1", () => console.log(`mock-supabase listening on ${PORT}`));
