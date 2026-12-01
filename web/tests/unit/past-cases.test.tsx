import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import real from "@/fixtures/pack-2026-11-24.real.json";
import fixtures from "@/fixtures/briefs.json";
import earningsFixture from "@/fixtures/past-case-earnings.json";
import type { Card, PastCase, PastCases as Cases, PriceHistory } from "@/lib/types";
import {
  CAUSE_STATE_TEXT, PLOT, caseKey, causeState, endOf, eventLine, moveLine, outcomeLines, outcomeWords, pathOf,
  relationText, scaleFor, selectedIndex, sessionText, tickText, valueText, whenText, historyScale, logTicks, historyPath,
  markerCaseKey, priceText, type CaseStudy,
} from "@/lib/past-cases";
import { PastCases } from "@/components/PastCases";
import { MINUS } from "@/lib/format";

const earnings = earningsFixture as unknown as { date: string; card: { ticker: string; past_cases: { items: unknown[] }; chart: { history: PriceHistory } } };
const realCards = (real as unknown as { cards: Card[] }).cards;
const txn = realCards.find((c) => c.lead.subject.startsWith("TXN"))!.past_cases!;
const xlv = realCards.find((c) => c.lead.subject.startsWith("XLV"))!.past_cases!;
const days = (fixtures as unknown as { briefs: { date: string; data_pack: { cards: Card[] } }[] }).briefs;
const cardOn = (date: string, id: string) => days.find((d) => d.date === date)!.data_pack.cards.find((c) => c.id === id)!;
const text = (html: string) =>
  html.replace(/<[^>]+>/g, " ").replace(/&#x27;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, "&").replace(/\s+/g, " ");

// swing_note cleared: the move tests pin the wording without it (the note has its own test).
const base: PastCase = { ...txn.items[0]!, swing_note: null };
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
    expect(eventLine(ev, ev.date, "2026-11-24")).toEqual({ kind: "event", text: "Surveys of Consumers, at 10:00 ET." });
  });

  it("an earnings day prints the pack's verdict as given, the first session that could react, and the source", () => {
    const [beat, missed] = earnings.card.past_cases.items as unknown as PastCase[];
    const b = eventLine(beat!.event, beat!.date, earnings.date);
    expect(b.kind).toBe("event");
    expect(b.text).toBe("NVDA earnings (Q1 20xx), before the open.");
    expect(b.kind === "event" && b.earnings).toMatchObject({
      eps: "EPS $1.10 against Finnhub's EPS estimate of $1.00: beat Finnhub's estimate.",
      reaction: "Reported before the open; this day is the first session that could react.",
      source: { name: "Finnhub earnings calendar", url: "https://finnhub.io/docs/api/earnings-calendar" },
    });
    // Reported the evening before: the report's own day is named.
    const m = eventLine(missed!.event, missed!.date, earnings.date);
    expect(m.text).toBe("NVDA earnings (Q2 20xx), Apr 27, 2023, after the close.");
    expect(m.kind === "event" && m.earnings?.eps).toBe("EPS $0.80 against Finnhub's EPS estimate of $0.95: missed Finnhub's estimate.");
  });

  it("with no verdict, the page says why instead of deciding", () => {
    const ev = {
      event_key: "EARNINGS:X", name: "X earnings", date: "2025-02-06", time_et: "amc",
      earnings: { eps_actual: -0.2, eps_estimate: null, direction: null, label: null, missing: "no estimate stored", estimate_note: "Finnhub's EPS estimate" },
    };
    const line = eventLine(ev, "2025-02-07", "2026-11-24");
    expect(line.kind === "event" && line.earnings?.eps).toBe(`EPS ${MINUS}$0.20; no Finnhub's EPS estimate stored. No estimate stored.`);
    expect(whenText("bmo")).toBe("before the open");
    expect(whenText("10:00")).toBe("at 10:00 ET");
    expect(whenText("later")).toBeNull();
  });

  it("an unusually calm stretch before the day is said beside the size in swings", () => {
    const calm = (earnings.card.past_cases.items as unknown as PastCase[])[0]!;
    expect(moveLine(calm)).toContain("usual daily swings; unusually calm before this day, so the size in swings overstates it)");
  });

  it("on a day the benchmark traded away from its index, the move is net of the index", () => {
    const c = withCase({ market_day: true, move: { return: -0.03, z: -4, benchmark: "SPY", benchmark_return: -0.0072, net_return: -0.0228, index_return: -0.0005, net_of_index: -0.0295 } });
    expect(moveLine(c)).toBe(`fell 3.00% (4.0 usual daily swings); the whole market moved hard that day, and SPY traded away from its index, so net of the index it was ${MINUS}2.95%`);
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

describe("past cases: the long chart", () => {
  const h = earnings.card.chart.history;

  it("puts a log price scale on the whole history, with round ticks and a few year labels", () => {
    const s = historyScale(h.dates, h.closes);
    expect(s.log).toBe(true);
    expect(s.ticks.length).toBeGreaterThanOrEqual(3);
    expect(s.ticks.length).toBeLessThanOrEqual(8);
    expect(s.years.length).toBeGreaterThan(1);
    expect(s.years.length).toBeLessThanOrEqual(7);
    expect(s.x(0)).toBe(0);
    expect(s.x(h.dates.length - 1)).toBe(PLOT);
    // Higher prices sit higher on the page, and every close is inside the box.
    const ys = h.closes.map(s.y);
    expect(Math.min(...ys)).toBeGreaterThan(0);
    expect(Math.max(...ys)).toBeLessThan(PLOT);
    expect(historyPath(h.closes, s).match(/M/g)).toHaveLength(1);
  });

  it("log ticks are round and inside the range; prices print plainly", () => {
    expect(logTicks(3, 900)).toEqual([5, 10, 20, 50, 100, 200, 500]);
    expect(logTicks(40, 60)).toEqual([40, 50, 60]);
    expect(priceText(1234)).toBe("$1,234");
    expect(priceText(12.5)).toBe("$12.5");
    expect(priceText(0.85)).toBe("$0.85");
    expect(markerCaseKey("NVDA:2020-01-27")).toBe("NVDA-2020-01-27");
    expect(markerCaseKey(null)).toBeNull();
  });

  it("marks every similar day; a shown case's marker chooses that case, the rest are in a table", () => {
    const cases = earnings.card.past_cases as unknown as Cases;
    const html = renderToStaticMarkup(
      <PastCases cases={cases} date={earnings.date} headingId="h" history={h} ticker={earnings.card.ticker} />,
    );
    const t = text(html);
    expect(t).toContain(`NVDA since ${h.dates[0]!.slice(0, 4)}, each week’s close adjusted for splits and dividends, on a log scale`);
    const caseMarks = h.markers.filter((m) => m.case);
    expect(html.match(/class="pc-hit pc-hit--mark"/g)).toHaveLength(caseMarks.length);
    for (const m of caseMarks) {
      const i = cases.items.findIndex((c) => caseKey(c) === markerCaseKey(m.case));
      expect(i).toBeGreaterThanOrEqual(0);
      expect(html).toContain(`data-pick="${i}"`);
    }
    expect(html.match(/<tr>/g)!.length).toBeGreaterThanOrEqual(h.markers.length);
    expect(t).toContain(`All ${h.markers.length} similar days on this chart`);
    expect(html).not.toMatch(/undefined|NaN|\[object Object\]/);
  });
});
