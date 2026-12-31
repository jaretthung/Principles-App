import { defineConfig, devices } from "@playwright/test";

// One build, served several ways, because the data source is read at request time:
//   3100  fixtures (the reading view's tests, unchanged)
//   3101  live mode against a local stand-in for Supabase (the sign-in tests)
//   3102  live mode with a setting missing (must refuse to show anything)
//   3103  fixtures, with the sample brief withheld for renderer problems
//   3104  fixtures, with the sample brief withheld for validator errors
//   3105  fixtures, with a brief-draft/5 sample: the writer's words on the day's events
//   3106  fixtures, the same on a day the size guard fired
//   3107  fixtures, the latest day's pack with stale and missing Markets today rows
//   3108  fixtures, the latest day's pack with no `display` (as every day stored before 2026-12-02)
//   3109  fixtures, the build session's day of releases: surprises against the stand-in (events-day-synthetic.json),
//         with its library board (events-day-library-synthetic.json): the principles each release tested
//   3110  fixtures, the same day with the board that could not look (release_links null)
//   3111  fixtures, the principles page with the build session's links board (made-up cards and releases)
//   3112  fixtures, the same with the board that could not build its links (card_links and release_links null)
//   3113  fixtures, with briefs whose text names causes (rendered-briefs-causes.json): practice mode's day gate
//   3114  fixtures, the links board where today's figure and the stored history fall on different sides of the CPI
//         claims' threshold (library-links-sides-synthetic.json)
//   3115  fixtures, the industries page on the build session's industries/4 board (industries-v4.json)
//   3116  fixtures, the day of releases with its board's "links_sides" row: CPI's and the jobs report's fired lines
//         each fall on the other side of the threshold from the stored history
//   3117  live mode against a second stand-in (3132) that has the boards of migration 1400 and counts each sign-in's
//         board reads (board-reads-live.spec.ts); it also logs and can slow each sign-in's reads (link-pending-live.spec.ts,
//         read-order-live.spec.ts)
//   3118  live mode against the same stand-in, with a guest account (GUEST_EMAIL): guest sign-in (guest-live.spec.ts
//         names it, in the live projects)
//   3119  fixtures, the principles page with the build session's notes case (library-notes-synthetic.json): a board
//         note beside a stored note frozen before its reword, and a board entry with no note
//   3120  live mode for the tutor, against a stand-in with the chat tables (3134) and the fake Anthropic API (3133)
//   3121  fixtures, the latest day's pack with a VIX change over two sessions (briefs-vix-spans-synthetic.json)
//   3122  fixtures, with the real day whose cards and events link to each other (pack-2026-11-24.real.json), as a
//         stats-only day: day-links.spec.ts names it, in the default projects, so both widths run on a pull request
const FIXTURES = 3100;
const LIVE = 3101;
const BROKEN = 3102;
const WITHHELD_RENDER = 3103;
const WITHHELD_VALIDATOR = 3104;
const V5_ORDINARY = 3105;
const V5_GUARD = 3106;
const GLANCE_STALE_MISSING = 3107;
const NO_DISPLAY = 3108;
const EVENTS_DAY = 3109;
const EVENTS_LINKS_ERROR = 3110;
const LIBRARY_LINKS = 3111;
const LIBRARY_LINKS_ERROR = 3112;
const CAUSES = 3113;
const LIBRARY_LINKS_SIDES = 3114;
const INDUSTRIES_V4 = 3115;
const EVENTS_LINKS_SIDES = 3116;
const LIVE_BOARDS = 3117;
const LIVE_GUEST = 3118;
const LIBRARY_NOTES = 3119;
const LIVE_TUTOR = 3120;
const VIX_SPANS = 3121;
const LINKED_DAY = 3122;
// The stand-ins. Like every port here, below 32768: Linux takes the port of an outgoing connection from 32768 to
// 60999, so a port up there can already be in use when the tests start (EADDRINUSE).
const MOCK = 3131;
const MOCK_BOARDS = 3132;
const FAKE_ANTHROPIC = 3133;
const MOCK_TUTOR = 3134;

