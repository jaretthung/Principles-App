import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import fixtures from "@/fixtures/briefs.json";
import eventFixture from "@/fixtures/event-explainers.json";
import type { Brief } from "@/lib/types";

// Unit 8b: the day view starts its three other reads together (the board's drivers, the day list, the library) and
// awaits each where it always did. What a failure does must not change: the day list's failure fails the page at its
// own await, a library failure (none today: guarded() never rejects, so it is forced here) surfaces only where the
// library is awaited, and a read left unawaited because the page failed first is never an unhandled rejection.

// Plain functions with counters, not vi.fn: a spy attaches its own handler to each promise it returns (to record how it
// settled), which would hide the very unhandled rejection the tests below look for.
type Drivers = ReadonlyMap<string, string>;
type Nav = { older: string | null; newer: string | null };
const calls = { drivers: 0, nav: 0, library: 0 };
const impl = {
  drivers: async (): Promise<Drivers> => new Map(),
  nav: async (): Promise<Nav> => ({ older: null, newer: null }),
  library: async (): Promise<unknown> => ({ state: "unavailable" }),
};
const reset = () => {
  Object.assign(calls, { drivers: 0, nav: 0, library: 0 });
  impl.drivers = async () => new Map();
  impl.nav = async () => ({ older: null, newer: null });
  impl.library = async () => ({ state: "unavailable" });
};
const counts = () => [calls.drivers, calls.nav, calls.library];
vi.mock("@/lib/boards-read", async (orig) => ({
  ...(await orig<typeof import("@/lib/boards-read")>()),
  industryDrivers: () => { calls.drivers++; return impl.drivers(); },
  readLibrary: () => { calls.library++; return impl.library(); },
}));
vi.mock("@/lib/briefs", async (orig) => ({
  ...(await orig<typeof import("@/lib/briefs")>()),
  neighbours: () => { calls.nav++; return impl.nav(); },
}));

const { DayView } = await import("@/components/DayView");
const plain = fixtures.briefs[0] as unknown as Brief;
// The stand-in's events day: the same brief with the release explainers on it, so the library is read.
const withRelease = { ...plain, data_pack: { ...plain.data_pack, event_explainers: eventFixture.event_explainers } } as unknown as Brief;
// The same day with no Markets today strip, so the drivers are not read.
const noStrip = (b: Brief) => ({ ...b, data_pack: { ...b.data_pack, display: { ...(b.data_pack as { display?: object }).display, glance: undefined } } }) as unknown as Brief;
const view = (brief: Brief) => DayView({ brief, sp: {}, at: `/days/${brief.date}` });

/** Unhandled rejections raised while `run` runs and for a few turns of the event loop after it. */
async function unhandledDuring(run: () => Promise<unknown>): Promise<unknown[]> {
  const seen: unknown[] = [];
  const onUnhandled = (reason: unknown) => { seen.push(reason); };
  process.on("unhandledRejection", onUnhandled);
  try {
    await run().catch(() => {});
    for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 10));
  } finally {
    process.off("unhandledRejection", onUnhandled);
  }
  return seen;
}

describe("the day view's reads, started together (unit 8b)", () => {
  beforeEach(() => {
    vi.stubEnv("MCA_DATA_SOURCE", "fixtures");
    reset();
  });
  afterEach(() => vi.unstubAllEnvs());

  it("reads each under the same condition as before: drivers only with a strip, the library only with a release", async () => {
    expect(plain.data_pack.event_explainers?.items ?? []).toHaveLength(0);
    for (const [brief, d, l] of [[withRelease, 1, 1], [plain, 1, 0], [noStrip(withRelease), 0, 1], [noStrip(plain), 0, 0]] as const) {
      reset();
      await view(brief);
      expect(counts(), brief.data_pack.event_explainers ? "with a release" : "no release").toEqual([d, 1, l]);
    }
  });

  it("starts the three before awaiting any of them", async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    impl.drivers = async () => { await gate; return new Map(); };
    const page = view(withRelease);
    await new Promise((r) => setTimeout(r, 10));
    // The drivers have not answered, and yet the day list and the library have been asked for.
    expect(counts()).toEqual([1, 1, 1]);
    release();
    await page;
  });

  it("a failing day list fails the page at its own await, with its own error, and nothing is left unhandled", async () => {
    const listError = new Error("Could not load the day list");
    impl.nav = async () => { throw listError; };
    // Forced: the library read fails too, after the page has already failed, so nothing ever awaits it.
    impl.library = async () => { await new Promise((r) => setTimeout(r, 5)); throw new Error("forced library failure"); };
    let caught: unknown;
    const unhandled = await unhandledDuring(async () => { caught = await view(withRelease).then(() => null, (e) => e); });
    expect(caught).toBe(listError);
    expect(calls.library, "the library read had started").toBe(1);
    expect(unhandled).toEqual([]);
  });

  it("a library read that fails (forced) surfaces where the library is awaited, and nowhere else", async () => {
    const libError = new Error("forced library failure");
    impl.library = async () => { throw libError; };
    let caught: unknown;
    const unhandled = await unhandledDuring(async () => { caught = await view(withRelease).then(() => null, (e) => e); });
    expect(caught).toBe(libError);
    expect(unhandled).toEqual([]);
    // A day with no release never reads it, so the same failure cannot reach that page.
    calls.library = 0;
    await expect(view(plain)).resolves.toBeTruthy();
    expect(calls.library).toBe(0);
  });

  it("a drivers read that fails (forced) surfaces at its await, before the day list's", async () => {
    const driversError = new Error("forced drivers failure");
    impl.drivers = async () => { throw driversError; };
    impl.nav = async () => { throw new Error("Could not load the day list"); };
    let caught: unknown;
    const unhandled = await unhandledDuring(async () => { caught = await view(withRelease).then(() => null, (e) => e); });
    expect(caught).toBe(driversError);
    expect(unhandled).toEqual([]);
  });
});
