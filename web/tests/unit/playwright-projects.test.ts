import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

// The WebKit smoke projects exist only where build's e2e-webkit job sets PLAYWRIGHT_WEBKIT=1. Everywhere else (the
// nightly run, which runs every project with Chromium alone installed, and a local full run) they must not exist.
type Project = { name?: string; testMatch?: unknown; testIgnore?: unknown; grepInvert?: unknown };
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
      expect(String(p.testMatch)).toBe(String(/(day-layout|sheet-hydration|day-links|industries-columns|practice-answer|first-drawing|account-header|card-bar|large-text|recorded-line)\.spec\.ts/));
      expect(String(p.grepInvert)).toBe(String(/@cdp/));
      expect(p.name).not.toMatch(/-desktop$/);
    }
  });
});

// The pull request's e2e job runs only the projects its --project flags select (.github/workflows/web.yml, read here,
// never edited from web/). Its rule: every spec file runs at least once there. A project outside that selection runs
// only in the nightly job, so it must be on this list, with the reason; anything else is a project a pull request
// never runs (reviewer F1 on jaretthung/Principles-App#56: "tutor-live" was one).
const NIGHTLY_ONLY: Record<string, string> = {
  webkit: "only under PLAYWRIGHT_WEBKIT=1, in build's e2e-webkit job",
  "webkit-320": "only under PLAYWRIGHT_WEBKIT=1, in build's e2e-webkit job",
};
// The 320 and dark variants wait for the nightly (web.yml: "desktop-dark and the other 320 variants wait for the
// nightly"). Each names its twin in the selection, which runs the same spec files.
const VARIANT_OF: Record<string, string> = {
  "desktop-dark": "desktop",
  "live-320": "live-desktop",
  "live-dark": "live-desktop",
  "withheld-320": "withheld-desktop",
  "v5-320": "v5-desktop",
  "v5-dark": "v5-desktop",
  "samples-320": "samples-desktop",
  "events-320": "events-desktop",
  "events-dark": "events-desktop",
  "links-320": "links-desktop",
  "notes-320": "notes-desktop",
  "causes-320": "causes-desktop",
  "ind4-320": "ind4-desktop",
};

/**
 * The --project values of one job's `playwright test` line in web.yml: the job's block runs from its `  name:` line to
 * the next line at the jobs' indent. web.yml has two such lines (the e2e job's, and the e2e-webkit job's since 3110a00).
 */
function jobSelection(job: string): string[] {
  const lines = readFileSync(resolve(__dirname, "../../../.github/workflows/web.yml"), "utf8").split("\n");
  const start = lines.indexOf(`  ${job}:`);
  expect(start, `the ${job} job in web.yml`).toBeGreaterThanOrEqual(0);
  const next = lines.findIndex((l, i) => i > start && /^  \S/.test(l));
  const runs = lines.slice(start + 1, next === -1 ? undefined : next).filter((l) => /playwright test/.test(l) && /--project/.test(l));
  expect(runs, `one playwright test line with --project in the ${job} job`).toHaveLength(1);
  return [...runs[0]!.matchAll(/--project\s+(?:'([^']+)'|"([^"]+)"|(\S+))/g)].map((m) => m[1] ?? m[2] ?? m[3]!);
}
/** The pull request's Chromium e2e job: the selection this file's rule is about. */
const prSelection = () => jobSelection("e2e");

/** Playwright's --project match: the name, case-insensitive, with * as any run of characters. */
const selects = (pattern: string, name: string) =>
  new RegExp(`^${pattern.split("*").map((p) => p.replace(/[.+?^${}()|[\]\\]/g, "\\$&")).join(".*")}$`, "i").test(name);

const asList = (v: unknown): RegExp[] => (v === undefined ? [] : (Array.isArray(v) ? v : [v]) as RegExp[]);
/** Whether a project runs a spec file: its testMatch (every spec when it has none), less its testIgnore. */
function runs(p: Project, file: string): boolean {
  const match = asList(p.testMatch);
  return (match.length === 0 || match.some((r) => r.test(file))) && !asList(p.testIgnore).some((r) => r.test(file));
}

describe("the servers the tests start", () => {
  // Linux takes an outgoing connection's port from 32768 to 60999: one of ours up there can be taken at the start.
  it("each has a port of its own, below that range", async () => {
    vi.resetModules();
    const servers = [(await import("@/playwright.config")).default.webServer ?? []].flat();
    const ports = servers.map((s) => Number(new URL(s.url!).port));
    expect(ports.length).toBeGreaterThan(20);
    expect(ports.filter((p) => !(p >= 1024 && p < 32768))).toEqual([]);
    expect(new Set(ports).size).toBe(ports.length);
  });
});

describe("the pull request's e2e selection", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("reads web.yml's selection: *-desktop, desktop and mobile-320", () => {
    expect(prSelection()).toEqual(["*-desktop", "desktop", "mobile-320"]);
  });

  it("the e2e-webkit job runs exactly the projects listed as outside the e2e job", () => {
    expect([...jobSelection("e2e-webkit")].sort()).toEqual(Object.keys(NIGHTLY_ONLY).sort());
  });

  it("every project is in that selection, a listed variant of a selected twin, or on the nightly-only list", async () => {
    const sel = prSelection();
    const all = await projects("1");
    const names = all.map((p) => p.name ?? "");
    const outside = names.filter((n) => !sel.some((s) => selects(s, n)));
    expect(outside.sort()).toEqual([...Object.keys(VARIANT_OF), ...Object.keys(NIGHTLY_ONLY)].sort());
    const byName = new Map(all.map((p) => [p.name ?? "", p]));
    for (const [variant, twin] of Object.entries(VARIANT_OF)) {
      expect(sel.some((s) => selects(s, twin)), `${twin} is selected`).toBe(true);
      const [v, t] = [byName.get(variant)!, byName.get(twin)!];
      expect([variant, String(v.testMatch), String(v.testIgnore)]).toEqual([variant, String(t.testMatch), String(t.testIgnore)]);
    }
  });

  it("every spec file runs in at least one project the pull request selects", async () => {
    const sel = prSelection();
    const picked = (await projects(undefined)).filter((p) => sel.some((s) => selects(s, p.name ?? "")));
    const dir = resolve(__dirname, "../e2e");
    const specs = readdirSync(dir).filter((f) => /\.spec\.[cm]?[jt]sx?$/.test(f));
    expect(specs.length).toBeGreaterThan(40);
    expect(specs.filter((f) => !picked.some((p) => runs(p, join(dir, f))))).toEqual([]);
  });

  it("the matcher reads a pattern as Playwright does", () => {
    expect(selects("*-desktop", "tutor-desktop")).toBe(true);
    expect(selects("*-desktop", "desktop")).toBe(false);
    expect(selects("*-desktop", "desktop-dark")).toBe(false);
    expect(selects("*-desktop", "tutor-live")).toBe(false);
    expect(selects("desktop", "Desktop")).toBe(true);
    expect(selects("mobile-320", "mobile-3200")).toBe(false);
  });
});