const desktop = { ...devices["Desktop Chrome"], viewport: { width: 1280, height: 900 } };
const narrow = { ...devices["Desktop Chrome"], viewport: { width: 320, height: 720 } };
const LIVE_SPEC = /(sign-in|account-header|calls-live|case-studies-live|events-live|google-live|boards-live|guest-live|recorded-line)\.spec\.ts/;
const WITHHELD_SPEC = /withheld\.spec\.ts/;
const V5_SPEC = /brief-v5\.spec\.ts/;
const SAMPLES_SPEC = /strip-samples\.spec\.ts/;
const EVENTS_SPEC = /events-day\.spec\.ts/;
const LINKS_SPEC = /principles-links\.spec\.ts/;
const CAUSES_SPEC = /practice-coverage\.spec\.ts/;
const INDUSTRIES_V4_SPEC = /industries-v4\.spec\.ts/;
const BOARD_READS_SPEC = /board-reads-live\.spec\.ts/;
const LINK_PENDING_SPEC = /link-pending-live\.spec\.ts/;
const READ_ORDER_SPEC = /read-order-live\.spec\.ts/;
const NOTES_SPEC = /library-notes\.spec\.ts/;
// Safari's engine (WebKit), on a smoke set only: the day page's layout, the detail sheet across hydration, the links
// between a card and an event, the industries tables' columns (each engine sizes a table its own way), a page's first
// drawing while its font is late, the signed-in header and what is in view once a call is recorded (both on the live
// server), the bar pinned over an open card on a phone, and the day page in large text, at 1280 and 320. Only where WebKit is installed, which is build's e2e-webkit job (it sets
// PLAYWRIGHT_WEBKIT=1); everywhere else, the nightly run and a local full run included, these projects don't exist.
// Not named *-desktop: the e2e job selects --project '*-desktop' and installs Chromium only.
// Tests that drive Chromium's DevTools protocol carry the tag @cdp and are left out here (grepInvert), not skipped.
const WEBKIT_SPEC = /(day-layout|sheet-hydration|day-links|industries-columns|practice-answer|first-drawing|account-header|card-bar|large-text|recorded-line)\.spec\.ts/;
const webkit = process.env.PLAYWRIGHT_WEBKIT === "1"
  ? [
      { name: "webkit", testMatch: WEBKIT_SPEC, grepInvert: /@cdp/, use: { ...devices["Desktop Safari"], viewport: { width: 1280, height: 900 } } },
      { name: "webkit-320", testMatch: WEBKIT_SPEC, grepInvert: /@cdp/, use: { ...devices["Desktop Safari"], viewport: { width: 320, height: 720 } } },
    ]
  : [];
const BUNDLE_SPEC = /bundle-scan\.spec\.ts/;
const TUTOR_SPEC = /tutor-live\.spec\.ts/;
const OWN_SERVERS = [TUTOR_SPEC, BUNDLE_SPEC, BOARD_READS_SPEC, LINK_PENDING_SPEC, READ_ORDER_SPEC, NOTES_SPEC, LIVE_SPEC, WITHHELD_SPEC, V5_SPEC, SAMPLES_SPEC, EVENTS_SPEC, LINKS_SPEC, CAUSES_SPEC, INDUSTRIES_V4_SPEC];

