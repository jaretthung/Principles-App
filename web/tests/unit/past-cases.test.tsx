import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import real from "@/fixtures/pack-2026-11-24.real.json";
import fixtures from "@/fixtures/briefs.json";
import type { Card, PastCase, PastCases as Cases } from "@/lib/types";
import {
  CAUSE_STATE_TEXT, PLOT, caseKey, causeState, endOf, eventLine, moveLine, outcomeLines, outcomeWords, pathOf,
  relationText, scaleFor, selectedIndex, sessionText, tickText, valueText, type CaseStudy,
} from "@/lib/past-cases";
import { PastCases } from "@/components/PastCases";
import { MINUS } from "@/lib/format";

const realCards = (real as unknown as { cards: Card[] }).cards;
const txn = realCards.find((c) => c.lead.subject.startsWith("TXN"))!.past_cases!;
const xlv = realCards.find((c) => c.lead.subject.startsWith("XLV"))!.past_cases!;
const days = (fixtures as unknown as { briefs: { date: string; data_pack: { cards: Card[] } }[] }).briefs;
const cardOn = (date: string, id: string) => days.find((d) => d.date === date)!.data_pack.cards.find((c) => c.id === id)!;
const text = (html: string) =>
  html.replace(/<[^>]+>/g, " ").replace(/&#x27;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, "&").replace(/\s+/g, " ");

const base: PastCase = txn.items[0]!;
const withCase = (over: Partial<PastCase>): PastCase => ({ ...base, ...over });

describe("past cases: words", () => {
  it("names a case by ticker and day, and finds the URL's case, else the first", () => {
    expect(caseKey(base)).toBe("TXN-2018-01-24");
    expect(selectedIndex(txn.items, "NXPI-2018-05-03")).toBe(3);
    expect(selectedIndex(txn.items, "nope")).toBe(0);
    expect(selectedIndex(txn.items, undefined)).toBe(0);
  });

  it("says how a case relates to today's instrument", () => {
    expect(relationText({ relation: "own", group: null })).toBe("same stock");
    expect(relationText({ relation: "industry_peer", group: "Semiconductors" })).toBe("industry peer, Semiconductors");
    expect(relationText({ relation: "fund_stand_in", group: "XLV" })).toBe("a large holding of the XLV fund");
  });

  it("an old case with no event is not known, never no event", () => {
    expect(eventLine(null, "2018-01-24", "2026-11-24").kind).toBe("unknown");
    expect(eventLine(null, "2026-06-26", "2026-11-24")).toEqual({ kind: "none", text: "No scheduled event or company result stored for that day." });
    // Inline: since b3e4051 a fund's case day counts only the major releases, so the refreshed real pack
    // (run 46553781292) no longer shows XLV's 2026-06-26 survey day.
    const ev = { date: "2026-06-26", event_key: "UMICH_SENTIMENT", name: "Surveys of Consumers", time_et: "10:00" };
    expect(eventLine(ev, ev.date, "2026-11-24")).toEqual({ kind: "event", text: "Surveys of Consumers (10:00 ET)" });
  });

  it("an earnings day carries its EPS against the estimate, with its source", () => {
    const line = eventLine(
      { event_key: "EARNINGS", name: "Q4 results", date: "2025-02-06", eps_actual: 1.07, eps_estimate: 1.13, direction: "missed", estimate_source: "Finnhub's EPS estimate" },
      "2025-02-06", "2026-11-24",
    );
    expect(line).toEqual({ kind: "event", text: "Q4 results", eps: "EPS $1.07 against $1.13 expected: missed (Finnhub's EPS estimate)" });
    const neg = eventLine({ event_key: "E", name: "Results", date: "2025-02-06", eps_actual: -0.2, eps_estimate: 0.1, direction: "inline" }, "2025-02-06", "2026-11-24");
    expect(neg.kind === "event" && neg.eps).toBe(`EPS ${MINUS}$0.20 against $0.10 expected: in line`);
  });

  it("the move, and net of the market on a market day", () => {
    expect(moveLine(withCase({ move: { return: -0.085, z: -10.9, benchmark: "SPY", benchmark_return: -0.01, net_return: -0.075 }, market_day: false })))
      .toBe("fell 8.50% (10.9 usual daily swings)");
    expect(moveLine(withCase({ move: { return: -0.085, z: -10.9, benchmark: "SPY", benchmark_return: -0.03, net_return: -0.055 }, market_day: true })))
      .toBe(`fell 8.50% (10.9 usual daily swings); the whole market moved hard that day, so net of SPY it was ${MINUS}5.50%`);
  });

  it("what came next, in swings and in words, and not yet when pending", () => {
    const c = withCase({ outcome: { pending: false, swings_1: 0.5, swings_5: -2.1, swings_20: null, follow: true, give_back: false } });
    expect(outcomeLines(c).map((l) => l.text)).toEqual(["+0.5 usual daily swings", `${MINUS}2.1 usual daily swings`, "not known yet"]);
    expect(outcomeWords(c)).toMatch(/kept going/);
    expect(outcomeWords(withCase({ outcome: { ...c.outcome, follow: false, give_back: true } }))).toMatch(/gave the move back/);
    expect(outcomeWords(withCase({ outcome: { ...c.outcome, pending: true } }))).toMatch(/not known yet/);
  });

  it("the cause: the pack's own wins, a study shows only when its checks passed", () => {
    const study = (ok: boolean | null): CaseStudy => ({ ticker: "TXN", day: "2018-01-24", research: "Guidance cut", sources: [], ok });
    expect(causeState(base, undefined)).toEqual({ state: "none" });
    expect(causeState(base, study(true)).state).toBe("researched");
    expect(causeState(base, study(false))).toEqual({ state: "failed" });
    expect(causeState(base, study(null))).toEqual({ state: "failed" });
    expect(causeState(withCase({ cause: "From the pack" }), study(true))).toEqual({ state: "pack", cause: "From the pack" });
  });
});

describe("past cases: chart geometry", () => {
  const s = scaleFor([...txn.items.map((c) => c.window), txn.today], "pct");

  it("one scale holds every line, with round ticks through zero and sessions −5…+20", () => {
    const all = [...txn.items.flatMap((c) => c.window.pct), ...txn.today.pct].filter((v): v is number => v !== null);
    expect(s.ticks[0]).toBeLessThanOrEqual(Math.min(...all));
    expect(s.ticks.at(-1)).toBeGreaterThanOrEqual(Math.max(...all));
    expect(s.ticks).toContain(0);
    expect(s.xTicks).toEqual([-5, 0, 5, 10, 15, 20]);
    expect(s.x(-5)).toBe(0);
    expect(s.x(20)).toBe(PLOT);
  });

  it("a missing value breaks the line, and the end dot sits on the last value", () => {
    expect(pathOf([0, 1, 2, 3], [1, null, 2, 3], s).match(/M/g)).toHaveLength(2);
    expect(endOf([0, 1, 2], [1, 2, null])).toEqual({ o: 1, v: 2 });
    expect(endOf([0], [null])).toBeNull();
  });

  it("labels", () => {
    expect(tickText(-10, "pct")).toBe(`${MINUS}10%`);
    expect(tickText(0, "swings")).toBe("0");
    expect(tickText(2.5, "swings")).toBe("+2.5");
    expect(sessionText(0)).toBe("the day");
    expect(sessionText(-5)).toBe(`${MINUS}5`);
    expect(valueText(null, "pct")).toBe("n/a");
    expect(valueText(-5.03, "pct")).toBe(`${MINUS}5.03%`);
    expect(valueText(0, "pct")).toBe("0.00%");
    expect(valueText(-0.001, "swings")).toBe("0.00");
  });
});

describe("past cases: the section", () => {
  const render = (cases: Cases, caseParam?: string, date = "2026-11-24") =>
    renderToStaticMarkup(<PastCases cases={cases} date={date} headingId="h" caseParam={caseParam} />);

  it("draws today and every case on one chart per unit, with the list as the control", () => {
    const html = render(txn);
    expect(html.match(/data-testid="past-cases-chart"/g)).toHaveLength(2);
    expect(html.match(/class="pc-today"/g)).toHaveLength(2);
    expect(html.match(/<input[^>]*name="case"/g)).toHaveLength(txn.items.length);
    expect(html.match(/data-testid="case-detail"/g)).toHaveLength(txn.items.length);
    expect(text(html)).toContain("not a rate and not a forecast");
    expect(text(html)).toContain(txn.rule);
    expect(html).not.toMatch(/undefined|NaN|\[object Object\]/);
  });

  it("the URL's case is the one chosen", () => {
    const html = render(txn, "NXPI-2018-05-03");
    const checked = html.match(/<input[^>]*name="case"[^>]*checked=""[^>]*>/g)!;
    expect(checked).toHaveLength(1);
    expect(checked[0]).toContain('value="NXPI-2018-05-03"');
  });

  it("shows the label, the old-event state and the research state for each case", () => {
    const t = text(render(txn));
    expect(t).toContain("Past case, researched later with hindsight");
    expect(t).toContain("Not known: the event data does not reach back that far.");
    expect(t).toContain(CAUSE_STATE_TEXT.none);
  });

  it("a market day draws its benchmark under the case and says so in the list", () => {
    const smh = cardOn("2023-12-19", "own-way-smh").past_cases!;
    const html = render(smh, undefined, "2023-12-19");
    expect(html.match(/class="pc-bench"/g)!.length).toBe(smh.items.filter((c) => c.market_day).length);
    expect(text(html)).toContain("market day");
    expect(text(html)).toContain("net of QQQ it was");
  });

  it("a case under 20 sessions old says how far its line goes", () => {
    const cper = cardOn("2024-05-07", "size-cper").past_cases!;
    expect(text(render(cper, undefined, "2024-05-07"))).toContain("Only 7 sessions so far, so the line stops there.");
  });

  it("with no cases, the pack's note in words", () => {
    const none = cardOn("2024-05-07", "streak-axp").past_cases!;
    const html = render(none, undefined, "2024-05-07");
    expect(text(html)).toMatch(/Today.s move is under 2 usual daily swings: no similar-move base\./);
    expect(html).not.toContain("past-cases-chart");
  });

  it("a researched case that passed shows its text; one that failed never does", () => {
    const ok = new Map([[caseKey(base), { ticker: "TXN", day: base.date, research: "Guidance cut", sources: [], ok: true } satisfies CaseStudy]]);
    const bad = new Map([[caseKey(base), { ticker: "TXN", day: base.date, research: "Guidance cut", sources: [], ok: false } satisfies CaseStudy]]);
    const yes = text(renderToStaticMarkup(<PastCases cases={txn} date="2026-11-24" headingId="h" studies={ok} />));
    const no = text(renderToStaticMarkup(<PastCases cases={txn} date="2026-11-24" headingId="h" studies={bad} />));
    expect(yes).toContain("Guidance cut");
    expect(yes).toContain(CAUSE_STATE_TEXT.researched);
    expect(no).not.toContain("Guidance cut");
    expect(no).toContain(CAUSE_STATE_TEXT.failed);
  });
});
