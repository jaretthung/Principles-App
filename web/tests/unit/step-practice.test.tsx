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
import { Answer, StepPractice, lasting } from "../../components/StepPractice";
import { readingsOf, writtenOf } from "../../lib/day-events";
import { explainersOf, heldToday } from "../../lib/events";
import { calledOn } from "../../lib/names";
import { MAX_FORM_BYTES, STOPPED, refusePractice } from "../../lib/practice-guard";
import { PICKS, REASON_LIMIT, pickField, type PracticeState, type StepPick } from "../../lib/step-picks";
import { IN_LINE, LEAD, NOT_OFFERED, TURNED, TURNED_LIST, askedMarkets, heldMarkets, notOffered, readCall, shownOf } from "../../lib/step-practice";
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
        + renderToStaticMarkup(<StepPractice here="/here" back="/event" who="me" date="2026-01-01" event={e.id} markets={asked} flat="0.5" />) + JSON.stringify(asked);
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
    const html = renderToStaticMarkup(<StepPractice here="/here" back="/event" who="me" date="2026-01-01" event={e.id} markets={asked} flat="0.5" />);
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
    expect(s.reason).toBe("Hotter prices, higher rates.");
    expect(s.turned).toBeNull();
    // Each stored step under its own market, word for word; the one that names no market with the case they are written for.
    expect(s.markets.map((m) => m.why)).toEqual(r.steps.slice(1).map((x) => x.text));
    expect(s.rule).toBe("If prices rose faster than expected (a hotter reading) (usually, not always): Inflation looks stickier than thought.");
    expect([s.steps, s.notAsked, s.held]).toEqual([[], [], null]);
    expect(s.basis).toBe("This result is read against the stand-in.");
  });

  it("says on each row how the market went against the usual, and by how much, from code's own verdict", () => {
    const hows = (o: ReturnType<typeof open>, v: StepPick) => o.show(all(o.asked, v)).markets.map((m) => m.how);
    const pack = open(releases, "cpi-"), code = open(written, "cpi-");
    expect(hows(pack, "up")).toEqual([
      "Went the usual way: 2.6 times its usual daily swing.", "Went the usual way: 1.6 times its usual daily swing.", "Went the other way: 1.1 times its usual daily swing.",
      "Moved by under 0.5 times its usual daily swing (0.2 times).", "Went the usual way: 1.5 times its usual daily swing.", "Went the usual way: 1.3 times its usual daily swing.",
    ]);
    const begins = { fits: "Went the usual way: ", against: "Went the other way: ", flat: "Moved by under 0.5 times" };
    for (const o of [pack, code]) {
      const verdicts = o.r.steps.filter((x) => x.instrument).map((x) => x.verdict as keyof typeof begins);
      for (const [i, how] of hows(o, "up").entries()) expect(how!.startsWith(begins[verdicts[i]!]), how!).toBe(true);
      // It is the market's account, not the reader's: the same whatever was answered.
      expect(hows(o, "down")).toEqual(hows(o, "up"));
    }
  });

  it("a size that prints as the limit it is under is not printed beside it", () => {
    const at = (swings: number) => {
      const o = open(changed((steps) => { const s = steps.find((x) => x.instrument === "GLD")!; s.observed!.swings = swings; s.verdict = "flat"; }), "cpi-");
      return o.show(all(o.asked, "up")).markets.find((m) => m.instrument === "GLD")!.how;
    };
    expect(at(0.49)).toBe("Moved by under 0.5 times its usual daily swing.");
    expect(at(-0.44)).toBe("Moved by under 0.5 times its usual daily swing (0.4 times).");
    expect(at(0.01)).toBe("Moved by under 0.5 times its usual daily swing (under 0.1 times).");
  });

  it("an accepted consensus that turns the steps: the page reads what the event panel prints", () => {
    const pack = open(releases, "cpi-");
    const code = open(written, "cpi-");
    const usual = (o: typeof pack) => o.show(all(o.asked, "up")).markets.map((m) => m.usually);
    expect(usual(pack)).toEqual(["Up", "Down", "Up", "Down", "Down", "Down"]);
    expect(usual(code)).toEqual(["Down", "Up", "Down", "Up", "Up", "Up"]);
    const turned = code.show(all(code.asked, "up"));
    expect(turned.turned).toBe(TURNED);
    // No step stands bare beside a usual direction it contradicts.
    expect(turned.markets.map((m) => m.why)).toEqual(code.r.steps.slice(1).map((x) => LEAD.opposite + x.text));
    expect(turned.basis).toBe("This result is read against the consensus.");
    const panel = renderToStaticMarkup(<EventDetail e={code.e} section={code.section} reading={code.r} />);
    expect([...panel.matchAll(/Usual direction on a result like this: (\w+)\./g)].map((m) => m[1])).toEqual(usual(code).map((w) => w.toLowerCase()));
  });

  it("a market with no usual direction: that is the answer, and its move is given without being called usual or not", () => {
    const { show, asked } = open(releases, "jolts");
    const spy = (v: StepPick) => show(all(asked, v)).markets.find((m) => m.instrument === "SPY")!;
    expect(spy("no fixed direction")).toMatchObject({ you: "Could go either way", usually: "No fixed direction" });
    expect(spy("up").how).toMatch(/^Moved (under )?\d+\.\d times its usual daily swing\.$/);
    expect(spy("up").day).toMatch(/%$/);
  });

  it("a result in line: little change is usual on every market with a direction", () => {
    const b = changed((steps) => {
      for (const s of steps) if (s.instrument) Object.assign(s, { expected: "little change", verdict: "not_judged", verdict_reason: "in line: no move expected either way" });
    });
    explainersOf(b.data_pack)!.items.find((x) => x.id.startsWith("cpi-"))!.direction!.word = "inline";
    const { show, asked, no } = open(b, "cpi-");
    expect(no).toBeNull();
    const s = show(all(asked, "little change"));
    expect(s.turned).toBe(IN_LINE);
    // Code's own reason, and the size with it: on such a result every row with a direction is of this kind.
    for (const m of s.markets) {
      expect(m.how).toMatch(/^Not judged: in line: no move expected either way\. Moved (under )?\d+\.\d times its usual daily swing\.$/);
      expect(m.why!.startsWith(LEAD.neither)).toBe(true);
    }
  });

  it("a step with a direction and no sign: the page cannot know the case, so no step stands on a row and all in one list", () => {
    for (const [brief, words] of [[releases, null], [written, TURNED_LIST]] as const) {
      const b = structuredClone(brief);
      delete explainersOf(b.data_pack)!.items.find((x) => x.id.startsWith("cpi-"))!.chain!.steps.find((s) => s.instrument === "TLT")!.sign;
      const { show, asked, r } = open(b, "cpi-");
      const s = show(all(asked, "up"));
      expect(s.markets.every((m) => m.why === null && m.how !== null)).toBe(true);
      expect(s.steps).toEqual(r.steps.map((x) => x.text));
      expect(s.turned).toBe(words);
    }
  });

  it("a market not asked keeps its step under the rows, and why it was not asked where the page knows it", () => {
    for (const [brief, lead] of [[releases, ""], [written, LEAD.opposite]] as const) {
      const b = structuredClone(brief);
      const steps = explainersOf(b.data_pack)!.items.find((x) => x.id.startsWith("cpi-"))!.chain!.steps;
      Object.assign(steps.find((s) => s.instrument === "GLD")!, { held_back: true, observed: null, verdict: "not_judged" });
      const { show, asked } = open(b, "cpi-");
      const s = show(all(asked, "up"));
      expect(s.held).toMatch(/GLD.*held back until confirmed/);
      expect(s.notAsked).toEqual([`${lead}Gold usually falls as yields rise`]);
      expect(s.markets.every((m) => m.why !== null)).toBe(true);
    }
    // One with no stored direction and no sign to give it one, and one named a second time.
    const o = open(changed((steps) => { Object.assign(steps.find((s) => s.instrument === "GLD")!, { expected: null, sign: undefined }); steps.push({ ...steps.find((s) => s.instrument === "SPY")!, text: "Said of it again" }); }), "cpi-");
    const s = o.show(all(o.asked, "up"));
    expect([s.held, s.notAsked]).toEqual([null, ["Gold usually falls as yields rise", "Said of it again"]]);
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
    expect(s.markets.every((m) => m.day === "No move yet" && m.how === null && m.why !== null)).toBe(true);
    expect(s.sized).toBe(false);
  });

  it("a market without a stored move says so, and nothing of how it went", () => {
    const { show, asked } = open(changed((steps) => { Object.assign(steps.find((s) => s.instrument === "TLT")!, { observed: null, verdict: "not_judged", verdict_reason: "no move" }); }), "cpi-");
    const s = show(all(asked, "up"));
    expect(s.markets[1]).toMatchObject({ day: "No move stored", how: null, why: "Long Treasury bond prices fall" });
    expect(s.sized).toBe(true);
  });

  it("ends with the way back to the event, after the other days when there are some", () => {
    const { show, asked } = open(releases, "cpi-");
    const day = { date: "2023-11-14", href: "/other-day", figure: null, out: null };
    for (const other of [null, { state: "ok", of: "release", days: [day], more: false }, { state: "unread" }] as Parameters<typeof Answer>[0]["other"][]) {
      const html = renderToStaticMarkup(<Answer shown={show(all(asked, "up"))} other={other} head={{ current: null }} here="/here" back="/event" onAgain={() => {}} />);
      expect(html.match(/<a [^>]*href="[^"]*"/g)!.at(-1)).toContain('href="/event"');
      expect(html).toMatch(/>Back to the event<.*<\/p><\/div>$/);
      if (other?.state === "ok") expect(html.indexOf("/other-day")).toBeGreaterThan(0);
    }
  });

  it("never says right or wrong, counts nothing, and says the same whatever was picked", () => {
    for (const id of ["cpi-", "jolts", "jobless-claims"]) {
      const { show, asked } = open(releases, id);
      const drawn = PICKS.map(([v, said]) => ({ said, html: renderToStaticMarkup(<Answer shown={show(all(asked, v))} other={null} head={{ current: null }} here="/here" back="/event" onAgain={() => {}} />) }));
      // The reader's own word is the one thing that differs: no class, mark or sentence says how the pick did.
      const without = drawn.map(({ said, html }) => html.replaceAll(`<dt>You</dt><dd>${said}</dd>`, ""));
      expect(new Set(without).size).toBe(1);
      for (const [v] of PICKS) {
        const { markets, rule, turned, basis } = show(all(asked, v));
        const words = [...markets.map((m) => m.how), rule, turned, basis].join(" ");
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
    renderToStaticMarkup(<StepPractice here="/here" back="/event" who="me" date="2026-01-01" event={e.id} markets={asked} flat="0.5" />);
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

  it("a refusal repeats no field and no answer that the page does not offer", async () => {
    const odd = () => post("2023-12-19", id, { ...fields(cpi.asked.slice(1), "up"), [pickField("MADEUP")]: "up", [pickField(cpi.asked[0]!.instrument)]: "sideways", note: "up" });
    const got = [await showUsual(IDLE, odd())];
    getBrief.mockRejectedValueOnce(new Error("no"));
    got.push(await showUsual(IDLE, odd()));
    currentReader.mockResolvedValueOnce(null);
    got.push(await showUsual(IDLE, odd()));
    expect(got.map((g) => g.status === "refused" && g.picks)).toEqual([fields(cpi.asked.slice(1), "up"), {}, {}]);
    expect(JSON.stringify(got)).not.toMatch(/MADEUP|sideways|note/);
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
