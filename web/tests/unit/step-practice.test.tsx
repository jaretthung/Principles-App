/**
 * "Name the usual moves" (lib/step-practice.ts, app/days/[date]/practice/[event]): what the first screen may hold,
 * what the reply sets beside the reader's answer, which events are offered, and what is asked of a posted form. Read
 * against stored packs: the build session's day of releases (CPI, six markets, whose written brief carries a consensus
 * that turns the steps) and the real 2026-11-24.
 */
import { readFileSync } from "node:fs";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { EventDetail, Outcome } from "../../components/EventDetail";
import { StepPractice, lasting } from "../../components/StepPractice";
import { readingsOf, writtenOf } from "../../lib/day-events";
import { explainersOf, heldToday } from "../../lib/events";
import { calledOn } from "../../lib/names";
import { MAX_FORM_BYTES, STOPPED, refusePractice } from "../../lib/practice-guard";
import { PICKS, REASON_LIMIT, pickField, type PracticeState, type StepPick } from "../../lib/step-picks";
import { DIFFER, IN_LINE, NOT_OFFERED, NO_DIRECTION, SAME, TURNED, askedMarkets, heldMarkets, notOffered, readCall, shownOf } from "../../lib/step-practice";
import type { Brief, DataPack } from "../../lib/types";

const getBrief = vi.hoisted(() => vi.fn());
const briefReleasesOf = vi.hoisted(() => vi.fn());
const currentReader = vi.hoisted(() => vi.fn());
vi.mock("../../lib/briefs", () => ({ getBrief, briefReleasesOf }));
vi.mock("../../lib/auth", async (orig) => ({ ...(await orig<typeof import("../../lib/auth")>()), currentReader }));
import { showUsual } from "../../app/days/[date]/practice/[event]/actions";

const { liveWritten } = await vi.importActual<typeof import("../../lib/briefs")>("../../lib/briefs");

const json = (f: string) => JSON.parse(readFileSync(new URL(`../../fixtures/${f}`, import.meta.url), "utf8"));
const plain = (data_pack: DataPack, date: string): Brief => ({ date, status: "stats_only", data_pack, pack_hash: null, written: null }) as unknown as Brief;
const events = json("events-day-synthetic.json").briefs[0];
/** The day of releases by the pack alone (its stand-in reads CPI above), and with its written brief (a consensus: below). */
const releases = plain(events.data_pack, events.date);
const written = { ...releases, pack_hash: events.pack_hash, written: liveWritten(events) } as Brief;
const real = plain(json("pack-2026-11-24.real.json"), "2026-11-24");

function open(brief: Brief, id: string) {
  const pack = brief.data_pack;
  const section = explainersOf(pack)!;
  const e = section.items.find((x) => x.id.startsWith(id))!;
  const r = readingsOf(section, writtenOf(brief), { tickers: heldToday(pack) }).get(e.id)!;
  const called = calledOn(pack);
  const asked = askedMarkets(r, called);
  const show = (picks: Record<string, StepPick>, reason = "") => shownOf(e, r, section, picks, reason, called);
  return { section, e, r, called, asked, show, no: notOffered(e, r, pack) };
}
/** The day of releases with something about CPI's stored steps changed. */
function changed(change: (steps: NonNullable<ReturnType<typeof open>["e"]["chain"]>["steps"]) => void): Brief {
  const b = structuredClone(releases);
  change(explainersOf(b.data_pack)!.items.find((x) => x.id.startsWith("cpi-"))!.chain!.steps);
  return b;
}
const all = (asked: { instrument: string }[], v: StepPick) => Object.fromEntries(asked.map((m) => [m.instrument, v]));
const fields = (asked: { instrument: string }[], v: string) => Object.fromEntries(asked.map((m) => [pickField(m.instrument), v]));
const post = (date: string, event: string, more: Record<string, string>) => {
  const f = new FormData();
  for (const [k, v] of Object.entries({ date, event, ...more })) f.set(k, v);
  return f;
};
const IDLE: PracticeState = { status: "idle" };

