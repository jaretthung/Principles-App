// A stand-in for the few Supabase endpoints the web app calls, so the live
// sign-in flow can run end to end with no project and no secrets.
//
//   POST /auth/v1/otp      owner@example.com gets a code, and so does an owner with a
//                          long address (LONG_ADDRESS); busy@example.com is rate
//                          limited; any other address has no account.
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
//                          row level security refuses a reader who is not the owner;
//                          one containing "answer lost" is stored, and the line
//                          is cut before the answer, so the app gets none.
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
// Google sign-in (PKCE), and the access check of migration 20261201001200:
//
//   GET  /auth/v1/authorize  provider=google only, and only back to an allowed
//                          return address (ALLOWED_REDIRECTS, like Supabase's
//                          list); a code_challenge is required. Draws a stand-in
//                          for Google's account chooser: the owner, an invited
//                          reader, an account that isn't invited, one whose
//                          access check fails, and "Cancel".
//   GET  /mock-google/choose  picks one and goes back with ?code= (or ?error=).
//   POST /auth/v1/token?grant_type=pkce  trades the code once, and only with
//                          the verifier whose S256 hash is the challenge.
//   POST /rest/v1/rpc/my_access  owner, reader or none for the caller;
//                          flaky@example.com gets a 500, as a failed check.
//   An account that isn't the owner or an invited reader reads no rows, and
//   only the owner records calls, as the policies of 1200 and 0300 do.
//
// With MOCK_BOARDS=1 (a second instance, for the live server on 3117), the
// boards of migration 1400 exist too, from the fixtures, to a signed-in reader:
//
//   GET  /rest/v1/library_versions  current versions (superseded_by=is.null, or
//                          or=(superseded_by.is.null,id.eq.X)), the listed columns.
//   GET  /rest/v1/library_board, /rest/v1/industry_board  only rows whose
//                          (date, pack_hash) is one of the or=(and(date.eq.D,
//                          pack_hash.eq."H"),…) pairs, newest first, up to limit;
//                          a read with no such filter is refused, as the page
//                          must never read a board for a pair it did not ask for.
//   GET  /mock/board-reads  how many times the caller's access token read each
//                          board table: the page's reads, counted per sign-in.
//
// Without it those tables answer 404, as before migration 1400.
//
// The morning briefings (both instances), from fixtures/morning-briefs.json, to a signed-in reader:
//
//   GET  /rest/v1/morning_briefs  rows (date, status, render) with status=eq.ok only: a read without that filter
//                          is refused, as the page must never read a withheld edition. A withheld row for
//                          2024-12-05 is stored too, so the filter is what keeps it out. Filters date=eq./lt./gt.,
//                          order=date.asc|desc, limit; select of date, status, render, or the aliased JSON paths
//                          version:render->>version, opener:render->opener and written_by:render->>written_by.
//   GET  /mock/morning-reads  how many times the caller's access token read morning_briefs, and briefs, and each
//                          select the briefs table answered (briefs_selects).
//   POST /mock/morning-scenario?name=N  for the caller's sign-in only, the morning_briefs rows read instead:
//                          calendar-has-brief: the newest edition's calendar is for 2024-12-03 (the day whose brief
//                            has event explainers), its first item keyed cpi-2026-02-25, an id that day has;
//                          newest-doubted: an ok row for 2024-12-06 whose render the reader doubts (no agenda day);
//                          newest-by-code: the edition written by code, stored for 2024-12-06.
//                          Or, for that sign-in, every morning_briefs read answers an error instead:
//                          table-missing: 404 PGRST205, as PostgREST answers before the table's migration is applied;
//                          undefined-table: 404 42P01, as an older PostgREST answers then;
//                          denied: 403 42501, permission denied.
//
// Every request to /rest/v1 (both instances), per sign-in, for counting and timing what a click costs:
//
//   GET  /mock/reads       every /rest/v1 request the caller's access token made, in order: { at, method, path, query },
//                          at in ms since the epoch, path after /rest/v1/ (briefs, rpc/my_access, ...).
//   POST /mock/read-delay?ms=N  for the caller's sign-in only, each of its /rest/v1 answers waits N ms (0 to 5000)
//                          before it is made, as a slow database would; other sign-ins are not slowed.
//   POST /mock/brief-scenario?name=N  for the caller's sign-in only, what the briefs table answers instead:
//                          newer-fails, older-fails: the read of the next stored day after a date, or of the last before
//                            it, answers 500 57014, a statement timeout; every other read answers as usual;
//                          cards-fail: the read of a day's card ids and tickers answers the same 500, every other as usual;
//                          cards-hang: that read is never answered, every other as usual;
//                          events-fail, events-hang: the same two, for the read of the days one release stood on;
//                          release-again: one more stored day has a CPI release, with made-up figures, since no sample
//                            holds one release on two days;
//                          no-strip: every day's pack without display.glance, so no Markets today strip is shown;
//                          newest-YYYY-MM-DD: that day is the newest stored, and its next close is a day ahead of the
//                            stand-in's clock, so its calls are not over (every fixture day's is long past);
//                          none: as usual again.
//   POST /mock/calls-scenario?name=N  for the caller's sign-in only, what GET market_views answers instead:
//                          empty: no calls, as for an owner who has recorded none yet; none: as usual again.
//
// Guest sign-in (a password, for one shared account on the invite list):
//
//   POST /auth/v1/token?grant_type=password  guest@example.com with
//                          GUEST_PASSWORD signs in as an invited reader;
//                          "slow down" is rate limited; anything else, or any
//                          other address, is invalid_credentials.
//
// Error bodies follow Supabase Auth's shape ({ error_code, msg }).
import { createServer } from "node:http";
import { readFileSync } from "node:fs";
import { createHash, randomUUID } from "node:crypto";

