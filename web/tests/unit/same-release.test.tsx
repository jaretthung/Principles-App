import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { createClient as realClient } from "@supabase/supabase-js";
import sample from "@/fixtures/events-day-synthetic.json";
import names from "@/data/instruments.json";
import { EVENT_ID_SLOTS, explainersOf } from "@/lib/events";
import { mediumDate } from "@/lib/format";
import { RELEASE_DAYS_SELECT, releaseDaysFromRows, releaseRowOfPack, type ReleaseDay } from "@/lib/release-days";
import type { Brief, EventExplainer, ExplainerOutcome } from "@/lib/types";

/* The other days one release stood on, last on its event and last under the answer of "Name the usual moves". Every row
   below is made up: no release stands on two of the stored samples' days. A date and the figure as printed, and never a
   move, a cause or a verdict: each of those days still asks its question. */

vi.mock("server-only", () => ({}));
vi.mock("next/navigation", async (orig) => ({
  ...(await orig<typeof import("next/navigation")>()),
  useSearchParams: () => new URLSearchParams(), usePathname: () => "/", useRouter: () => ({ refresh() {}, push() {}, replace() {} }),
}));
type Read = (key: string, days: number, except: string) => Promise<ReleaseDay[]>;
const store = vi.hoisted(() => ({ read: null as unknown, asked: [] as unknown[][], reader: true, live: false, urls: [] as string[], answer: "[]", status: 200 }));
vi.mock("@/lib/auth", async (orig) => ({
  ...(await orig<typeof import("@/lib/auth")>()), requireReader: async () => { if (!store.reader) throw new Error("to sign in"); return { kind: "invited" }; },
}));
vi.mock("@/lib/config", async (orig) => {
  const own = await orig<typeof import("@/lib/config")>();
  return { ...own, readConfig: () => (store.live ? { mode: "supabase" } : own.readConfig()) };
});
// The client itself, so that the address measured is the one it sends.
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => {
    const db = realClient("https://abcdefghijklmnopqrst.supabase.co", "test", { global: { fetch: async (u) => {
      store.urls.push(String(u));
      return new Response(store.answer, { status: store.status, headers: { "content-type": "application/json" } });
    } } });
    return { from: (t: string) => db.from(t) };
  },
}));
vi.mock("@/lib/briefs", async (orig) => {
  const own = await orig<typeof import("@/lib/briefs")>();
  return { ...own, briefReleasesOf: (...a: Parameters<Read>) => { store.asked.push(a); return ((store.read as Read | null) ?? own.briefReleasesOf)(...a); } };
});
const { briefReleasesOf } = await vi.importActual<typeof import("@/lib/briefs")>("@/lib/briefs");
const { sameRelease, SAME_RELEASE_DAYS, SAME_RELEASE_MS } = await import("@/lib/same-release");
const { SameRelease } = await import("@/components/SameRelease");
const { DayView } = await import("@/components/DayView");

const day = sample.briefs[0] as unknown as Brief;
const items = explainersOf(day.data_pack)!.items;
const event = (id: string) => items.find((e) => e.id.startsWith(id))!;
const CPI = event("cpi-"), ADI = event("earnings-adi-"), FED = event("fomc-"), WITHHELD = event("new-survey-");
const printed = (first_print: number, previous: number, more = {}): ExplainerOutcome =>
  ({ headline: "CPILFESL", rows: [{ series: "CPILFESL", name: "Core CPI, m/m", units: "%", first_print, previous, ...more }] });
const cpi = (date: string, outcome: ExplainerOutcome | null = printed(0.5, 0.4)): ReleaseDay => ({ date, id: `cpi-${date}`, outcome });
const adi = (date: string, own = date, eps: number | null = 2): ReleaseDay => ({ date, id: `earnings-adi-${own}`, outcome: { headline: "EPS", eps_actual: eps, eps_estimate: 1.5 } });
const ask = async (e: EventExplainer, rows: ReleaseDay[], to: "event" | "practice" = "event") => {
  store.read = async (_k: string, n: number) => rows.slice(0, n);
  const got = await sameRelease(e, items, day.date, to);
  if (got?.state !== "ok") throw new Error("unread");
  return got;
};
const html = (other: Awaited<ReturnType<typeof ask>>, again = false) => renderToStaticMarkup(<SameRelease other={other} headingId="x" again={again} />);

