import { afterEach, describe, expect, it, vi } from "vitest";

// The WebKit smoke projects exist only where build's e2e-webkit job sets PLAYWRIGHT_WEBKIT=1. Everywhere else (the
// nightly run, which runs every project with Chromium alone installed, and a local full run) they must not exist.
type Project = { name?: string; testMatch?: unknown; grepInvert?: unknown };
async function projects(flag: string | undefined): Promise<Project[]> {
  vi.resetModules();
  if (flag === undefined) vi.stubEnv("PLAYWRIGHT_WEBKIT", undefined as unknown as string);
  else vi.stubEnv("PLAYWRIGHT_WEBKIT", flag);
  return ((await import("@/playwright.config")).default.projects ?? []) as Project[];
}

describe("the Playwright projects", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("without PLAYWRIGHT_WEBKIT=1: no WebKit project, and nothing else changes", async () => {
    for (const flag of [undefined, "", "0", "true"]) {
      const names = (await projects(flag)).map((p) => p.name ?? "");
      expect(names.filter((n) => /webkit/i.test(n)), `PLAYWRIGHT_WEBKIT=${flag}`).toEqual([]);
    }
    const off = (await projects(undefined)).map((p) => p.name);
    const on = (await projects("1")).map((p) => p.name);
    expect(on.slice(0, off.length)).toEqual(off);
  });

  it("with PLAYWRIGHT_WEBKIT=1: webkit and webkit-320, on the smoke specs, without the @cdp tests, none named *-desktop", async () => {
    const wk = (await projects("1")).filter((p) => /webkit/i.test(p.name ?? ""));
    expect(wk.map((p) => p.name)).toEqual(["webkit", "webkit-320"]);
    for (const p of wk) {
      expect(String(p.testMatch)).toBe(String(/(day-layout|sheet-hydration)\.spec\.ts/));
      expect(String(p.grepInvert)).toBe(String(/@cdp/));
      expect(p.name).not.toMatch(/-desktop$/);
    }
  });
});