const PORT = Number(process.env.MOCK_SUPABASE_PORT ?? 3131);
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
// Made up, for the release-again scenario only: figures no source printed, on a day that had no such release.
const RELEASE_AGAIN_DAY = "2024-10-11";
const releaseAgain = () => {
  const cpi = structuredClone(explainers.items.find((e) => e.event_key === "CPI"));
  Object.assign(cpi, { id: `cpi-${RELEASE_AGAIN_DAY}`, date: RELEASE_AGAIN_DAY });
  Object.assign(cpi.outcome.rows.find((r) => r.series === cpi.outcome.headline), { first_print: 7, previous: 5, previous_now: 6, revision: 1 });
  return { ...explainers, items: [cpi] };
};
const BRIEF_COLUMNS = ["date", "status", "pack_hash", "data_pack", "rendered", "validator"];
const caseStudies = JSON.parse(readFileSync(new URL("../../fixtures/case-studies.json", import.meta.url), "utf8")).rows;
const CASE_COLUMNS = ["ticker", "day", "research", "sources", "research_version", "researched_at", "hindsight", "superseded_at", "superseded_reason"];
const NEVER_SELECTED = ["model", "usage", "cost_usd", "validator"];
const inList = (v) => (v && v.startsWith("in.(") ? v.slice(4, -1).split(",").map((x) => x.replace(/^"|"$/g, "")) : null);

const morningEditions = JSON.parse(readFileSync(new URL("../../fixtures/morning-briefs.json", import.meta.url), "utf8")).editions;
const morningRows = [
  ...morningEditions.map((r) => ({ date: r.date, status: r.status, render: r })),
  // Withheld: never shown, and never read, since every read filters status=eq.ok.
  { date: "2024-12-05", status: "withheld", render: { ...morningEditions[0], date: "2024-12-05", status: "withheld" } },
];
// Per-sign-in morning_briefs rows (POST /mock/morning-scenario): test-only edits of fixture editions, never written back.
const MORNING_SCENARIOS = {
  "calendar-has-brief": () => morningRows.map((r) => {
    if (r.date !== "2024-12-04") return r;
    const render = structuredClone(r.render);
    render.agenda.day = EVENTS_DAY;
    render.agenda.items[0].key = "cpi-2026-02-25";
    return { ...r, render };
  }),
  "newest-by-code": () => [
    ...morningRows,
    { date: "2024-12-06", status: "ok", render: { ...structuredClone(morningEditions.find((e) => e.written_by === "code")), date: "2024-12-06" } },
  ],
  "newest-doubted": () => [
    ...morningRows,
    { date: "2024-12-06", status: "ok", render: { ...structuredClone(morningEditions[0]), date: "2024-12-06", agenda: { ...morningEditions[0].agenda, day: null } } },
  ],
};
const morningScenario = new Map(); // access token -> rows
// Per-sign-in morning_briefs errors (POST /mock/morning-scenario): [status, PostgREST error body].
const MORNING_ERRORS = {
  "table-missing": [404, { code: "PGRST205", message: "Could not find the table 'public.morning_briefs' in the schema cache", details: null, hint: null }],
  "undefined-table": [404, { code: "42P01", message: 'relation "public.morning_briefs" does not exist', details: null, hint: null }],
  denied: [403, { code: "42501", message: "permission denied for table morning_briefs", details: null, hint: null }],
};
const morningError = new Map(); // access token -> [status, body]
const MORNING_SELECT = { date: (r) => r.date, status: (r) => r.status, render: (r) => r.render,
  "version:render->>version": (r) => r.render.version ?? null, "opener:render->opener": (r) => r.render.opener ?? null,
  "written_by:render->>written_by": (r) => r.render.written_by ?? null };
const morningReads = new Map(); // access token -> { morning_briefs, briefs, briefs_selects }
const allReads = new Map(); // access token -> [{ at, method, path, query }] (GET /mock/reads)
const readDelay = new Map(); // access token -> ms (POST /mock/read-delay)
const noCalls = new Set(); // access tokens whose GET market_views answers no calls (POST /mock/calls-scenario)
const briefScenario = new Map(); // access token -> "newer-fails" | "older-fails" | "cards-fail" | "cards-hang" | "events-fail" | "events-hang" | "release-again" | "no-strip" | "newest-<date>" (POST /mock/brief-scenario)
const readsOf = (t) => morningReads.get(t) ?? morningReads.set(t, { morning_briefs: 0, briefs: 0, briefs_selects: [] }).get(t);
const countRead = (t, table) => { readsOf(t)[table] += 1; };