let warn: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  vi.stubEnv("MCA_DATA_SOURCE", "fixtures");
  Object.assign(store, { read: null, asked: [], reader: true, live: false, urls: [], answer: "[]", status: 200 });
  warn = vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => { warn.mockRestore(); vi.useRealTimers(); vi.unstubAllEnvs(); });

describe("the other days one release stood on", () => {
  it("are asked for by the event's own key, and listed newest first with the figure as printed and where each leads", async () => {
    const got = await ask(CPI, [cpi("2023-11-14"), cpi("2023-10-12", printed(0.25, 0.3, { previous_now: 0.35, revision: 0.05 }))]);
    expect(store.asked).toEqual([["CPI", SAME_RELEASE_DAYS, day.date]]);
    expect(got).toEqual({ state: "ok", of: "release", more: false, days: [
      { date: "2023-11-14", href: "/days/2023-11-14?event=cpi-2023-11-14", figure: "Core CPI, m/m: 0.5% (previous 0.4%)", out: null },
      { date: "2023-10-12", href: "/days/2023-10-12?event=cpi-2023-10-12", figure: "Core CPI, m/m: 0.25% (previous 0.3%, revised to 0.35%)", out: null },
    ] });
    expect((await ask(CPI, [cpi("2023-11-14")], "practice")).days[0]!.href).toBe("/days/2023-11-14/practice/cpi-2023-11-14");
  });

  it("no figure is said to be missing, except where code reads none; an event that did not pass has no list and no read", async () => {
    expect((await ask(FED, [{ date: "2023-11-01", id: "fomc-2023-11-01", outcome: FED.outcome! }])).days[0]!.figure).toBeNull();
    for (const o of [null, { headline: "CPILFESL", rows: [] }, printed(null as never, 0.4)]) {
      expect((await ask(CPI, [cpi("2023-11-14", o)])).days[0]!.figure).toBe("No figure stored");
    }
    expect((await ask(ADI, [adi("2023-11-21", "2023-11-21", null)])).days[0]!.figure).toBe("No figure stored");
    store.asked = [];
    expect(await sameRelease(WITHHELD, items, day.date, "event")).toBeNull();
    expect(store.asked).toEqual([]);
  });

  it("a result that stands on two days is one line, on the day it moved on; alone, the evening it came out stands", async () => {
    const got = await ask(ADI, [adi("2023-08-23", "2023-08-22"), adi("2023-08-22"), adi("2023-05-23")]);
    expect(got.days.map((d) => [d.date, d.out])).toEqual([["2023-08-23", "reported Aug 22, 2023"], ["2023-05-23", null]]);
    expect(got.days[0]!.figure).toBe("EPS $2.00; the provider’s estimate $1.50");
    expect((await ask(ADI, [adi("2023-08-22")])).days.map((d) => d.date)).toEqual(["2023-08-22"]);
    expect((await ask(CPI, [cpi("2023-04-10"), { ...cpi("2023-04-10"), id: "cpi-2023-04-07" }])).days.map((d) => d.out)).toEqual([null, "released Apr 7, 2023"]);
  });

  it("what the open day holds is not listed: the event itself on its other day, and another of the same key", async () => {
    expect((await ask(ADI, [{ ...adi("2023-12-18"), id: ADI.id }, adi("2023-08-22")])).days.map((d) => d.date)).toEqual(["2023-08-22"]);
  });

  it("five at most, and it says so, also where every result stands on two days and the open one too", async () => {
    const eve = (i: number) => `2023-${String(11 - i).padStart(2, "0")}-20`, next = (i: number) => eve(i).replace(/20$/, "21");
    const pairs = (n: number) => [{ ...adi("2023-12-18"), id: ADI.id }, ...Array.from({ length: n }, (_, i) => [adi(next(i), eve(i)), adi(eve(i))]).flat()];
    const six = await ask(ADI, pairs(6));
    expect(six.days.map((d) => d.date)).toEqual([0, 1, 2, 3, 4].map(next));
    expect(html(six)).toContain("The five newest are shown.");
    const five = await ask(ADI, pairs(5));
    expect(five.days).toHaveLength(5);
    expect(html(five)).not.toContain("newest");
  });

  it("read late or not at all, they are said to be unavailable, never that there are none; none draws nothing", async () => {
    vi.useFakeTimers();
    store.read = () => new Promise(() => {});
    const late = sameRelease(CPI, items, day.date, "event");
    await vi.advanceTimersByTimeAsync(SAME_RELEASE_MS);
    expect(await late).toEqual({ state: "unread" });
    store.read = async () => { throw new Error("down"); };
    const failed = (await sameRelease(CPI, items, day.date, "event"))!;
    expect(renderToStaticMarkup(<SameRelease other={failed} headingId="x" />)).toContain("Other days: not available right now.");
    expect(html(await ask(CPI, []))).toBe("");
  });
});

