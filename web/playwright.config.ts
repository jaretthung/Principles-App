import { defineConfig, devices } from "@playwright/test";

// One build, served three ways, because the data source is read at request time:
//   3100  fixtures (the reading view's tests, unchanged)
//   3101  live mode against a local stand-in for Supabase (the sign-in tests)
//   3102  live mode with a setting missing (must refuse to show anything)
const FIXTURES = 3100;
const LIVE = 3101;
const BROKEN = 3102;
const MOCK = 54399;

const desktop = { ...devices["Desktop Chrome"], viewport: { width: 1280, height: 900 } };
const narrow = { ...devices["Desktop Chrome"], viewport: { width: 320, height: 720 } };
const LIVE_SPEC = /sign-in\.spec\.ts/;

export default defineConfig({
  testDir: "tests/e2e",
  fullyParallel: true,
  reporter: [["list"]],
  use: { baseURL: `http://localhost:${FIXTURES}`, trace: "off" },
  projects: [
    { name: "desktop", testIgnore: LIVE_SPEC, use: desktop },
    { name: "mobile-320", testIgnore: LIVE_SPEC, use: narrow },
    { name: "desktop-dark", testIgnore: LIVE_SPEC, use: { ...desktop, colorScheme: "dark" } },
    { name: "live-desktop", testMatch: LIVE_SPEC, use: { ...desktop, baseURL: `http://localhost:${LIVE}` } },
    { name: "live-320", testMatch: LIVE_SPEC, use: { ...narrow, baseURL: `http://localhost:${LIVE}` } },
    { name: "live-dark", testMatch: LIVE_SPEC, use: { ...desktop, colorScheme: "dark", baseURL: `http://localhost:${LIVE}` } },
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
      },
      reuseExistingServer: !process.env.CI,
    },
    {
      command: `npx next start -p ${BROKEN}`,
      url: `http://localhost:${BROKEN}/sign-in`,
      env: { MCA_DATA_SOURCE: "supabase" },
      reuseExistingServer: !process.env.CI,
    },
  ],
});