const BOARDS = process.env.MOCK_BOARDS === "1";
// With MOCK_TUTOR=1 (the stand-in on 3134, for the live tutor server on 3120): the tutor's tables and functions.
const TUTOR_MODULE = process.env.MOCK_TUTOR === "1" ? await import("./mock-supabase-tutor.mjs") : null;
const TUTOR = TUTOR_MODULE?.tutorRoute ?? null;
const fixtureFile = (f) => JSON.parse(readFileSync(new URL(`../../fixtures/${f}`, import.meta.url), "utf8"));
const libraryFixture = BOARDS ? fixtureFile("library.json") : null;
const boardTables = BOARDS ? { library_board: libraryFixture.library_board, industry_board: fixtureFile("industries.json").industry_board } : {};
const BOARD_COLUMNS = ["date", "pack_hash", "version", "board", "computed_at"];
const boardReads = new Map(); // access token -> { library_board, industry_board }
/** The (date, pack_hash) pairs of a board read's or=(…) filter, or null for any other filter. */
function boardPairs(or) {
  if (!or || !or.startsWith("(") || !or.endsWith(")")) return null;
  const inner = or.slice(1, -1);
  const re = /and\(date\.eq\.(\d{4}-\d{2}-\d{2}),pack_hash\.eq\."([^"]+)"\)/g;
  const pairs = [...inner.matchAll(re)].map((m) => [m[1], m[2]]);
  return inner.replace(re, "").replace(/,/g, "") === "" && pairs.length > 0 ? pairs : null;
}

const tokens = new Map(); // access token -> user
const account = (n, email, access, provider) => ({ id: `00000000-0000-4000-8000-00000000000${n}`, aud: "authenticated",
  role: "authenticated", email, email_confirmed_at: "2026-01-01T00:00:00Z", app_metadata: { provider }, user_metadata: {},
  identities: [], created_at: "2026-01-01T00:00:00Z", updated_at: "2026-01-01T00:00:00Z", is_anonymous: false, access });
const user = account(1, OWNER, "owner", "email");
// An owner with a long address, for the header's one row (account-header.spec.ts).
const LONG_ADDRESS = account(6, "a.rather.long.name.for.an.address.in.a.header@example.com", "owner", "email");
/** The accounts a code is emailed to, by address. */
const emailed = new Map([user, LONG_ADDRESS].map((u) => [u.email, u]));
// The stand-in for Google's chooser; access is what my_access() answers for each.
const GOOGLE_ACCOUNTS = {
  owner: user,
  reader: account(2, "reader@example.com", "reader", "google"),
  stranger: account(3, "stranger@example.com", "none", "google"),
  flaky: account(4, "flaky@example.com", "fails", "google"),
};
// The shared guest account: on the invite list, so my_access() answers "reader".
const GUEST = account(5, "guest@example.com", "reader", "email");
const GUEST_PASSWORD = "  correct horse battery  ";
const ALLOWED_REDIRECTS = (process.env.MOCK_ALLOWED_REDIRECTS ?? "http://localhost:3101/auth/callback").split(",");
const flows = new Map(); // flow id -> { redirectTo, challenge }
const codes = new Map(); // one-time code -> { user, challenge }

const b64 = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
function accessToken(u = user) {
  const now = Math.floor(Date.now() / 1000);
  const t = [b64({ alg: "HS256", typ: "JWT" }), b64({ sub: u.id, email: u.email, role: "authenticated", aud: "authenticated",
    iat: now, exp: now + 3600, session_id: randomUUID(), is_anonymous: false, aal: "aal1" }), "mock-signature"].join(".");
  tokens.set(t, u);
  return t;
}
const publicUser = ({ access, ...u }) => u;
/** The caller's account, if signed in. */
const caller = (req) => tokens.get((req.headers.authorization ?? "").replace(/^Bearer /, ""));
/** May read the shared tables: the owner or an invited reader (can_read()). */
const canRead = (u) => u && (u.access === "owner" || u.access === "reader");
const escapeHtml = (v) => String(v).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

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

// The list's JSON-path select (lib/briefs.ts SUMMARY_SELECT): the counts and the glance.
// No fixture day is SPY's record, so the list's copy of one day's glance says it is (the
// day page reads the full pack and is unchanged): the record badge's width gets a real row.
const RECORD_DAY = "2024-10-11";
function summary(b) {
  const c = b.data_pack.chance;
  let glance = b.data_pack.glance ?? null;
  if (b.date === RECORD_DAY && glance) {
    glance = glance.map((g) => (g.ticker === "SPY" ? { ...g, n_as_extreme: 0, percentile: 1 } : g));
  }
  return { date: b.date, status: b.status, verdict: c.verdict, flags: c.flags, expected: c.expected, tests: c.tests, glance,
    written_by: b.rendered?.written_by ?? null, fallback_reason: b.rendered?.fallback_reason ?? null };
}