describe("on the page", () => {
  const view = async (sp: Record<string, string>) => renderToStaticMarkup(await DayView({ brief: day, sp, at: `/days/${day.date}` } as never));

  it("last on the open event, in view while the chain waits; a day with no event open, or a card, asks nothing", async () => {
    store.read = async () => [cpi("2023-11-14")];
    const page = await view({ event: CPI.id });
    expect(store.asked).toHaveLength(1);
    const panel = /<article class="event-detail".*?<\/article>/s.exec(page)![0];
    expect(panel).toMatch(/data-testid="same-release".*This release on other days.*Core CPI, m\/m: 0\.5% \(previous 0\.4%\)<\/span><\/li><\/ul><\/section><\/article>$/s);
    store.asked = [];
    await view({});
    await view({ card: day.data_pack.cards[0]!.id! });
    await view({ event: WITHHELD.id });
    expect(store.asked).toEqual([]);
  });

  it("under the answer it asks for another try, and a company's are called results", async () => {
    const again = html(await ask(ADI, [adi("2023-08-22")], "practice"), true);
    expect(again).toContain("Try it on another day");
    expect(again).toContain("These results on other days.");
    expect(again).toContain(`>${mediumDate("2023-08-22")}<`);
  });
});

describe("the live read", () => {
  const live = async (key: string) => { store.live = true; return briefReleasesOf(key, SAME_RELEASE_DAYS, day.date); };

  it("asks, as the reader, for the days whose events hold the key: its key, id, status and figures, and nothing that answers the day", async () => {
    store.answer = JSON.stringify([{ date: "2023-11-14", i0: "jobs-2023-11-14", k0: "JOBS", s0: "pass", o0: {}, i3: "cpi-2023-11-14", k3: "CPI", s3: "pass", o3: printed(0.5, 0.4),
      i4: "cpi-2023-11-13", k4: "CPI", s4: "withheld", o4: null, i5: "core-cpi-2023-11-14", k5: "CORE CPI", s5: "pass", o5: null }]);
    expect(await live("CPI")).toEqual([cpi("2023-11-14")]);
    const q = new URL(store.urls[0]!).searchParams;
    expect(q.get("data_pack->event_explainers->items")).toBe('cs.[{"event_key":"CPI"}]');
    expect([q.get("date"), q.get("order"), q.get("limit")]).toEqual([`neq.${day.date}`, "date.desc", String(SAME_RELEASE_DAYS)]);
    const fields = new Set(q.get("select")!.split(",").slice(1).map((c) => c.replace(/^.*->>?/, "")));
    expect([...fields].sort()).toEqual(["event_key", "id", "outcome", "status"]);
    expect(RELEASE_DAYS_SELECT.split(",")).toHaveLength(1 + 4 * EVENT_ID_SLOTS);
  });

  it("its address stays well under the 8,000 characters the client warns at, for the longest key", async () => {
    const longest = names.instruments.map((r) => `EARNINGS:${r.ticker}`).concat("INDUSTRIAL_PRODUCTION").sort((a, b) => b.length - a.length)[0]!;
    await live(longest);
    expect(store.urls).toHaveLength(1);
    expect(store.urls[0]!.length).toBeLessThan(7000);
  });

  it("a failed read is an error, never an empty list; and nothing is asked for someone who may not read", async () => {
    store.status = 500; store.answer = JSON.stringify({ code: "57014", message: "statement timeout" });
    await expect(live("CPI")).rejects.toThrow("statement timeout");
    store.urls = []; store.reader = false;
    await expect(live("CPI")).rejects.toThrow("to sign in");
    expect(store.urls).toEqual([]);
  });

  it("a stored pack gives the same rows as the database", () => {
    expect(releaseDaysFromRows([releaseRowOfPack("2023-12-19", day.data_pack)], "CPI")).toEqual([{ date: "2023-12-19", id: CPI.id, outcome: CPI.outcome }]);
    expect(releaseDaysFromRows([releaseRowOfPack("2023-12-19", {} as never)], "CPI")).toEqual([]);
  });
});
