import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";

// WebKit has no Chromium DevTools protocol: page.context().newCDPSession() throws there. The WebKit projects leave out
// tests tagged @cdp (grepInvert); this makes the tag impossible to forget. Every test in a spec the WebKit projects
// run that opens a CDP session must carry the tag, and no other file under tests/ (a helper) may open one at all.
const TESTS = join(__dirname, "..");
const E2E = join(TESTS, "e2e");
// Both ways Playwright opens a Chromium DevTools session: on a page's context, and on the browser.
const CDP = /\bnew(Browser)?CDPSession\b/;

async function webkitSpecs(): Promise<string[]> {
  vi.resetModules();
  vi.stubEnv("PLAYWRIGHT_WEBKIT", "1");
  const projects = ((await import("@/playwright.config")).default.projects ?? []) as { name?: string; testMatch?: unknown }[];
  vi.unstubAllEnvs();
  const matches = projects.filter((p) => /webkit/.test(p.name ?? "")).map((p) => p.testMatch as RegExp);
  expect(matches.length).toBe(2);
  return readdirSync(E2E).filter((f) => f.endsWith(".spec.ts") && matches.some((m) => m.test(f)));
}

/** Each test( call in a file: its header (up to the test body's arrow) and its text up to the next test( call. */
function tests(src: string): { header: string; body: string }[] {
  const starts = [...src.matchAll(/\btest\(/g)].map((m) => m.index!);
  return starts.map((s, i) => {
    const text = src.slice(s, starts[i + 1] ?? src.length);
    return { header: text.slice(0, text.indexOf("=>") + 2), body: text };
  });
}

describe("tests the WebKit projects run never open a CDP session untagged", () => {
  it("each test that opens a CDP session (newCDPSession, newBrowserCDPSession) is tagged @cdp, and none sits outside a test", async () => {
    const specs = await webkitSpecs();
    expect(specs.sort()).toEqual(["account-header.spec.ts", "card-bar.spec.ts", "day-layout.spec.ts", "day-links.spec.ts", "first-drawing.spec.ts", "industries-columns.spec.ts", "large-text.spec.ts", "practice-answer.spec.ts", "recorded-line.spec.ts", "sheet-hydration.spec.ts"]);
    for (const f of specs) {
      const src = readFileSync(join(E2E, f), "utf8");
      const first = src.search(/\btest\(/);
      expect(CDP.test(src.slice(0, first)), `${f}: a CDP session opened outside a test`).toBe(false);
      for (const t of tests(src)) {
        if (CDP.test(t.body)) expect(t.header, `${f}: ${t.header.slice(0, 90)}`).toContain('tag: "@cdp"');
      }
    }
  });

  it("no file under tests/ but a spec opens a CDP session, so none can open one for an untagged test", () => {
    // A helper that opened a session would do it for whichever test called it, tagged or not; the check above reads
    // only the specs' own text. So the session is opened in the test itself, where its tag can be seen. The WebKit
    // specs import only packages, helpers under tests/, and fixture JSON (no code), so all of tests/ is the scope.
    // This file is left out: it names the two calls only to look for them.
    const helpers: string[] = [];
    const walk = (dir: string) => {
      for (const e of readdirSync(dir, { withFileTypes: true })) {
        const at = join(dir, e.name);
        if (e.isDirectory()) walk(at);
        else if (!e.name.endsWith(".spec.ts") && at !== __filename) helpers.push(at);
      }
    };
    walk(TESTS);
    expect(helpers.length).toBeGreaterThan(0);
    const opening = helpers.filter((h) => CDP.test(readFileSync(h, "utf8"))).map((h) => h.slice(TESTS.length + 1));
    expect(
      opening,
      "a helper opens a CDP session: move the call into the test and tag the test @cdp, or the WebKit projects will run it and fail",
    ).toEqual([]);
  });
});
