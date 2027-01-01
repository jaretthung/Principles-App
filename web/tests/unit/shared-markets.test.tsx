import { readFileSync } from "node:fs";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { EventDetail } from "../../components/EventDetail";
import { EventsBand } from "../../components/EventsBand";
import { readingsOf, writtenOf } from "../../lib/day-events";
import { eventHref, explainersOf, heldToday, readEvent } from "../../lib/events";
import { calledOn } from "../../lib/names";
import { sharedMarkets } from "../../lib/shared-markets";
import type { Brief, DataPack, EventExplainer, EventExplainers } from "../../lib/types";
import { withoutPopovers } from "./text";

/**
 * "Markets with a usual direction from more than one release": the directions the day's event panels print, side by side
 * under each market's one move. The made-up day has a hotter CPI, a mixed jobs report, claims and JOLTS, a PPI that was
 * not read, and the Fed.
 */
const { liveWritten } = await vi.importActual<typeof import("../../lib/briefs")>("../../lib/briefs");
const json = (f: string) => JSON.parse(readFileSync(new URL(`../../fixtures/${f}`, import.meta.url), "utf8"));
const DAY = json("events-day-synthetic.json").briefs[0];
const DATE: string = DAY.date;
const CARDS = ["size-a", "volume-b"];

/** The day by its pack alone, after a change to its stored events. */
function pack(change: (s: EventExplainers) => void = () => {}): DataPack {
  const p = structuredClone(DAY.data_pack);
  change(explainersOf(p)!);
  return p;
}
const item = (s: EventExplainers, id: string) => s.items.find((e) => e.id.startsWith(id))!;
const only = (...ids: string[]) => (s: EventExplainers) => { s.items = s.items.filter((e) => ids.some((id) => e.id.startsWith(id))); };
/** The event with another result: its stored word and its steps' directions, as the analyst's code writes both from one reading. */
const came = (e: EventExplainer, word: "above" | "below" | "inline") => {
  const way = { above: 1, below: -1, inline: 0 }[word];
  e.direction = { word, label: null } as EventExplainer["direction"];
  for (const s of e.chain!.steps) if (s.instrument && s.sign) s.expected = way === 0 ? "little change" : s.sign * way > 0 ? "up" : "down";
};