// Every request this instance gets for a tutor table or function (chat_*, quiz_*), so a test can count them:
// GET /mock/tutor-requests lists them as {method, path}; POST /mock/tutor-reset clears the list.
const tutorRequests = [];

createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host}`);
  const path = url.pathname;
  // The boards instance (the live read-count specs) logs each test-control request as it arrives, so a failed run's
  // log shows which of them reached the stand-in and when. On stderr, which Playwright shows as [WebServer].
  if (BOARDS && path.startsWith("/mock/")) console.error(`stand-in ${PORT}: ${new Date().toISOString()} ${req.method} ${path}${url.search}`);

  if (path === "/health") return send(res, 200, { ok: true });
  if (req.method === "GET" && path === "/mock/tutor-requests") return send(res, 200, tutorRequests);
  if (req.method === "POST" && path === "/mock/tutor-reset") {
    tutorRequests.length = 0;
    if (!TUTOR) return send(res, 204);
  }
  if (/^\/rest\/v1\/(rpc\/)?(chat|quiz)_/.test(path)) tutorRequests.push({ method: req.method, path });
  if (TUTOR && (await TUTOR(req, res, url, { caller, owner: user, send, body }))) return;

  if (req.method === "GET" && path === "/mock/reads") return send(res, 200, allReads.get(bearer(req)) ?? []);
  if (req.method === "POST" && path === "/mock/read-delay") {
    const ms = Number(url.searchParams.get("ms"));
    if (!tokens.has(bearer(req)) || !Number.isInteger(ms) || ms < 0 || ms > 5000) {
      return send(res, 400, { message: "a signed-in caller and ms, a whole number from 0 to 5000" });
    }
    readDelay.set(bearer(req), ms);
    res.writeHead(204);
    return res.end();
  }
  if (req.method === "POST" && path === "/mock/calls-scenario") {
    const name = url.searchParams.get("name");
    if (!tokens.has(bearer(req)) || !["empty", "none"].includes(name)) {
      return send(res, 400, { message: "a signed-in caller and name: empty or none" });
    }
    if (name === "empty") noCalls.add(bearer(req));
    else noCalls.delete(bearer(req));
    res.writeHead(204);
    return res.end();
  }
  if (req.method === "POST" && path === "/mock/brief-scenario") {
    const name = url.searchParams.get("name");
    if (!tokens.has(bearer(req)) || !(["newer-fails", "older-fails", "cards-fail", "cards-hang", "events-fail", "events-hang", "release-again", "no-strip", "none"].includes(name) || briefs.some((b) => name === `newest-${b.date}`))) {
      return send(res, 400, { message: "a signed-in caller and name: newer-fails, older-fails, cards-fail, cards-hang, events-fail, events-hang, release-again, no-strip, newest- and a stored day, or none" });
    }
    if (name === "none") briefScenario.delete(bearer(req));
    else briefScenario.set(bearer(req), name);
    res.writeHead(204);
    return res.end();
  }
  if (path.startsWith("/rest/v1/") && tokens.has(bearer(req))) {
    const t = bearer(req);
    const log = allReads.get(t) ?? allReads.set(t, []).get(t);
    log.push({ at: Date.now(), method: req.method, path: path.slice("/rest/v1/".length), query: url.search });
    const ms = readDelay.get(t) ?? 0;
    if (ms > 0) await new Promise((r) => setTimeout(r, ms));
  }

  if (req.method === "POST" && path === "/auth/v1/otp") {
    const { email, create_user } = await body(req);
    if (create_user !== false) return authError(res, 400, "validation_failed", "The web app must never create users");
    if (email === "busy@example.com") return authError(res, 429, "over_request_rate_limit", "Request rate limit reached");
    if (!emailed.has(email)) return authError(res, 422, "otp_disabled", "Signups not allowed for otp");
    return send(res, 200, {});
  }

  if (req.method === "POST" && path === "/auth/v1/verify") {
    const { email, token, type } = await body(req);
    if (type !== "email") return authError(res, 400, "validation_failed", "Unexpected type");
    if (token === "999999") return authError(res, 429, "over_request_rate_limit", "Request rate limit reached");
    const who = emailed.get(email);
    if (!who || token !== CODE) return authError(res, 403, "otp_expired", "Token has expired or is invalid");
    const now = Math.floor(Date.now() / 1000);
    return send(res, 200, { access_token: accessToken(who), token_type: "bearer", expires_in: 3600, expires_at: now + 3600,
      refresh_token: randomUUID(), user: publicUser(who) });
  }

  if (req.method === "GET" && path === "/auth/v1/user") {
    const u = tokens.get(bearer(req));
    return u ? send(res, 200, publicUser(u)) : authError(res, 403, "bad_jwt", "invalid JWT");
  }

  if (req.method === "GET" && path === "/auth/v1/authorize") {
    const q = url.searchParams;
    const redirectTo = q.get("redirect_to") ?? "";
    if (q.get("provider") !== "google") return authError(res, 400, "validation_failed", "Unsupported provider");
    // Supabase sends a return address that isn't on the list to the Site URL instead; failing loudly here
    // makes a wrong address a test failure rather than a silent detour.
    if (!ALLOWED_REDIRECTS.includes(redirectTo)) return authError(res, 400, "validation_failed", `redirect_to not allowed: ${redirectTo}`);
    if (!q.get("code_challenge") || q.get("code_challenge_method") !== "s256") {
      return authError(res, 400, "validation_failed", "PKCE code_challenge (s256) required");
    }
    const flow = randomUUID();
    flows.set(flow, { redirectTo, challenge: q.get("code_challenge") });
    const links = Object.entries(GOOGLE_ACCOUNTS)
      .map(([k, u]) => `<li><a href="/mock-google/choose?flow=${flow}&amp;as=${k}">${escapeHtml(u.email)}</a></li>`).join("");
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    return res.end(`<!doctype html><html lang="en"><title>Choose an account</title><main><h1>Choose an account</h1>
      <p>prompt=${escapeHtml(q.get("prompt") ?? "")}</p><ul>${links}</ul>
      <p><a href="/mock-google/choose?flow=${flow}&amp;as=cancel">Cancel</a></p></main></html>`);
  }

  if (req.method === "GET" && path === "/mock-google/choose") {
    const f = flows.get(url.searchParams.get("flow") ?? "");
    if (!f) return authError(res, 400, "flow_state_not_found", "No such flow");
    flows.delete(url.searchParams.get("flow"));
    const back = new URL(f.redirectTo);
    const who = GOOGLE_ACCOUNTS[url.searchParams.get("as") ?? ""];
    if (!who) {
      back.searchParams.set("error", "access_denied");
      back.searchParams.set("error_description", "<b>The user cancelled</b>");
    } else {
      const code = randomUUID();
      codes.set(code, { user: who, challenge: f.challenge });
      back.searchParams.set("code", code);
    }
    res.writeHead(302, { location: back.toString() });
    return res.end();
  }

  if (req.method === "POST" && path === "/auth/v1/token" && url.searchParams.get("grant_type") === "pkce") {
    const { auth_code, code_verifier } = await body(req);
    const c = codes.get(auth_code);
    codes.delete(auth_code); // once only, right or wrong
    if (!c) return authError(res, 404, "flow_state_not_found", "invalid flow state, no valid flow state found");
    const hashed = createHash("sha256").update(String(code_verifier ?? "")).digest("base64url");
    if (hashed !== c.challenge) return authError(res, 403, "bad_code_verifier", "code challenge does not match previously saved code verifier");
    const now = Math.floor(Date.now() / 1000);
    return send(res, 200, { access_token: accessToken(c.user), token_type: "bearer", expires_in: 3600, expires_at: now + 3600,
      refresh_token: randomUUID(), user: publicUser(c.user) });
  }

  if (req.method === "POST" && path === "/auth/v1/token" && url.searchParams.get("grant_type") === "password") {
    const { email, password } = await body(req);
    if (password === "slow down") return authError(res, 429, "over_request_rate_limit", "Request rate limit reached");
    // The password exactly as typed: no trimming.
    if (email !== GUEST.email || password !== GUEST_PASSWORD) return authError(res, 400, "invalid_credentials", "Invalid login credentials");
    const now = Math.floor(Date.now() / 1000);
    return send(res, 200, { access_token: accessToken(GUEST), token_type: "bearer", expires_in: 3600, expires_at: now + 3600,
      refresh_token: randomUUID(), user: publicUser(GUEST) });
  }

  if (req.method === "POST" && path === "/rest/v1/rpc/my_access") {
    const u = caller(req);
    if (!u) return send(res, 401, { code: "42501", message: "permission denied for function my_access", details: null, hint: null });
    if (u.access === "fails") return send(res, 500, { code: "57014", message: "canceling statement due to statement timeout", details: null, hint: null });
    return send(res, 200, u.access);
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
    countRead(bearer(req), "briefs");
    const scenario = briefScenario.get(bearer(req));
    const asked = url.searchParams.get("select") ?? "";
    if (scenario === "events-hang" && asked.includes("->outcome")) return;
    if (scenario === "cards-hang" && asked.includes("data_pack->cards->")) return;
    const date = url.searchParams.get("date");
    if ((scenario === "newer-fails" && date?.startsWith("gt.")) || (scenario === "older-fails" && date?.startsWith("lt.")) || (scenario === "cards-fail" && asked.includes("data_pack->cards->"))
      || (scenario === "events-fail" && asked.includes("->outcome"))) {
      return send(res, 500, { code: "57014", message: "canceling statement due to statement timeout", details: null, hint: null });
    }
    let rows = canRead(caller(req)) ? [...briefs] : [];
    if (scenario === "no-strip") {
      rows = rows.map((b) => ({ ...b, data_pack: { ...b.data_pack, display: { ...b.data_pack.display, glance: undefined } } }));
    }
    if (scenario === "release-again") {
      rows = rows.map((b) => (b.date === RELEASE_AGAIN_DAY ? { ...b, data_pack: { ...b.data_pack, event_explainers: releaseAgain() } } : b));
    }
    if (scenario?.startsWith("newest-")) {
      const newest = scenario.slice("newest-".length), next = new Date(Date.now() + 86_400_000).toISOString();
      rows = rows.filter((b) => b.date <= newest).map((b) => b.date !== newest ? b
        : { ...b, data_pack: { ...b.data_pack, session: { ...b.data_pack.session, next_date: next.slice(0, 10), next_close: next } } });
    }
    // The tutor stand-in may ask for a day to be served with its sample written brief (its quiz-day seed).
    if (TUTOR_MODULE) {
      rows = rows.map((r) => {
        const w = TUTOR_MODULE.writtenDays.has(r.date) ? written.get(r.date) : null;
        return w ? { ...r, rendered: w.rendered ?? null, validator: w.validator ?? null } : r;
      });
    }
    const oldestFirst = url.searchParams.get("order") === "date.asc";
    rows = rows.sort((a, b) => (oldestFirst ? a.date.localeCompare(b.date) : b.date.localeCompare(a.date)));
    if (date) {
      const [, op, day] = /^(eq|neq|gt|lt)\.(\d{4}-\d\d-\d\d)$/.exec(date) ?? [];
      if (!op) return send(res, 400, { code: "22007", message: `invalid input syntax for type date: "${date}"`, details: null, hint: null });
      const keeps = { eq: (d) => d === day, neq: (d) => d !== day, gt: (d) => d > day, lt: (d) => d < day }[op];
      rows = rows.filter((b) => keeps(b.date));
    }
    // The days whose cards hold one ticker, or the fear gauge's subject (lib/briefs.ts briefCardsOf): JSON containment.
    const holds = url.searchParams.get("data_pack->cards");
    if (holds) {
      const asked = /^cs\.(\[\{"(?:ticker|subject)":"[A-Z0-9.-]+"\}\])$/.exec(holds);
      if (!asked) return send(res, 400, { code: "22P02", message: "invalid input syntax for type json", details: null, hint: null });
      const [[key, value]] = Object.entries(JSON.parse(asked[1])[0]);
      rows = rows.filter((b) => (b.data_pack.cards ?? []).some((c) => c[key] === value));
    }
    // The days whose cards are about a pair with one name on either side (briefPairsOf): the one "or" of two JSON tests
    // the page sends. Anything else is refused, as the database would refuse what it cannot read.
    const or = url.searchParams.get("or");
    if (or) {
      const side = (k) => String.raw`data_pack->cards\.cs\."\[\{\\"lead\\":\{\\"detail\\":\{\\"${k}\\":\\"([A-Z0-9.-]+)\\"\}\}\}\]"`;
      const asked = new RegExp(`^\\(${side("a")},${side("b")}\\)$`).exec(or);
      if (!asked || asked[1] !== asked[2]) return send(res, 400, { code: "PGRST100", message: `failed to parse logic tree (${or})`, details: null, hint: null });
      rows = rows.filter((b) => (b.data_pack.cards ?? []).some((c) => [c.lead?.detail?.a, c.lead?.detail?.b].includes(asked[1])));
    }
    // The days whose events hold one key (briefReleasesOf), the same way.
    const again = url.searchParams.get("data_pack->event_explainers->items");
    if (again) {
      const asked = /^cs\.(\[\{"event_key":"[A-Z0-9_:.-]+"\}\])$/.exec(again);
      if (!asked) return send(res, 400, { code: "22P02", message: "invalid input syntax for type json", details: null, hint: null });
      const [{ event_key }] = JSON.parse(asked[1]);
      rows = rows.filter((b) => (b.data_pack.event_explainers?.items ?? []).some((e) => e.event_key === event_key));
    }
    const verdict = url.searchParams.get("data_pack->chance->>verdict");
    if (verdict) rows = rows.filter((b) => `eq.${b.data_pack.chance.verdict}` === verdict);
    const limit = Number(url.searchParams.get("limit") ?? rows.length);
    rows = rows.slice(0, limit);
    const select = url.searchParams.get("select") ?? "";
    let out;
    if (select.includes("verdict:")) out = rows.map(summary);
    else {
      const cols = select.split(",").map((c) => c.trim()).filter(Boolean);
      // The morning briefing's light read of a day's event ids: one explainer's id by its index, aliased (eN).
      const EVENT_ID = /^(e\d+):data_pack->event_explainers->items->(\d+)->>id$/;
      // The industries page's light read of a day's cards: one card's id or ticker by its index (cN, tN);
      // the days of one stock, its check too (kN); the cards about pairs, its subject (sN).
      const CARD_REF = /^([ctks]\d+):data_pack->cards->(\d+)->>(id|ticker|check|subject)$/;
      // The days one release stood on: an explainer's id, key, status and outcome by its index (iN, kN, sN, oN).
      const RELEASE = /^([ikso]\d+):data_pack->event_explainers->items->(\d+)->(?:>(id|event_key|status)|(outcome))$/;
      const unknown = cols.find((c) => !BRIEF_COLUMNS.includes(c) && !EVENT_ID.test(c) && !CARD_REF.test(c) && !RELEASE.test(c));
      if (unknown) return send(res, 400, { code: "42703", message: `column briefs.${unknown} does not exist`, details: null, hint: null });
      out = rows.map((r) => Object.fromEntries(cols.map((c) => {
        const ref = CARD_REF.exec(c);
        if (ref) return [ref[1], r.data_pack?.cards?.[Number(ref[2])]?.[ref[3]] ?? null];
        const rel = RELEASE.exec(c);
        if (rel) return [rel[1], r.data_pack?.event_explainers?.items?.[Number(rel[2])]?.[rel[3] ?? rel[4]] ?? null];
        const m = EVENT_ID.exec(c);
        if (!m) return [c, r[c]];
        const item = r.data_pack?.event_explainers?.items?.[Number(m[2])];
        return [m[1], typeof item?.id === "string" ? item.id : null];
      })));
    }
    // Each select the briefs table answered, so a test can see which columns a page asked for.
    readsOf(bearer(req)).briefs_selects.push(select);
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
    const rows = (canRead(caller(req)) ? caseStudies : [])
      .filter((r) => (!tickers || tickers.includes(r.ticker)) && (!days || days.includes(r.day)))
      .map((r) => Object.fromEntries(cols.map((c) => (c === "ok:validator_ok" ? ["ok", r.validator ? r.validator.ok === true : null] : [c, r[c] ?? null]))));
    return send(res, 200, rows, { "content-range": `0-${Math.max(rows.length - 1, 0)}/*` });
  }

  if (path === "/rest/v1/market_views" && (req.method === "POST" || req.method === "GET")) {
    if (!tokens.has(bearer(req))) {
      return send(res, 401, { code: "42501", message: "permission denied for table market_views", details: null, hint: null });
    }
    if (req.method === "GET") {
      // Reads are per user: the calls here are all the owner's.
      const rows = caller(req) === user && !noCalls.has(bearer(req)) ? [...views].sort((a, b) => b.created_at.localeCompare(a.created_at)) : [];
      return send(res, 200, rows, { "content-range": `0-${Math.max(rows.length - 1, 0)}/*` });
    }
    const row = await body(req);
    const extra = Object.keys(row).filter((k) => !GRANTED.includes(k));
    if (extra.length) return send(res, 401, { code: "42501", message: `permission denied for table market_views (${extra.join(", ")})`, details: null, hint: null });
    if (caller(req) !== user || String(row.reason ?? "").includes("not the owner")) {
      return send(res, 403, { code: "42501", message: 'new row violates row-level security policy for table "market_views"', details: null, hint: null });
    }
    const saved = { id: views.length + 1, created_at: new Date().toISOString(), principle_id: null, ...row,
      start_date: null, closes_at: null, move: null, hit: null, outcome: null, scored_at: null };
    views.push(saved);
    if (String(row.reason ?? "").includes("answer lost")) return res.destroy();
    const one = (req.headers.accept ?? "").includes("vnd.pgrst.object");
    return send(res, 201, one ? { id: saved.id } : [{ id: saved.id }]);
  }

  if (req.method === "POST" && path === "/mock/morning-scenario") {
    const name = url.searchParams.get("name") ?? "";
    const make = Object.hasOwn(MORNING_SCENARIOS, name) ? MORNING_SCENARIOS[name] : null;
    const err = Object.hasOwn(MORNING_ERRORS, name) ? MORNING_ERRORS[name] : null;
    if (!tokens.has(bearer(req)) || (!make && !err)) return send(res, 400, { message: "a signed-in caller and a known scenario name" });
    if (err) morningError.set(bearer(req), err);
    else morningScenario.set(bearer(req), make());
    res.writeHead(204);
    return res.end();
  }

  if (req.method === "GET" && path === "/mock/morning-reads") {
    return send(res, 200, readsOf(bearer(req)));
  }

  if (req.method === "GET" && path === "/rest/v1/morning_briefs") {
    const t = bearer(req);
    if (!tokens.has(t)) return send(res, 401, { code: "42501", message: "permission denied for table morning_briefs", details: null, hint: null });
    countRead(t, "morning_briefs");
    const failed = morningError.get(t);
    if (failed) return send(res, failed[0], failed[1]);
    if (url.searchParams.get("status") !== "eq.ok") {
      return send(res, 400, { code: "MOCK1", message: "the page must read only morning_briefs rows whose status is ok", details: null, hint: null });
    }
    const cols = (url.searchParams.get("select") ?? "").split(",").map((c) => c.trim()).filter(Boolean);
    const unknown = cols.find((c) => !Object.hasOwn(MORNING_SELECT, c));
    if (unknown) return send(res, 400, { code: "42703", message: `column morning_briefs.${unknown} is not one the page reads`, details: null, hint: null });
    let rows = (canRead(caller(req)) ? morningScenario.get(t) ?? morningRows : []).filter((r) => r.status === "ok");
    const date = url.searchParams.get("date");
    const m = date?.match(/^(eq|lt|gt)\.(\d{4}-\d{2}-\d{2})$/);
    if (date && !m) return send(res, 400, { code: "MOCK1", message: `unexpected date filter ${date}`, details: null, hint: null });
    if (m) rows = rows.filter((r) => (m[1] === "eq" ? r.date === m[2] : m[1] === "lt" ? r.date < m[2] : r.date > m[2]));
    const asc = url.searchParams.get("order") === "date.asc";
    rows = [...rows].sort((a, b) => (asc ? a.date.localeCompare(b.date) : b.date.localeCompare(a.date)));
    rows = rows.slice(0, Number(url.searchParams.get("limit") ?? rows.length));
    const out = rows.map((r) => Object.fromEntries(cols.map((c) => [c.split(":")[0], MORNING_SELECT[c](r)])));
    if ((req.headers.accept ?? "").includes("vnd.pgrst.object")) {
      if (out.length > 1) return send(res, 406, { code: "PGRST116", message: "JSON object requested, multiple (or no) rows returned", details: null, hint: null });
      return out.length ? send(res, 200, out[0]) : send(res, 406, { code: "PGRST116", message: "JSON object requested, multiple (or no) rows returned", details: "The result contains 0 rows", hint: null });
    }
    return send(res, 200, out, { "content-range": `0-${Math.max(out.length - 1, 0)}/*` });
  }

  if (BOARDS && req.method === "GET" && path === "/mock/board-reads") {
    return send(res, 200, boardReads.get(bearer(req)) ?? { library_board: 0, industry_board: 0 });
  }

  if (BOARDS && req.method === "GET" && path === "/rest/v1/library_versions") {
    if (!tokens.has(bearer(req))) return send(res, 401, { code: "42501", message: "permission denied for table library_versions", details: null, hint: null });
    const or = url.searchParams.get("or");
    const also = or?.match(/^\(superseded_by\.is\.null,id\.eq\.([a-z0-9_]+)\)$/)?.[1];
    if (!also && url.searchParams.get("superseded_by") !== "is.null") {
      return send(res, 400, { code: "MOCK1", message: "the page reads current versions only", details: null, hint: null });
    }
    const cols = (url.searchParams.get("select") ?? "").split(",").map((c) => c.trim()).filter(Boolean);
    const rows = (canRead(caller(req)) ? libraryFixture.library_versions : [])
      .filter((v) => v.superseded_by == null || v.id === also)
      .map((v) => Object.fromEntries(cols.map((c) => [c, v[c] ?? null])));
    return send(res, 200, rows, { "content-range": `0-${Math.max(rows.length - 1, 0)}/*` });
  }

  const table = path.replace(/^\/rest\/v1\//, "");
  if (BOARDS && req.method === "GET" && Object.hasOwn(boardTables, table)) {
    const t = bearer(req);
    if (!tokens.has(t)) return send(res, 401, { code: "42501", message: `permission denied for table ${table}`, details: null, hint: null });
    const counts = boardReads.get(t) ?? { library_board: 0, industry_board: 0 };
    counts[table] += 1;
    boardReads.set(t, counts);
    const pairs = boardPairs(url.searchParams.get("or"));
    if (!pairs) return send(res, 400, { code: "MOCK1", message: `the page must read ${table} only for (date, pack_hash) pairs`, details: null, hint: null });
    const cols = (url.searchParams.get("select") ?? "").split(",").map((c) => c.trim()).filter(Boolean);
    const unknown = cols.find((c) => !BOARD_COLUMNS.includes(c));
    if (unknown) return send(res, 400, { code: "42703", message: `column ${table}.${unknown} does not exist`, details: null, hint: null });
    const limit = Number(url.searchParams.get("limit") ?? Infinity);
    const rows = (canRead(caller(req)) ? boardTables[table] : [])
      .filter((r) => pairs.some(([d, h]) => r.date === d && r.pack_hash === h))
      .sort((a, b) => b.date.localeCompare(a.date)).slice(0, limit)
      .map((r) => Object.fromEntries(cols.map((c) => [c, r[c] ?? null])));
    return send(res, 200, rows, { "content-range": `0-${Math.max(rows.length - 1, 0)}/*` });
  }

  send(res, 404, { message: `mock-supabase: no route for ${req.method} ${path}` });
}).listen(PORT, "127.0.0.1", () => console.log(`mock-supabase listening on ${PORT}`));