describe("the first screen", () => {
  for (const [name, brief, id] of [["CPI on the stand-in", releases, "cpi-"], ["CPI on a consensus", written, "cpi-"], ["JOLTS", releases, "jolts"], ["jobless claims", releases, "jobless-claims"]] as const) {
    it(`${name}: holds no direction, sign, move, verdict or step`, () => {
      const { e, r, section, asked } = open(brief, id);
      expect(asked.length).toBeGreaterThan(2);
      // Everything the browser is given for it: the markets and the outcome.
      const html = renderToStaticMarkup(<Outcome e={e} r={r} sources={[]} quotes={false} />)
        + renderToStaticMarkup(<StepPractice here="/here" who="me" date="2026-01-01" event={e.id} markets={asked} flat="0.5" />) + JSON.stringify(asked);
      for (const s of r.steps) {
        expect(html).not.toContain(s.text);
        if (typeof s.observed?.move === "number") expect(html).not.toContain(Math.abs(s.observed.move).toFixed(2));
      }
      expect(html).not.toContain(e.chain!.if);
      expect(html).not.toContain(section.caveat);
      for (const m of asked) expect(Object.keys(m)).toEqual(["instrument", "label", "kind"]);
    });
  }

  it("asks every market the same four, says which is a yield, and that the answer is not saved", () => {
    const { e, asked } = open(releases, "cpi-");
    expect(asked.map((m) => [m.instrument, m.kind])).toEqual([
      ["DGS2", "yield"], ["TLT", "price"], ["UUP", "price"], ["GLD", "price"], ["QQQ", "price"], ["SPY", "price"],
    ]);
    const html = renderToStaticMarkup(<StepPractice here="/here" who="me" date="2026-01-01" event={e.id} markets={asked} flat="0.5" />);
    expect(html.match(/type="radio"/g)).toHaveLength(asked.length * PICKS.length);
    expect(html).not.toContain("checked");
    expect(html).toContain("Your answer is sent to this site to be set beside the usual moves. It is not saved: reloading or closing this page empties it.");
    // "Your calls" are recorded, so nothing here is named a call (the planner's ruling).
    expect(html.replace(/<[^>]+>/g, " ")).not.toMatch(/\bcalls?\b/i);
    // Words before picks: the reason stands above the first market (the planner's ruling).
    expect(html.indexOf("<textarea")).toBeLessThan(html.indexOf("<fieldset"));
  });

  it("leaves a news quote out of how it came out, and keeps its figure", () => {
    const { e, r } = open(written, "cpi-");
    expect(r.consensus?.quote).toBeTruthy();
    const html = (quotes: boolean) => renderToStaticMarkup(<Outcome e={e} r={r} sources={[]} quotes={quotes} />);
    expect(html(true)).toContain("event-quote");
    expect(html(false)).not.toContain("event-quote");
    expect(html(false)).toContain("The consensus forecast was");
  });
});