const plain = (html: string) => withoutPopovers(html).replace(/<[^>]+>/g, "").replace(/&#x27;/g, "'").replace(/&amp;/g, "&").replace(/\s+/g, " ").trim();
const band = (p: DataPack, dayCards: readonly string[] = CARDS, held = heldToday(p)) =>
  renderToStaticMarkup(<EventsBand section={explainersOf(p)!} date={DATE} held={held} called={calledOn(p)} dayCards={dayCards} />);
/** The fold as drawn: its title, its first line, and each market's head, lines and closing line. */
function fold(html: string) {
  const at = html.indexOf('data-testid="shared-markets"');
  if (at < 0) return null;
  const own = html.slice(at, html.indexOf("</details>", at));
  const markets = own.split('<li data-market="').slice(1).map((m) => ({
    id: m.slice(0, m.indexOf('"')),
    head: plain(m.slice(m.indexOf("<p>"), m.indexOf("</p>"))),
    lines: [...m.slice(m.indexOf("<ul"), m.indexOf("</ul>")).matchAll(/<li>([\s\S]*?)<\/li>/g)].map((l) => plain(l[1]!)),
    close: plain(/<\/ul><p class="quiet-line">([\s\S]*?)<\/p>/.exec(m)![1]!),
  }));
  return { own, title: plain(/<summary>([\s\S]*?)<\/summary>/.exec(own)![1]!), lead: plain(/<\/summary><p[^>]*>([\s\S]*?)<\/p>/.exec(own)![1]!), markets, of: (id: string) => markets.find((m) => m.id === id) };
}

const CPI = "Consumer prices (CPI), January 2026, 8:30 a.m. ET";
const JOBS = "Jobs report (Employment Situation), January 2026, 8:30 a.m. ET";
const CLAIMS = "Weekly jobless claims, week ending 25 January 2026, 8:30 a.m. ET";
const PPI = "Producer prices (PPI), 8:30 a.m. ET";
const JOLTS = "Job openings and labor turnover (JOLTS), January 2026, 10:00 a.m. ET";
const FED = "Fed rate decision (FOMC), 2:00 p.m. ET";
const UNREAD = "no direction could be read from its result";

describe("markets with a usual direction from more than one release", () => {
  it("one market, its one move, and each release's direction in clock order under it", () => {
    const f = fold(band(pack(only("cpi-", "jobless-claims-", "jolts-"))))!;
    expect(f.title).toBe("Markets with a usual direction from more than one release");
    expect(f.lead).toBe("Each market has one move for the day. Under it stands the usual direction for each release’s result: usual, not certain.");
    expect(f.of("DGS2")).toEqual({
      id: "DGS2", head: "2-year Treasury yield: +12.0 bp, 2.6 times its usual daily swing",
      lines: [`${CPI}: up`, `${CLAIMS}: down`, `${JOLTS}: down`],
      close: "The usual directions differ. The day’s move alone cannot show which release was behind it, if any was.",
    });
  });

  it("the order is the clock's and the day's moves', whatever order the events are stored in", () => {
    const turned = fold(band(pack((s) => { only("cpi-", "jobless-claims-", "jolts-")(s); s.items.reverse(); })))!;
    expect(turned.of("DGS2")!.lines.at(-1)).toBe(`${JOLTS}: down`);
    const rows = explainersOf(pack())!.day_moves!.rows!.map((r) => r.instrument);
    const ids = fold(band(pack()))!.markets.map((m) => m.id);
    expect(ids.length).toBeGreaterThan(2);
    expect(ids).toEqual(rows.filter((r) => ids.includes(r!)));
  });

  it("the directions agree only where every one given is the same; \"little change\" is one of them", () => {
    const two = (claims: "below" | "inline") => fold(band(pack((s) => { only("cpi-", "jobless-claims-", "jolts-")(s); came(item(s, "jobless-claims-"), claims); came(item(s, "jolts-"), "above"); })))!.of("DGS2")!;
    expect(two("below").lines).toEqual([`${CPI}: up`, `${CLAIMS}: up`, `${JOLTS}: up`]);
    expect(two("below").close).toBe("The usual directions agree. The day’s move alone cannot show how much came from each release, if any did.");
    const little = two("inline");
    expect(little.lines).toContain(`${CLAIMS}: little change`);
    expect(little.close).toMatch(/^The usual directions differ\. /);
  });

  it("\"little change\" is no second direction: one release that gives up or down is not enough", () => {
    expect(fold(band(pack((s) => { only("cpi-", "jobless-claims-")(s); came(item(s, "jobless-claims-"), "inline"); })))).toBeNull();
  });

  it("the Fed is among them: \"event\" in every sentence, and it is printed where its tone was not read", () => {
    const f = fold(band(pack()))!;
    expect(f.title).toBe("Markets with a usual direction from more than one event");
    expect(f.lead).toBe("Each market has one move for the day. Under it stands the usual direction for each event’s result: usual, not certain.");
    expect(f.of("DGS2")!.lines).toEqual([`${CPI}: up`, `${JOBS}: ${UNREAD}`, `${CLAIMS}: down`, `${PPI}: ${UNREAD}`, `${JOLTS}: down`, `${FED}: ${UNREAD}`]);
    expect(f.of("DGS2")!.close).toBe("The usual directions differ. The day’s move alone cannot show which event was behind it, if any was.");
    expect(f.own).not.toMatch(/release/);
  });

  it("a step with no fixed direction says that, and it makes neither agreement nor difference", () => {
    const f = fold(band(pack()))!.of("TLT")!;
    expect(f.lines).toEqual([`${CPI}: down`, `${JOBS}: ${UNREAD}`, `${CLAIMS}: up`, `${PPI}: ${UNREAD}`, `${JOLTS}: up`, `${FED}: no fixed direction`]);
    const same = fold(band(pack((s) => { came(item(s, "cpi-"), "below"); })))!.of("TLT")!;
    expect(same.lines[0]).toBe(`${CPI}: up`);
    expect(same.close).toMatch(/^The usual directions agree\. /);
  });

  it("a brief's reading that came in line is \"little change\", and its step with no fixed direction stays one", () => {
    // As the analyst's code stores a Fed tone that was as expected: no step has a direction, its word says why.
    const p = pack(), s = explainersOf(p)!, fed = item(s, "fomc-");
    const steps = fed.chain!.steps.filter((x) => x.instrument).map((x) => ({ ...x, expected: null, verdict: "not_judged", verdict_reason: x.sign === 0 ? "no fixed direction" : "in line: no move expected either way" }));
    const tone = { direction: "as_expected", source: 1, quote: "As the market had thought." };
    const r = readEvent(fed, s, { explainer: { event: fed.id, code: { basis: "tone", fomc_tone: tone, direction: { word: "inline", label: "as expected" }, steps } } as never });
    expect(r.basis).toBe("tone");
    const readings = new Map(s.items.map((e) => [e.id, e === fed ? r : readEvent(e, s)]));
    const f = fold(renderToStaticMarkup(<EventsBand section={s} date={DATE} readings={readings} called={calledOn(p)} dayCards={CARDS} />))!;
    expect(f.of("DGS2")!.lines.at(-1)).toBe(`${FED}: little change`);
    expect(f.of("TLT")!.lines.at(-1)).toBe(`${FED}: no fixed direction`);
  });

  it("only where two give up or down: with one left, or none that could be read, nothing is drawn", () => {
    expect(fold(band(pack(only("cpi-", "jobs-", "ppi-", "fomc-"))))).toBeNull();
    expect(fold(band(pack(only("cpi-"))))).toBeNull();
    // The S&P 500 has no fixed direction from any release, so it is not among them.
    expect(fold(band(pack()))!.of("SPY")).toBeUndefined();
  });

  it("no company's result, no event withheld and none that reacts the next day", () => {
    const all = fold(band(pack()))!;
    expect(all.own).not.toMatch(/Texas Instruments|Analog Devices|results/);
    for (const change of [(e: EventExplainer) => { e.status = "blocked" as EventExplainer["status"]; }, (e: EventExplainer) => { e.state = "pending"; }]) {
      expect(fold(band(pack((s) => change(item(s, "jobless-claims-")))))!.own).not.toContain("jobless claims");
    }
  });

  it("each name opens that event's own panel, and waits like the page's other links", () => {
    const p = pack(only("cpi-", "jobless-claims-")), f = fold(band(p))!;
    for (const e of explainersOf(p)!.items) expect(f.own).toContain(`href="${eventHref(DATE, e).replace(/&/g, "&amp;")}"`);
    expect(f.own.match(/<a [^>]*data-panel-link=""/g)).toHaveLength(f.markets.flatMap((m) => m.lines).length);
  });

  it("a price held back is said to be, and a missing move is said to be missing; neither is a figure", () => {
    const p = pack();
    expect(fold(band(p, CARDS, new Set(["DGS2"])))!.of("DGS2")!.head).toBe("2-year Treasury yield: its price is held back until confirmed");
    const gone = pack((s) => { s.day_moves!.rows = s.day_moves!.rows!.filter((r) => r.instrument !== "DGS2"); });
    expect(fold(band(gone))!.of("DGS2")!.head).toBe("2-year Treasury yield: no move in this day’s data");
  });

  it("a held step the day's data stores with no direction still says why: none by rule, or a result in line", () => {
    const hold = (e: EventExplainer, instrument: string) => Object.assign(e.chain!.steps.find((s) => s.instrument === instrument)!, { expected: null, observed: null, verdict: "not_judged", held_back: true });
    const p = pack((s) => { hold(item(s, "fomc-"), "TLT"); const jobs = item(s, "jobs-"); jobs.direction = { word: "inline", label: "in line with the stand-in" }; hold(jobs, "TLT"); });
    expect(fold(band(p))!.of("TLT")!.lines).toEqual([`${CPI}: down`, `${JOBS}: little change`, `${CLAIMS}: up`, `${PPI}: ${UNREAD}`, `${JOLTS}: up`, `${FED}: no fixed direction`]);
  });

  it("closed, and all of it behind the day's gate: nothing of it stands outside; with no cards there is no gate", () => {
    const html = band(pack()), at = html.indexOf('data-testid="shared-markets"');
    expect(html.slice(html.lastIndexOf("<", at), html.indexOf(">", at))).not.toMatch(/ open/);
    const gate = html.lastIndexOf('<div class="why-gate__body"', at);
    expect(gate).toBeGreaterThan(0);
    expect(html.slice(gate, at)).toBe('<div class="why-gate__body"><details class="events-moves" ');
    expect(html.slice(0, gate)).not.toMatch(/Markets with a usual direction|usual directions/);
    expect(html.slice(html.indexOf("</details>", at))).not.toMatch(/Markets with a usual direction|usual directions/);
    expect(band(pack(), [])).not.toContain("why-gate");
    expect(fold(band(pack(), []))).not.toBeNull();
  });

  it("no count, no verdict, no mark for which one the day went with", () => {
    const f = fold(band(pack()))!;
    expect(plain(f.own)).not.toMatch(/\bfits?\b|against|went the other way|went with|\d+ of \d+|\d+ (events|releases)|because|caused|explain/i);
    expect(f.own).not.toMatch(/class="[^"]*(pos|neg|up|down|fit|verdict|badge)/);
  });

  it("every direction is the one the event's own panel prints, over every stored day, with its brief and without", () => {
    let seen = 0;
    for (const file of ["events-day-synthetic.json", "rendered-briefs-v5.json", "rendered-briefs-causes.json"]) {
      for (const b of json(file).briefs as Brief[]) {
        const section = explainersOf(b.data_pack);
        if (!section) continue;
        for (const written of [null, liveWritten(b as never)]) {
          const held = heldToday(b.data_pack), called = calledOn(b.data_pack);
          const readings = readingsOf(section, writtenOf({ ...b, written } as Brief), { tickers: held });
          for (const m of sharedMarkets(section, (e) => readings.get(e.id)!, held, called)) {
            for (const { e, says } of m.events) {
              const panel = renderToStaticMarkup(<EventDetail e={e} section={section} reading={readings.get(e.id)} date={b.date} called={called} />);
              const steps = [...panel.matchAll(/<li data-testid="event-step"[^>]*>([\s\S]*?)<\/li>/g)].map((x) => plain(x[1]!));
              const line = steps.find((x) => x.includes(m.name) || x.includes(`(${m.instrument})`))!;
              expect(line, `${file} ${e.id} ${m.instrument}`).toBeTruthy();
              const printed = /Usual(?: direction)? on a result like this: ([a-z ]+)\./.exec(line)?.[1] ?? (/no fixed direction/.test(line) ? "no fixed direction" : UNREAD);
              expect(says, `${file} ${e.id} ${m.instrument}: ${line}`).toBe(printed);
              seen++;
            }
          }
        }
      }
    }
    expect(seen).toBeGreaterThan(50);
  });
});