export default defineConfig({
  testDir: "tests/e2e",
  fullyParallel: true,
  // By itself Playwright takes half the machine's cores: two in the jobs. The Chromium job is the long one and gets a
  // third; the WebKit job is the more sensitive one and stays at two. A run's own --workers wins over this.
  workers: process.env.CI && webkit.length === 0 ? 3 : undefined,
  reporter: [["list"]],
  use: { baseURL: `http://localhost:${FIXTURES}`, trace: "off" },
  projects: [
    { name: "desktop", testIgnore: OWN_SERVERS, use: desktop },
    { name: "mobile-320", testIgnore: OWN_SERVERS, use: narrow },
    { name: "desktop-dark", testIgnore: OWN_SERVERS, use: { ...desktop, colorScheme: "dark" } },
    { name: "live-desktop", testMatch: LIVE_SPEC, use: { ...desktop, baseURL: `http://localhost:${LIVE}` } },
    { name: "live-320", testMatch: LIVE_SPEC, use: { ...narrow, baseURL: `http://localhost:${LIVE}` } },
    { name: "live-dark", testMatch: LIVE_SPEC, use: { ...desktop, colorScheme: "dark", baseURL: `http://localhost:${LIVE}` } },
    // withheld.spec.ts names its two servers itself.
    { name: "withheld-desktop", testMatch: WITHHELD_SPEC, use: desktop },
    { name: "withheld-320", testMatch: WITHHELD_SPEC, use: narrow },
    // brief-v5.spec.ts names its two servers itself.
    { name: "v5-desktop", testMatch: V5_SPEC, use: desktop },
    { name: "v5-320", testMatch: V5_SPEC, use: narrow },
    { name: "v5-dark", testMatch: V5_SPEC, use: { ...desktop, colorScheme: "dark" } },
    // strip-samples.spec.ts names its two servers itself.
    { name: "samples-desktop", testMatch: SAMPLES_SPEC, use: desktop },
    { name: "samples-320", testMatch: SAMPLES_SPEC, use: narrow },
    // events-day.spec.ts names its two servers itself.
    { name: "events-desktop", testMatch: EVENTS_SPEC, use: desktop },
    { name: "events-320", testMatch: EVENTS_SPEC, use: narrow },
    { name: "events-dark", testMatch: EVENTS_SPEC, use: { ...desktop, colorScheme: "dark" } },
    // principles-links.spec.ts names its two servers itself.
    { name: "links-desktop", testMatch: LINKS_SPEC, use: desktop },
    { name: "links-320", testMatch: LINKS_SPEC, use: narrow },
    // library-notes.spec.ts names its server itself (the notes case).
    { name: "notes-desktop", testMatch: NOTES_SPEC, use: desktop },
    { name: "notes-320", testMatch: NOTES_SPEC, use: narrow },
    // practice-coverage.spec.ts names its server itself (the causes briefs).
    { name: "causes-desktop", testMatch: CAUSES_SPEC, use: desktop },
    { name: "causes-320", testMatch: CAUSES_SPEC, use: narrow },
    // industries-v4.spec.ts names its server itself (the industries/4 board).
    { name: "ind4-desktop", testMatch: INDUSTRIES_V4_SPEC, use: desktop },
    { name: "ind4-320", testMatch: INDUSTRIES_V4_SPEC, use: narrow },
    // A count of database reads: one width is enough.
    { name: "board-reads-desktop", testMatch: BOARD_READS_SPEC, use: { ...desktop, baseURL: `http://localhost:${LIVE_BOARDS}` } },
    // A link waiting on the server (components/LinkPending.tsx): its bar's timing, and what a click reads.
    { name: "link-pending-desktop", testMatch: LINK_PENDING_SPEC, use: { ...desktop, baseURL: `http://localhost:${LIVE_BOARDS}` } },
    // The day view's reads, started together (unit 8b): the same reads, in fewer trips.
    { name: "read-order-desktop", testMatch: READ_ORDER_SPEC, use: { ...desktop, baseURL: `http://localhost:${LIVE_BOARDS}` } },
    // The browser bundle, read from disk: no page, one run.
    { name: "bundle-desktop", testMatch: BUNDLE_SPEC, use: desktop },
    // The tutor against its stand-ins: one shared conversation store, so one project, run in order; the spec sets the
    // narrow width and the dark scheme itself.
    { name: "tutor-desktop", testMatch: TUTOR_SPEC, fullyParallel: false, use: { ...desktop, baseURL: `http://localhost:${LIVE_TUTOR}` } },
    ...webkit,
  ],
  // Started in order: the first builds the app, the others reuse that build.
  webServer: [
    {
      command: `npx next build && npx next start -p ${FIXTURES}`,
      url: `http://localhost:${FIXTURES}/days`,
      env: { MCA_DATA_SOURCE: "fixtures" },
      reuseExistingServer: !process.env.CI,
      timeout: 240_000,
    },
    {
      command: "node tests/e2e/mock-supabase.mjs",
      url: `http://127.0.0.1:${MOCK}/health`,
      env: { MOCK_SUPABASE_PORT: String(MOCK) },
      reuseExistingServer: !process.env.CI,
    },
    {
      command: `npx next start -p ${LIVE}`,
      url: `http://localhost:${LIVE}/sign-in`,
      env: {
        MCA_DATA_SOURCE: "supabase",
        SUPABASE_URL: `http://127.0.0.1:${MOCK}`,
        SUPABASE_PUBLISHABLE_KEY: "sb_publishable_mock",
        // Google sign-in returns here; the mock allows only this callback.
        SITE_URL: `http://localhost:${LIVE}`,
        GOOGLE_SIGN_IN: "on",
      },
      reuseExistingServer: !process.env.CI,
    },
    {
      command: "node tests/e2e/mock-supabase.mjs",
      url: `http://127.0.0.1:${MOCK_BOARDS}/health`,
      env: { MOCK_SUPABASE_PORT: String(MOCK_BOARDS), MOCK_BOARDS: "1" },
      reuseExistingServer: !process.env.CI,
    },
    {
      command: `npx next start -p ${LIVE_BOARDS}`,
      url: `http://localhost:${LIVE_BOARDS}/sign-in`,
      env: {
        MCA_DATA_SOURCE: "supabase",
        SUPABASE_URL: `http://127.0.0.1:${MOCK_BOARDS}`,
        SUPABASE_PUBLISHABLE_KEY: "sb_publishable_mock",
        SITE_URL: `http://localhost:${LIVE_BOARDS}`,
      },
      reuseExistingServer: !process.env.CI,
    },
    {
      command: `npx next start -p ${LIVE_GUEST}`,
      url: `http://localhost:${LIVE_GUEST}/sign-in`,
      env: {
        MCA_DATA_SOURCE: "supabase",
        SUPABASE_URL: `http://127.0.0.1:${MOCK}`,
        SUPABASE_PUBLISHABLE_KEY: "sb_publishable_mock",
        // The stand-in's shared guest account; its password is typed in the test, never set here.
        GUEST_EMAIL: "guest@example.com",
      },
      reuseExistingServer: !process.env.CI,
    },
    // The tutor: a stand-in for Supabase with the chat tables and functions, the fake Anthropic API, and the app on
    // 3120 pointed at both. TUTOR_FAKE_URL is honoured only with VERCEL unset; the key is the fake's, not a real one.
    {
      command: "node tests/e2e/mock-supabase.mjs",
      url: `http://127.0.0.1:${MOCK_TUTOR}/health`,
      // Google's stand-in returns only to the tutor server, so an invited reader can sign in there.
      env: { MOCK_SUPABASE_PORT: String(MOCK_TUTOR), MOCK_TUTOR: "1", MOCK_ALLOWED_REDIRECTS: `http://localhost:${LIVE_TUTOR}/auth/callback` },
      reuseExistingServer: !process.env.CI,
    },
    {
      command: `node tests/e2e/mock-anthropic.mjs ${FAKE_ANTHROPIC}`,
      url: `http://127.0.0.1:${FAKE_ANTHROPIC}/__requests`,
      reuseExistingServer: !process.env.CI,
    },
    {
      command: `npx next start -p ${LIVE_TUTOR}`,
      url: `http://localhost:${LIVE_TUTOR}/sign-in`,
      env: {
        MCA_DATA_SOURCE: "supabase",
        SUPABASE_URL: `http://127.0.0.1:${MOCK_TUTOR}`,
        SUPABASE_PUBLISHABLE_KEY: "sb_publishable_mock",
        SITE_URL: `http://localhost:${LIVE_TUTOR}`,
        GOOGLE_SIGN_IN: "on",
        TUTOR_FAKE_URL: `http://127.0.0.1:${FAKE_ANTHROPIC}`,
        ANTHROPIC_API_KEY: "fake-key",
        // The shared guest, so the day page's tutor offer is shown to be the owner's alone (its password is typed in
        // the test, never set here).
        GUEST_EMAIL: "guest@example.com",
      },
      reuseExistingServer: !process.env.CI,
    },
    {
      command: `npx next start -p ${BROKEN}`,
      url: `http://localhost:${BROKEN}/sign-in`,
      env: { MCA_DATA_SOURCE: "supabase" },
      reuseExistingServer: !process.env.CI,
    },
    ...([
      [WITHHELD_RENDER, "render_problems"], [WITHHELD_VALIDATOR, "validator_errors"],
      [V5_ORDINARY, "v5_ordinary"], [V5_GUARD, "v5_guard"], [CAUSES, "causes"],
    ] as const).map(([port, sample]) => ({
      command: `npx next start -p ${port}`,
      url: `http://localhost:${port}/days`,
      env: { MCA_DATA_SOURCE: "fixtures", MCA_WRITTEN_SAMPLE: sample },
      reuseExistingServer: !process.env.CI,
    })),
    ...([[GLANCE_STALE_MISSING, "glance_stale_missing"], [NO_DISPLAY, "no_display"], [EVENTS_DAY, "events_day"], [VIX_SPANS, "vix_spans"],
      [EVENTS_LINKS_ERROR, "events_day_links_error"], [EVENTS_LINKS_SIDES, "events_day_links_sides"], [LINKED_DAY, "linked_day"]] as const).map(([port, sample]) => ({
      command: `npx next start -p ${port}`,
      url: `http://localhost:${port}/days`,
      env: { MCA_DATA_SOURCE: "fixtures", MCA_PACK_SAMPLE: sample },
      reuseExistingServer: !process.env.CI,
    })),
    ...([[LIBRARY_LINKS, "links"], [LIBRARY_LINKS_ERROR, "links_error"], [LIBRARY_LINKS_SIDES, "links_sides"],
      [LIBRARY_NOTES, "notes"]] as const).map(([port, sample]) => ({
      command: `npx next start -p ${port}`,
      url: `http://localhost:${port}/days`,
      env: { MCA_DATA_SOURCE: "fixtures", MCA_LIBRARY_SAMPLE: sample },
      reuseExistingServer: !process.env.CI,
    })),
    {
      command: `npx next start -p ${INDUSTRIES_V4}`,
      url: `http://localhost:${INDUSTRIES_V4}/days`,
      env: { MCA_DATA_SOURCE: "fixtures", MCA_INDUSTRIES_SAMPLE: "v4" },
      reuseExistingServer: !process.env.CI,
    },
  ],
});