describe("the reply", () => {
  it("CPI, six markets: each keeps its own usual direction, and the answer stands beside it", () => {
    const { show, asked, r } = open(releases, "cpi-");
    const s = show(all(asked, "up"), "Hotter prices, higher rates.");
    expect(s.markets.map((m) => [m.instrument, m.you, m.usually])).toEqual([
      ["DGS2", "Up", "Up"], ["TLT", "Up", "Down"], ["UUP", "Up", "Up"], ["GLD", "Up", "Down"], ["QQQ", "Up", "Down"], ["SPY", "Up", "Down"],
    ]);
    expect(s.markets.map((m) => m.notes)).toEqual([[SAME], [DIFFER], [SAME], [DIFFER], [DIFFER], [DIFFER]]);
    expect(s.reason).toBe("Hotter prices, higher rates.");
    expect(s.turned).toBeNull();
    // The words-only first step stands among the general steps, never among the markets.
    expect(s.steps).toEqual(r.steps.map((x) => x.text));
    expect(s.steps).toHaveLength(7);
  });

  it("says which markets went the usual way that day and which did not, from code's own verdicts", () => {
    for (const brief of [releases, written]) {
      const { show, asked, r } = open(brief, "cpi-");
      const groups = show(all(asked, "up")).groups;
      const at = (words: string) => groups.find((g) => g.words.startsWith(words))?.markets.length ?? 0;
      const count = (v: string) => r.steps.filter((x) => x.instrument && x.verdict === v).length;
      expect([at("Went the usual way"), at("Went the other way"), at("Moved by under 0.5")]).toEqual([count("fits"), count("against"), count("flat")]);
      expect(groups.flatMap((g) => g.markets)).toHaveLength(asked.length);
      // It is the markets' account, not the reader's: the same whatever was answered.
      expect(show(all(asked, "down")).groups).toEqual(groups);
    }
  });

  it("an accepted consensus that turns the steps: the page reads what the event panel prints", () => {
    const pack = open(releases, "cpi-");
    const code = open(written, "cpi-");
    const usual = (o: typeof pack) => o.show(all(o.asked, "up")).markets.map((m) => m.usually);
    expect(usual(pack)).toEqual(["Up", "Down", "Up", "Down", "Down", "Down"]);
    expect(usual(code)).toEqual(["Down", "Up", "Down", "Up", "Up", "Up"]);
    expect(code.show(all(code.asked, "up")).turned).toBe(TURNED);
    const panel = renderToStaticMarkup(<EventDetail e={code.e} section={code.section} reading={code.r} />);
    expect([...panel.matchAll(/reading points (\w+)\./g)].map((m) => m[1])).toEqual(usual(code).map((w) => w.toLowerCase()));
  });

  it("a market with no usual direction: that is the answer, and its move is given without being called usual or not", () => {
    const { show, asked } = open(releases, "jolts");
    const spy = (v: StepPick) => show(all(asked, v)).markets.find((m) => m.instrument === "SPY")!;
    expect(spy("no fixed direction")).toMatchObject({ you: "Could go either way", usually: "No fixed direction", notes: [SAME, NO_DIRECTION] });
    expect(spy("up").notes).toEqual([DIFFER, NO_DIRECTION]);
    expect(spy("up").day).toMatch(/%$/);
    expect(show(all(asked, "up")).groups.find((g) => g.words === "Has no usual direction")?.markets).toHaveLength(1);
  });

  it("a result in line: little change is usual on every market with a direction", () => {
    const b = changed((steps) => {
      for (const s of steps) if (s.instrument) Object.assign(s, { expected: "little change", verdict: "not_judged", verdict_reason: "in line: no move expected either way" });
    });
    const { show, asked, no } = open(b, "cpi-");
    expect(no).toBeNull();
    const s = show(all(asked, "little change"));
    expect(s.markets.every((m) => m.notes[0] === SAME)).toBe(true);
    expect(s.turned).toBe(IN_LINE);
    expect(s.groups).toEqual([{ words: "Not judged: in line: no move expected either way", markets: asked.map((m) => m.label) }]);
  });

  it("an event out after the close: no move yet, and no account of the day", () => {
    const b = changed(() => {});
    const e = explainersOf(b.data_pack)!.items.find((x) => x.id.startsWith("cpi-"))!;
    e.state = "pending";
    for (const s of e.chain!.steps) if (s.instrument) s.observed = null;
    const { show, asked, no } = open(b, "cpi-");
    expect(no).toBeNull();
    const s = show(all(asked, "up"));
    expect(s.pending).toContain("next trading day");
    expect(s.groups).toEqual([]);
    expect(s.markets.every((m) => m.day === "No move yet" && m.swings === null)).toBe(true);
  });

  it("never says right or wrong, and counts nothing", () => {
    for (const id of ["cpi-", "jolts", "jobless-claims"]) {
      const { show, asked } = open(releases, id);
      for (const [v] of PICKS) {
        const { markets, groups, groupsHead } = show(all(asked, v));
        const words = [...markets.flatMap((m) => m.notes), ...groups.map((g) => g.words), groupsHead].join(" ");
        expect(words).not.toMatch(/\b(right|wrong|correct|well done|good|score|out of|of \d|chain|broke|calls?)\b/i);
      }
    }
  });
});

describe("which events are offered", () => {
  it("two or more markets with a direction: the releases read against something, and no company's results", () => {
    const offered = (b: Brief) => explainersOf(b.data_pack)!.items.filter((e) => open(b, e.id).no === null).map((e) => e.id.replace(/-\d{4}-.*/, ""));
    expect(offered(releases)).toEqual(["cpi", "jobless-claims", "jolts"]);
    expect(offered(real)).toEqual([]);
    expect(open(real, "earnings-adi").no).toBe("few");
    // A mixed reading and none at all.
    expect(open(releases, "jobs-").no).toBe("reading");
    expect(open(releases, "ppi-").no).toBe("reading");
  });

  it("a market whose price is held back is not asked, and is named; with too few left the event is not offered", () => {
    const held = (list: string[]) => changed((steps) => { for (const s of steps) if (s.instrument && list.includes(s.instrument)) Object.assign(s, { held_back: true, observed: null, verdict: "not_judged" }); });
    const one = open(held(["GLD"]), "cpi-");
    expect(one.asked.map((m) => m.instrument)).toEqual(["DGS2", "TLT", "UUP", "QQQ", "SPY"]);
    expect(heldMarkets(one.r, one.called)).toMatch(/GLD.*held back until confirmed/);
    expect(one.show(all(one.asked, "up")).markets.map((m) => m.instrument)).not.toContain("GLD");
    expect(open(held(["DGS2", "TLT", "UUP", "GLD", "QQQ"]), "cpi-").no).toBe("few");
    expect(heldMarkets(open(releases, "cpi-").r, calledOn({}))).toBeNull();
  });

  it("not a withheld event, a day known to miss data, or a day the size guard fired; one not recorded is offered", () => {
    const { e, r } = open(releases, "cpi-");
    const day = (complete: boolean | null) => ({ completeness: { complete, reasons: [] } }) as unknown as DataPack;
    expect([true, null, false].map((c) => notOffered(e, r, day(c)))).toEqual([null, null, "incomplete"]);
    expect(notOffered({ ...e, status: "fail" }, r, day(true))).toBe("withheld");
    expect(notOffered(e, { ...r, guard: { fired: true, text: "not judged: x" } }, day(true))).toBe("guard");
  });
});

describe("an answer kept for the visit", () => {
  const { asked, show, e } = open(releases, "cpi-");
  const reply = (over: object = {}, other: Parameters<typeof lasting>[0]["other"] = null) => ({ status: "shown" as const, shown: { ...show(all(asked, "up")), ...over }, other });

  it("the reply as it came, without a list that could not be read; not one for prices that have not moved yet", () => {
    const list = { state: "ok" as const, of: "release" as const, days: [], more: false };
    expect(lasting(reply({}, list))).toEqual(reply({}, list));
    expect(lasting(reply({}, { state: "unread" }))).toEqual(reply({}, null));
    expect(lasting(reply({ pending: "No move yet." }))).toBeUndefined();
  });

  it("drawing the page on the server keeps nothing: what it kept would be everybody's", () => {
    const set = vi.spyOn(Map.prototype, "set");
    renderToStaticMarkup(<StepPractice here="/here" who="me" date="2026-01-01" event={e.id} markets={asked} flat="0.5" />);
    const keys = set.mock.calls.map(([k]) => k);
    set.mockRestore();
    expect(keys.filter((k) => typeof k === "string" && k.includes("2026-01-01"))).toEqual([]);
  });
});

describe("the way there from the event's panel", () => {
  const LINK = /<a\b[^>]*>Name the usual moves[^<]*<\/a>/g;
  const panel = (brief: Brief, id: string, over: Partial<Parameters<typeof EventDetail>[0]> = {}) => {
    const { e, section, r, no } = open(brief, id);
    const html = renderToStaticMarkup(<EventDetail e={e} section={section} reading={r} date={brief.date} dayCards={["a"]} practise={no ? undefined : "/there"} {...over} />);
    const chain = html.indexOf('data-testid="event-chain"'), at = [...html.matchAll(LINK)];
    // What is held back stands in a gate's body: seen only once its bar is gone.
    const body = html.lastIndexOf('class="why-gate__body"', chain);
    return { said: at.map((m) => m[0].replace(/<[^>]*>/g, "")), held: at.map((m) => body >= 0 && m.index > body), above: at.every((m) => m.index < chain), chain };
  };

  it("the bar's link while the chain waits, and one of its own with the chain: never both in view", () => {
    for (const brief of [releases, written]) expect(panel(brief, "cpi-")).toMatchObject({ said: ["Name the usual moves first", "Name the usual moves"], held: [false, true], above: true });
  });

  it("a day with no cards holds nothing back, and offers it once", () => {
    for (const brief of [releases, written]) expect(panel(brief, "cpi-", { dayCards: [] })).toMatchObject({ said: ["Name the usual moves"], held: [false], above: true });
  });

  it("an event that is not offered has neither", () => {
    const { said, chain } = panel(releases, "earnings-adi");
    expect(chain).toBeGreaterThan(0);
    expect(said).toEqual([]);
  });
});

describe("the posted form, answered", () => {
  const cpi = open(releases, "cpi-");
  const id = cpi.e.id;
  const SECRET = "my own private reasoning";
  beforeEach(() => {
    vi.restoreAllMocks();
    getBrief.mockReset().mockResolvedValue(releases);
    briefReleasesOf.mockReset().mockResolvedValue([]);
    currentReader.mockReset().mockResolvedValue({ kind: "fixtures" });
    process.env.MCA_DATA_SOURCE = "fixtures";
  });

  it("answers, and writes nothing it was sent to any log", async () => {
    const logs = (["log", "info", "warn", "error", "debug"] as const).map((k) => vi.spyOn(console, k).mockImplementation(() => {}));
    const got = await showUsual(IDLE, post("2023-12-19", id, { reason: SECRET, ...fields(cpi.asked, "up") }));
    expect(got.status).toBe("shown");
    await showUsual(IDLE, post("2023-12-19", id, { reason: SECRET }));
    getBrief.mockRejectedValueOnce(new Error("no"));
    await showUsual(IDLE, post("2023-12-19", id, { reason: SECRET }));
    for (const l of logs) expect(l).not.toHaveBeenCalled();
  });

  it("a market left out: names it, gives nothing of the answer, and returns what was typed to its own fields", async () => {
    const got = await showUsual(IDLE, post("2023-12-19", id, { reason: SECRET, ...fields(cpi.asked, "up"), [pickField("GLD")]: "sideways" }));
    expect(got.status).toBe("refused");
    if (got.status !== "refused") return;
    expect(got.message).toContain("GLD");
    for (const x of ["TLT", SECRET, "sideways"]) expect(got.message).not.toContain(x);
    expect(got.picks).toEqual(fields(cpi.asked.filter((m) => m.instrument !== "GLD"), "up"));
    expect(got.reason).toBe(SECRET);
    expect(JSON.stringify(got)).not.toMatch(/usual daily|usually|Hotter|bp\b/);
  });

  it("nobody signed in, or an account without access, is refused before the day is read; an invited reader is not", async () => {
    const full = () => post("2023-12-19", id, fields(cpi.asked, "up"));
    for (const who of [null, { kind: "user", email: "a@b.c", access: "none", guest: false }, { kind: "user", email: "a@b.c", access: "unknown", guest: false }]) {
      currentReader.mockResolvedValue(who);
      expect((await showUsual(IDLE, full())).status).toBe("refused");
    }
    expect(getBrief).not.toHaveBeenCalled();
    currentReader.mockResolvedValue({ kind: "user", email: "a@b.c", access: "reader", guest: false });
    expect((await showUsual(IDLE, full())).status).toBe("shown");
  });

  it("an event that is not offered, an unknown one and a made-up day are refused", async () => {
    expect(await showUsual(IDLE, post("2023-12-19", open(releases, "ppi-").e.id, {}))).toMatchObject({ status: "refused", message: NOT_OFFERED.reading });
    expect((await showUsual(IDLE, post("2023-12-19", "no-such-event", {}))).status).toBe("refused");
    expect((await showUsual(IDLE, post("../x", id, {}))).status).toBe("refused");
  });

  it("the release's other days are read once, and only for a form that is answered; if they can't be, the answer still comes", async () => {
    const full = () => post("2023-12-19", id, fields(cpi.asked, "up"));
    await showUsual(IDLE, post("2023-12-19", id, {}));
    await showUsual(IDLE, post("2023-12-19", open(releases, "ppi-").e.id, {}));
    currentReader.mockResolvedValueOnce(null);
    await showUsual(IDLE, full());
    expect(briefReleasesOf).not.toHaveBeenCalled();
    briefReleasesOf.mockResolvedValue([{ date: "2023-11-14", id: "cpi-2023-11-14", outcome: null }]);
    expect(await showUsual(IDLE, full())).toMatchObject({ status: "shown", other: { state: "ok", days: [{ href: "/days/2023-11-14/practice/cpi-2023-11-14" }] } });
    expect(briefReleasesOf.mock.calls.map((c) => [c[0], c[2]])).toEqual([["CPI", "2023-12-19"]]);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    briefReleasesOf.mockRejectedValue(new Error("down"));
    expect(await showUsual(IDLE, full())).toMatchObject({ status: "shown", other: { state: "unread" } });
    expect(JSON.stringify(warn.mock.calls)).not.toContain("up");
  });

  it("cuts a reason that is too long", () => {
    expect(readCall(post("d", "e", { reason: "x".repeat(REASON_LIMIT + 50) }), []).reason).toHaveLength(REASON_LIMIT);
  });

  it("counts a line break as one character, as the field does, so breaks do not cut the end off", async () => {
    const typed = "a\n".repeat(REASON_LIMIT / 2 - 1) + "az";
    expect(typed).toHaveLength(REASON_LIMIT);
    const reason = typed.replace(/\n/g, "\r\n");
    expect(readCall(post("d", "e", { reason }), []).reason).toBe(typed);
    expect(await showUsual(IDLE, post("2023-12-19", id, { reason }))).toMatchObject({ status: "refused", reason: typed });
  });
});

describe("the posted form, before it is read (proxy.ts)", () => {
  const URL_ = "https://site.example/days/2023-12-19/practice/cpi-2026-02-25";
  const ask = (h: Record<string, string>, url = URL_, method = "POST") => refusePractice({ method, url, headers: new Headers(h) });
  const ok = { host: "site.example", origin: "https://site.example", "content-length": "900" };

  it("lets this site's own small form through, and every other page and method", () => {
    expect(ask(ok)).toBeNull();
    expect(ask({ ...ok, host: "inner", "x-forwarded-host": "site.example" })).toBeNull();
    expect(ask({}, URL_, "GET")).toBeNull();
    expect(ask({}, "https://site.example/calls")).toBeNull();
  });

  it("refuses a form from elsewhere, a withheld origin and none, with a page that leads back", async () => {
    for (const origin of ["https://evil.example", "null", "", undefined]) {
      const h: Record<string, string> = { host: ok.host, "content-length": "900", ...(origin === undefined ? {} : { origin }) };
      const r = ask(h)!;
      expect(r.status).toBe(403);
      expect(r.headers.get("cache-control")).toBe("no-store");
      const html = await r.text();
      expect(html).toContain(STOPPED.title);
      expect(html).toContain('href="/days/2023-12-19/practice/cpi-2026-02-25"');
      expect(html).toContain('href="/days/2023-12-19?event=cpi-2026-02-25"');
    }
  });

  it("refuses a form that says it is over the cap, and lets one through that gives no length", () => {
    expect(ask({ ...ok, "content-length": String(MAX_FORM_BYTES) })).toBeNull();
    expect(ask({ ...ok, "content-length": String(MAX_FORM_BYTES + 1) })!.status).toBe(413);
    expect(ask({ host: ok.host, origin: ok.origin })).toBeNull();
  });
});
