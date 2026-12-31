import { readFileSync, readdirSync } from "node:fs";
import { withoutPopovers } from "./text";
import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import real from "@/fixtures/pack-2026-11-24.real.json";
import fixtures from "@/fixtures/briefs.json";
import earningsFixture from "@/fixtures/past-case-earnings.json";
import caseStudiesFixture from "@/fixtures/case-studies.json";
import type { Card, PastCase, PastCases as Cases, PriceHistory } from "@/lib/types";
import {
  CAUSE_STATE_TEXT, PLOT, caseKey, causeState, drawsHistory, endOf, eventLine, fundLine, moveLine, outcomeLines, outcomeWords, pathOf,
  casesLine, relationText, scaleFor, selectedIndex, sessionText, tickText, valueText, whenText, historyScale, logTicks, historyPath,
  markerCaseKey, marksOn, ofLatest, shareText, citedText, researchedCause, researchedLine, SEARCH_STARTS, UNDER_THE_START, type CaseStudy,
} from "@/lib/past-cases";
import { CASE_STUDY_SELECT, selectRow } from "@/lib/case-studies";
import { APART_DAYS, SimilarTrigger } from "@/components/SimilarTrigger";
import { CardDetail as CardView } from "@/components/CardView";
import { PastCases } from "@/components/PastCases";
import { Segments } from "@/components/Segments";
import { MINUS } from "@/lib/format";

const earnings = earningsFixture as unknown as { date: string; card: { ticker: string; past_cases: { items: unknown[] }; chart: { history: PriceHistory } } };
const studyRows = (caseStudiesFixture as unknown as { rows: Record<string, unknown>[] }).rows;
const realCards = (real as unknown as { cards: Card[] }).cards;
const txn = realCards.find((c) => c.lead.subject.startsWith("TXN"))!.past_cases!;
const xlv = realCards.find((c) => c.lead.subject.startsWith("XLV"))!.past_cases!;
const days = (fixtures as unknown as { briefs: { date: string; data_pack: { cards: Card[] } }[] }).briefs;
const cardOn = (date: string, id: string) => days.find((d) => d.date === date)!.data_pack.cards.find((c) => c.id === id)!;
const text = (html: string) =>
  withoutPopovers(html).replace(/<[^>]+>/g, " ").replace(/&#x27;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, "&").replace(/\s+/g, " ");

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
    expect(relationText({ relation: "own", group: null })).toBe("its own past day");
    expect(relationText({ relation: "industry_peer", group: "Semiconductors" })).toBe("industry peer, Semiconductors");
    expect(relationText({ relation: "fund_stand_in", group: "XLV" })).toBe("a large holding of the XLV fund");
  });

  it("says whose days they are, so another company's day is never taken for the card's own", () => {
    const of = (...relations: string[]) => relations.map((relation) => ({ relation }));
    const line = (ticker: string | null, ...relations: string[]) => casesLine(of(...relations), ticker, "2026-11-24");
    expect(line("TXN", "own", "own", "own", "industry_peer", "industry_peer", "sector_peer"))
      .toBe("6 past days with a move like the one on Nov 24, 2026: 3 of TXN’s own and 3 of other stocks.");
    expect(line("TXN", "own", "sector_peer")).toBe("2 past days with a move like the one on Nov 24, 2026: 1 of TXN’s own and 1 of another stock.");
    expect(line("XLV", "own", "fund_stand_in", "fund_stand_in")).toBe("3 past days with a move like the one on Nov 24, 2026: 1 of XLV’s own and 2 of its large holdings.");
    expect(line("LQD", "own", "own")).toBe("2 past days of LQD’s own with a move like the one on Nov 24, 2026.");
    expect(line("LQD", "own")).toBe("1 past day of LQD’s own with a move like the one on Nov 24, 2026.");
    expect(line("TXN", "industry_peer", "sector_peer")).toBe("2 past days of other stocks with a move like the one on Nov 24, 2026.");
    expect(line("TXN", "industry_peer")).toBe("1 past day of another stock with a move like the one on Nov 24, 2026.");
    expect(line("XLV", "fund_stand_in")).toBe("1 past day of a large holding of the XLV fund with a move like the one on Nov 24, 2026.");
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
    // 12:00 stands for the feed's "during market hours" on a company's results, and is a clock time on anything else.
    const noon = eventLine({ ...ev, time_et: "12:00" }, "2025-02-07", "2026-11-24");
    expect(noon.kind === "event" && noon.text).toBe("X earnings, Feb 6, 2025, during market hours.");
    const release = eventLine({ event_key: "CPI", name: "CPI", date: "2025-02-07", time_et: "12:00" }, "2025-02-07", "2026-11-24");
    expect(release.kind === "event" && release.text).toBe("CPI, at 12:00 ET.");
  });

  it("an unusually calm stretch before the day is said beside the size in swings", () => {
    const calm = (earnings.card.past_cases.items as unknown as PastCase[])[0]!;
    expect(moveLine(calm)).toContain("times its usual daily swing (unusually calm before this day, so the size in swings overstates it)");
  });

  it("on a day the benchmark traded away from its index, the move is net of the index", () => {
    const c = withCase({ market_day: true, move: { return: -0.03, z: -4, benchmark: "SPY", benchmark_return: -0.0072, net_return: -0.0228, index_return: -0.0005, net_of_index: -0.0295 } });
    expect(moveLine(c)).toBe(`fell 3.00%, 4.0 times its usual daily swing; the whole market moved hard that day, and SPY traded away from its index, so net of the index it was ${MINUS}2.95%`);
  });

  it("the move, and net of the market on a market day", () => {
    expect(moveLine(withCase({ move: { return: -0.085, z: -10.9, benchmark: "SPY", benchmark_return: -0.01, net_return: -0.075 }, market_day: false })))
      .toBe("fell 8.50%, 10.9 times its usual daily swing");
    expect(moveLine(withCase({ move: { return: -0.085, z: -10.9, benchmark: "SPY", benchmark_return: -0.03, net_return: -0.055 }, market_day: true })))
      .toBe(`fell 8.50%, 10.9 times its usual daily swing; the whole market moved hard that day, so net of SPY it was ${MINUS}5.50%`);
  });

  it("the fund the move is measured against, and what it did that day", () => {
    const fund = (move: Partial<PastCase["move"]>, over: Partial<PastCase> = {}) => fundLine(withCase({ ...over, move: { ...base.move, ...move } }));
    expect(fund({ benchmark: "XLK", benchmark_return: 0.0091 })).toBe("That day XLK rose 0.91%.");
    expect(fund({ benchmark: "SPY", benchmark_return: -0.03 }, { market_day: true })).toBe("That day SPY fell 3.00%.");
    expect(fund({ benchmark: "SPY", benchmark_return: 0.00004 })).toBe("That day SPY was unchanged.");
    // A missing figure is left out, never a zero; and a fund is not set beside itself.
    for (const none of [null, undefined, Number.NaN]) expect(fund({ benchmark_return: none as null })).toBeNull();
    expect(fund({ benchmark: null })).toBeNull();
    expect(fund({ benchmark: base.ticker })).toBeNull();
    // The fund parted from its index that day: the move is net of the index, and the notice gives both returns.
    expect(fund({ benchmark: "SPY", benchmark_return: -0.0072, index_return: -0.0005, net_of_index: -0.0295 }, { market_day: true })).toBeNull();
  });

  it("what came next, in swings and in words, and not yet when pending", () => {
    const c = withCase({ outcome: { pending: false, swings_1: 0.5, swings_5: -2.1, swings_20: null, follow: true, give_back: false } });
    expect(outcomeLines(c).map((l) => l.text)).toEqual(["rose by 0.5 times its usual daily swing", "fell by 2.1 times one day’s usual swing", "not known yet"]);
    // Stored to two decimals: one that prints as 0.0 has no direction to tell, and is not none.
    for (const x of [0, 0.04, -0.04]) {
      const at = outcomeLines(withCase({ outcome: { ...c.outcome, swings_1: x, swings_5: x } })).map((l) => l.text);
      expect(at).toEqual(["moved by under 0.1 times its usual daily swing", "moved by under 0.1 times one day’s usual swing", "not known yet"]);
    }
    expect(outcomeWords(c)).toMatch(/kept going/);
    expect(outcomeWords(withCase({ outcome: { ...c.outcome, follow: false, give_back: true } }))).toMatch(/gave the move back/);
    expect(outcomeWords(withCase({ outcome: { ...c.outcome, pending: true } }))).toMatch(/not known yet/);
  });

  it("the cause: withdrawn whatever its checks found, shown only when they passed, else only the status", () => {
    const study = (over: Partial<CaseStudy>): CaseStudy => ({
      ticker: "TXN", day: "2018-01-24", ok: true, sources: [],
      research: { basis: "inferred", reported: "", reading: "Guidance was cut", cause_type: "own_results", via: [] }, ...over,
    });
    expect(causeState(undefined)).toEqual({ state: "none" });
    expect(causeState(study({})).state).toBe("researched");
    expect(causeState(study({ ok: false }))).toEqual({ state: "failed" });
    expect(causeState(study({ ok: null }))).toEqual({ state: "failed" });
    expect(causeState(study({ superseded_at: "2026-12-01T09:00:00Z", superseded_reason: " Wrong week. " })))
      .toEqual({ state: "withdrawn", reason: "Wrong week." });
    expect(causeState(study({ ok: false, superseded_at: "2026-12-01T09:00:00Z" }))).toEqual({ state: "withdrawn", reason: null });
    // Passed its checks but not in a shape the page knows: nothing of it is shown.
    expect(causeState(study({ research: "Guidance cut" }))).toEqual({ state: "unreadable" });
    expect(causeState(study({ research: { basis: "reported", reported: "", reading: "x" } }))).toEqual({ state: "unreadable" });
  });

  it("the case_studies row is the only source: a cause the pack carries, with no row, is not researched", () => {
    const packCause = withCase({
      cause: { basis: "reported", reported: "Pack text [1].", reading: "", cause_type: "own_results", via: [],
        sources: [{ url: "https://example.com/pack", title: "Pack source" }] },
    } as Partial<PastCase>);
    expect(causeState(undefined)).toEqual({ state: "none" });
    const html = renderToStaticMarkup(<PastCases cases={{ ...txn, items: [packCause, ...txn.items.slice(1)] }} date="2026-11-24" headingId="h" />);
    expect(html).not.toContain("Pack text");
    expect(html).not.toContain("example.com/pack");
  });

  it("a citation to a source with no web link stays plain text, never an empty link", () => {
    const c = researchedCause({ basis: "reported", reported: "Cut [1], said [2].", reading: "" },
      [{ url: "", title: "No link" }, { url: "https://example.com/ok", title: "Linked" }], null)!;
    const html = renderToStaticMarkup(<Segments segs={c.reported} sources={c.sources} />);
    expect(html).not.toContain('href=""');
    expect(html).toContain('<span class="cite cite--plain">[1]</span>');
    expect(html).toMatch(/<a class="cite" href="https:\/\/example.com\/ok"[^>]*>\[2\]<\/a>/);
  });

  it("the research's [N] become citations, and only for a source that exists", () => {
    expect(citedText("Smelters cut output [1], then more [3].", 2)).toEqual([
      { text: "Smelters cut output " }, { text: "[1]", format: "source", value: 1 }, { text: ", then more " }, { text: "[3]" }, { text: "." },
    ]);
    const c = researchedCause(
      { basis: "reported", reported: "Cut [1].", reading: "", cause_type: "made_up" },
      [{ url: "javascript:alert(1)", title: "T", date: "2024-02-23T00:00:00Z", later: true, gist: "G" }],
      "2026-11-30T23:10:00+00:00",
    )!;
    expect(c.cause_type).toBeNull();
    expect(c.sources[0]).toMatchObject({ url: "", published: "2024-02-23", later: true });
    expect(c.researched_at).toBe("2026-11-30");
    expect(researchedLine(c)).toBe("Researched later, with hindsight, on Nov 30, 2026.");
  });

  it("the page selects only the allowed columns: never the model, usage or cost", () => {
    expect(CASE_STUDY_SELECT).toBe(
      "ticker,day,research,sources,ok:validator_ok,research_version,researched_at,hindsight,superseded_at,superseded_reason",
    );
    for (const col of ["model", "usage", "cost_usd", "validator"]) expect(CASE_STUDY_SELECT.split(",")).not.toContain(col);
    const row = selectRow(studyRows[0]!);
    expect(Object.keys(row).sort()).toEqual([
      "day", "hindsight", "ok", "research", "research_version", "researched_at", "sources", "superseded_at", "superseded_reason", "ticker",
    ]);
    expect(row.ok).toBe(true);
    // As the generated column reads it: only a validator whose ok is true is true.
    expect(selectRow({ ...studyRows[0]!, validator: { ok: "yes" } }).ok).toBe(false);
    expect(selectRow({ ...studyRows[0]!, validator: null }).ok).toBeNull();
    expect(selectRow({ ...studyRows[0]!, validator: null, validator_ok: true }).ok).toBe(true);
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

  it("every case names its fund's move that day, right under its own", () => {
    const line = (html: string, key: string) =>
      new RegExp(`data-case="${key}".*?daily swing[^<]*\\.</p><p data-testid="case-fund">([^<]*)</p>`).exec(html)?.[1];
    // The stored figures: SOXX -0.02289 and -0.06892, XLK +0.00226; SPY +0.09060.
    const chips = render(txn);
    expect(line(chips, "TXN-2018-01-24")).toBe("That day SOXX fell 2.29%.");
    expect(line(chips, "TXN-2014-10-10")).toBe("That day SOXX fell 6.89%.");
    expect(line(chips, "NXPI-2018-05-03")).toBe("That day XLK rose 0.23%.");
    // Parted from its index three days before, not on the case's own day: the line stays.
    expect(line(render(xlv), "XLV-2020-03-24")).toBe("That day SPY rose 9.06%.");
    for (const cases of [...realCards, ...days.flatMap((d) => d.data_pack.cards)].flatMap((c) => c.past_cases ?? [])) {
      expect(render(cases).match(/data-testid="case-fund"/g)?.length ?? 0).toBe(cases.items.length);
    }
  });

  it("on a day the fund parted from its index, the case says both returns once, in its notice, and no third measure", () => {
    const parted = withCase({
      market_day: true, benchmark_gap: true,
      move: { return: -0.03, z: -4, benchmark: "SPY", benchmark_return: -0.0072, net_return: -0.0228, index_return: -0.0005, net_of_index: -0.0295 },
      benchmark_check: { ...xlv.items.find((c) => c.benchmark_gap)!.benchmark_check!, lines: ["SPY closed 0.67% below the S&P 500 on 2018-01-24 (SPY -0.72%, index -0.05%)"] },
    });
    const html = render({ ...txn, items: [parted] });
    expect(html).not.toContain('data-testid="case-fund"');
    // The whole case, down to its path in numbers.
    expect(text(/<section class="pc-detail".*?<\/section>/.exec(html)![0]).split(" The path in numbers")[0]!.trim()).toBe(
      "TXN, Wednesday, January 24, 2018 Past case, researched later with hindsight. Its own past day. "
      + "Fell 3.00%, 4.0 times its usual daily swing; the whole market moved hard that day, and SPY traded away from its index, "
      + `so net of the index it was ${MINUS}2.95%. `
      + "SPY closed 0.67% below the S&P 500 on 2018-01-24 (SPY -0.72%, index -0.05%) "
      + "Event that day Not known: the event data does not reach back that far. "
      + "What came next From that day’s close: 1 trading day on: rose by 0.5 times its usual daily swing 5 trading days on: rose by 0.7 times one day’s usual swing "
      + "20 trading days on: fell by 5.9 times one day’s usual swing "
      + "Moves add up over time: over 20 trading days, about 3 times one day’s usual swing is ordinary. "
      + "Over the next 5 trading days it neither kept going nor gave the move back. "
      + "Why it moved Not researched yet.",
    );
  });

  it("the chart and its table run to day 20 against one day's swing, and say so; the note speaks of each path", () => {
    const html = render(txn);
    expect([...html.matchAll(/<p class="pc-chart__axis"[^>]*>(.*?)<\/p>/g)].map((m) => m[1])).toEqual(["% from the close before the day", "Times one day’s usual swing, from the close before the day"]);
    expect(text(/<fieldset class="choice past-cases__units".*?<\/fieldset>/.exec(html)![0])).toContain("% from the day before Times one day’s usual swing");
    const heads = [...html.matchAll(/<thead[^>]*>.*?<\/thead>/g)].map((m) => text(m[0]).trim());
    expect(heads).toHaveLength(txn.items.length);
    for (const h of heads) expect(h).toMatch(/^Session % from the day before Times one day’s usual swing( [A-Z]+, %)?$/);
    expect(html.match(/data-testid="swing-note"/g)).toHaveLength(1);
    expect(text(/data-testid="swing-note">.*?<\/p>/.exec(html)![0])).toMatch(/Each path’s usual daily swing\b.* is worked out from the year before its own day\. Over many years, about two days in three stay within it\./);
  });

  it("what came next says where its swings start, also on a case too recent for all three", () => {
    const next = (c: PastCase) => text(/data-testid="case-next">.*?<\/dd>/.exec(render({ ...txn, items: [c] }))![0].replace(/^[^>]*>/, "")).trim();
    const c = withCase({});
    const outcome = { pending: false, swings_1: -3.77, swings_5: -4.87, swings_20: null, follow: false, give_back: true };
    expect(next({ ...c, outcome, window: { ...c.window, complete: false, sessions_after: 9 } })).toBe(
      "From that day’s close: 1 trading day on: fell by 3.8 times its usual daily swing 5 trading days on: fell by 4.9 times one day’s usual swing "
      + "20 trading days on: not known yet Moves add up over time: over 20 trading days, about 3 times one day’s usual swing is ordinary. Over the next 5 trading days it gave the move back. "
      + "Only 9 trading days so far, so the chart’s line stops there.",
    );
  });

  it("every stored case's figures close: its move less its fund's is the net one", () => {
    // Read from every fixture file: the two figures stand side by side, so they must be of the same day and plain.
    const moves: [string, PastCase["move"]][] = [];
    const walk = (o: unknown, file: string): void => {
      if (Array.isArray(o)) return o.forEach((v) => walk(v, file));
      if (!o || typeof o !== "object") return;
      const { move, ticker, date } = o as { move?: PastCase["move"]; ticker?: string; date?: string };
      if (move && typeof move === "object" && "net_return" in move) moves.push([`${file} ${ticker} ${date}`, move]);
      Object.values(o).forEach((v) => walk(v, file));
    };
    for (const f of readdirSync("fixtures").filter((n) => n.endsWith(".json"))) walk(JSON.parse(readFileSync(`fixtures/${f}`, "utf8")), f);
    const both = moves.filter(([, m]) => typeof m.net_return === "number" && typeof m.benchmark_return === "number");
    expect(both.length).toBeGreaterThan(90);
    expect(both.filter(([, m]) => Math.abs(m.return - m.benchmark_return! - m.net_return!) > 1e-9).map(([where]) => where)).toEqual([]);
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
    expect(text(render(cper, undefined, "2024-05-07"))).toContain("Only 7 trading days so far, so the chart’s line stops there.");
  });

  describe("with no cases", () => {
    const shown = (date: string, id: string, over: object = {}, ticker?: string | null) => {
      const card = cardOn(date, id);
      const cases = { ...card.past_cases!, ...over } as NonNullable<Card["past_cases"]>;
      const html = renderToStaticMarkup(
        <PastCases cases={cases} date={date} headingId="h" ticker={ticker === undefined ? card.ticker : ticker} />);
      expect(html).not.toContain("past-cases-chart");
      return text(/data-testid="past-cases-note">(.*?)<\/p>/.exec(html)![1]!);
    };
    const none = (size: string) =>
      `None shown. The search goes by the size of the day’s price move and starts from about 2 usual daily swings; ${size}`;

    it("a day under the search's start says what the search goes by, where it starts, and the card's own size", () => {
      expect(shown("2024-05-07", "streak-axp")).toBe(none("AXP’s was 1.3 that day."));
      expect(shown("2024-12-03", "streak-jnj-200d")).toBe(none("JNJ’s was 0.1 that day."));
      // A fall has no sign here, and a size that prints as nothing is not none.
      expect(shown("2024-12-03", "volume-xlre")).toBe(none("XLRE’s was 0.4 that day."));
      expect(shown("2024-12-03", "volume-ktos")).toBe(none("KTOS’s was under 0.1 that day."));
    });

    it("a size that prints as the start itself is just under it: the search reads a finer figure than the one stored", () => {
      expect(shown("2024-10-11", "streak-pep-200d")).toBe(none("PEP’s was just under that."));
      const today = cardOn("2024-05-07", "streak-axp").past_cases!.today;
      const at = (v: number) => ({ today: { ...today, swings: today.swings.map((s, i) => (today.offsets[i] === 0 ? v : s)) } });
      expect(shown("2024-05-07", "streak-axp", at(1.94))).toBe(none("AXP’s was 1.9 that day."));
      for (const v of [1.96, 2.04, -2.3]) expect(shown("2024-05-07", "streak-axp", at(v)), String(v)).toBe(none("AXP’s was just under that."));
    });

    it("any other stored note, or no stored size for the day, stays as stored", () => {
      const stored = "Today's move is under 2 usual daily swings: no similar-move base.";
      const today = cardOn("2024-05-07", "streak-axp").past_cases!.today;
      expect(shown("2024-05-07", "streak-axp", { note: "no earlier day moved as far in the same direction" }))
        .toBe("No earlier day moved as far in the same direction.");
      expect(shown("2024-05-07", "streak-axp", { note: "today's move is under 3 usual daily swings: no similar-move base" }))
        .toBe("Today's move is under 3 usual daily swings: no similar-move base.");
      expect(shown("2024-05-07", "streak-axp", { today: { ...today, swings: today.swings.map(() => null) } })).toBe(stored);
      expect(shown("2024-05-07", "streak-axp", { today: { ...today, offsets: today.offsets.map((o) => o - 1) } })).toBe(stored);
      expect(shown("2024-05-07", "streak-axp", { today: undefined })).toBe(stored);
      expect(shown("2024-05-07", "streak-axp", {}, null)).toBe(stored);
      expect(shown("2024-05-07", "streak-axp", { note: null })).toBe("No similar past days were found.");
    });

    it("the sentence it answers, and the 2 in it, are the analyst's own", () => {
      const src = readFileSync(new URL("../../../analyst/src/mca/stats/past_cases.py", import.meta.url), "utf8");
      const start = /^MIN_TODAY = (\d+(?:\.\d+)?) /m.exec(src)![1]!;
      const note = /note = \(f"(today's move is under \{MIN_TODAY:g\} [^"]+)"/.exec(src)![1]!;
      expect(note.replace("{MIN_TODAY:g}", String(Number(start)))).toBe(UNDER_THE_START);
      expect(Number(start)).toBe(SEARCH_STARTS);
    });
  });

  it("each research state, from the fixture rows: only a passed, unwithdrawn record shows any of its text", () => {
    const cper = cardOn("2024-05-07", "size-cper").past_cases!;
    const studies = new Map(studyRows.map(selectRow).map((r) => [caseKey({ ticker: r.ticker, date: r.day }), r]));
    const html = renderToStaticMarkup(<PastCases cases={cper} date="2024-05-07" headingId="h" studies={studies} />);
    const detail = (key: string) => {
      const at = html.indexOf(`data-case="${key}"`);
      return html.slice(at, html.indexOf("</section>", at));
    };
    const state = (key: string) => /data-testid="case-cause" data-state="([a-z]+)"/.exec(detail(key))![1];
    expect(state("CPER-2016-05-09")).toBe("none");
    expect(state("CPER-2024-02-23")).toBe("researched");
    expect(state("CPER-2023-12-19")).toBe("researched");
    expect(state("CPER-2024-04-26")).toBe("researched");
    expect(state("CPER-2019-09-23")).toBe("failed");
    expect(state("CPER-2018-03-29")).toBe("withdrawn");

    const reported = text(detail("CPER-2024-02-23"));
    expect(reported).toContain("Researched later, with hindsight, on Nov 30, 2026.");
    expect(reported).toContain("Cause reported by a cited source");
    expect(reported).toContain("Commodity prices");
    expect(reported).toContain("Our reading, not confirmed by a source");
    expect(reported).toContain("Example Markets Review: “What moved copper this quarter” , Apr 2, 2024 , published later");
    expect(reported).toContain("It can support our reading, never a reported cause.");
    expect(detail("CPER-2024-02-23")).toContain('href="https://example.com/synthetic/smelters-restart-output"');
    expect(detail("CPER-2024-02-23")).toMatch(/<a class="cite" href="https:\/\/example.com\/synthetic\/smelters-restart-output"[^>]*>\[1\]<\/a>/);
    expect(text(detail("CPER-2023-12-19"))).toContain("Cause inferred, not confirmed by a source");
    expect(detail("CPER-2023-12-19")).not.toContain('data-testid="reported"');
    expect(text(detail("CPER-2024-04-26"))).toContain("No cause found");
    expect(detail("CPER-2024-04-26")).not.toContain('data-testid="cause-sources"');

    expect(text(detail("CPER-2019-09-23"))).toContain(CAUSE_STATE_TEXT.failed);
    expect(text(detail("CPER-2018-03-29"))).toContain(`${CAUSE_STATE_TEXT.withdrawn} Why: The cited report was about a tariff decision`);
    expect(html).not.toContain("must never appear");
    expect(html).not.toContain("synthetic-model");
    expect(text(detail("CPER-2016-05-09"))).toContain(CAUSE_STATE_TEXT.none);
  });
});

describe("past cases: what they are not", () => {
  const drawn = (cases: Cases, date: string) => text(renderToStaticMarkup(<PastCases cases={cases} date={date} headingId="h" />));
  const PICKED = "days with a known event are preferred, then the largest moves.";

  it("no case is called the closest: TXN's own three moved 7.9 to 10.6 of its usual swings on a day of 5.6", () => {
    expect(txn.today.swings.at(-1)).toBe(-5.57);
    expect(txn.items.slice(0, 3).map((c) => c.window.swings[c.window.offsets.indexOf(0)])).toEqual([-10.62, -8.95, -7.86]);
    const all = [["2026-11-24", txn], ["2026-11-24", xlv], ...days.flatMap((d) => d.data_pack.cards.filter((c) => c.past_cases?.items.length).map((c) => [d.date, c.past_cases!] as const))] as [string, Cases][];
    expect(all.length).toBeGreaterThan(15);
    for (const [date, cases] of all) {
      const said = drawn(cases, date);
      expect(said).not.toMatch(/closest (individual )?(case|day)/i);
      expect(said).toContain(`Each is one case: not a rate and not a forecast. They are not picked for being closest in size: ${PICKED}`);
      expect(said).toContain(`The ${cases.items.length} cases shown, lined up on their own day`);
    }
  });

  it("one case is spoken of as one", () => {
    const said = drawn({ ...txn, items: txn.items.slice(0, 1) }, "2026-11-24");
    expect(said).toContain(`It is not picked for being closest in size: ${PICKED}`);
    expect(said).toContain("The one case shown, lined up on its own day");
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

  it("log ticks are round and inside the range, and print plainly", () => {
    expect(logTicks(3, 900)).toEqual([5, 10, 20, 50, 100, 200, 500]);
    expect(logTicks(40, 60)).toEqual([40, 50, 60]);
    expect([1000, 100, 12.5, 0.05].map(shareText)).toEqual(["1,000%", "100%", "12.5%", "0.05%"]);
    expect(markerCaseKey("NVDA:2020-01-27")).toBe("NVDA-2020-01-27");
    expect(markerCaseKey(null)).toBeNull();
  });

  it("draws the closes against the latest one, and nothing without a latest close", () => {
    expect(ofLatest([50, 25, 100])).toEqual([50, 25, 100]);
    expect(ofLatest([10, 5, 20])).toEqual([50, 25, 100]);
    for (const bad of [[], [1, 0], [1, NaN]]) expect(ofLatest(bad)).toEqual([]);
  });

  it("marks every similar day; a shown case's marker chooses that case, the rest are in a table", () => {
    const cases = earnings.card.past_cases as unknown as Cases;
    const html = renderToStaticMarkup(
      <PastCases cases={cases} date={earnings.date} headingId="h" history={h} ticker={earnings.card.ticker} />,
    );
    const t = text(html);
    expect(t).toContain(`NVDA since ${h.dates[0]!.slice(0, 4)}, each week’s close as a percent of the latest, with dividends and splits counted, on a log scale`);
    // Adjusted closes are nobody's price, so no dollars on the chart.
    expect(/<figure class="pc-history".*?<\/figure>/s.exec(html)![0]).not.toContain("$");
    // The VIX is an index: it pays nothing and never splits.
    const vix = text(renderToStaticMarkup(<PastCases cases={cases} date={earnings.date} headingId="h" history={h} ticker="VIX" />));
    expect(vix).toContain("each week’s close as a percent of the latest, on a log scale");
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

describe("the chart's marks and the days counted under it: two numbers, each said to be what it is", () => {
  const packs = [...days.map((d) => ({ date: d.date, cards: d.data_pack.cards })), { date: "2026-11-24", cards: realCards }];
  const both = packs.flatMap(({ date, cards }) =>
    cards.filter((c) => c.similar_trigger && drawsHistory(c.chart?.history, c.ticker)).map((c) => ({ date, c, t: c.similar_trigger!, h: c.chart!.history! })));
  const page = (date: string, c: Card) => text(renderToStaticMarkup(<CardView card={c} rank={1} status="stats_only" date={date} />));
  const LEFT_OUT = "less than 20 trading days after one already counted is left out, because days that close together are not separate cases.";

  it("agree on every stored card: the block names the chart's number, and why its own is lower", () => {
    let differ = 0;
    for (const { date, c, t, h } of both) {
      const html = page(date, c);
      const n = marksOn(h).length;
      expect(html, c.id).toMatch(new RegExp(`All ${n} similar days on this chart`));
      expect(html, c.id).not.toMatch(/all matching|every day that matched|a few individual days/i);
      if (n === t.n_matches) {
        expect(html, c.id).toMatch(new RegExp(`: ${n} past days since \\d{4}, the latest on \\w{3} \\d+, \\d{4}\\. `));
        expect(html, c.id).not.toContain("already counted");
      } else {
        differ++;
        expect(html, c.id).toMatch(new RegExp(`: ${n} past days since \\d{4}\\. ${t.n_matches} are counted here, the latest of them on \\w{3} \\d+, \\d{4}: a day ${LEFT_OUT}`));
      }
    }
    expect([both.length, differ]).toEqual([17, 13]);
  });

  it("follow from one another: the marks, thinned by the rule the sentence gives, are the days counted", () => {
    // Weekdays stand for trading days: the packs carry no list of holidays.
    const weekday = (d: string) => { const n = Date.parse(d) / 864e5 + 3; return Math.floor(n / 7) * 5 + Math.min(n % 7, 5); };
    for (const { c, t, h } of both) {
      const marked = marksOn(h).map((k) => k.m.date).sort();
      const kept: string[] = [];
      for (const d of marked) if (!kept.length || weekday(d) - weekday(kept.at(-1)!) >= APART_DAYS) kept.push(d);
      expect(kept.length, c.id).toBe(t.n_matches);
      expect(marked[0], c.id).toBe(t.first_date);
      for (const d of t.dates) expect(marked, c.id).toContain(d);
    }
  });

  it("the 20 is the analyst's own, and the pack is made with it", () => {
    const src = (f: string) => readFileSync(new URL(`../../../analyst/src/mca/${f}`, import.meta.url), "utf8");
    const gaps = [...src("stats/analogs.py").matchAll(/^def similar_move(?:_z)?\([^)]*?min_gap: int = (\d+)/gm)].map((m) => Number(m[1]));
    expect(gaps).toEqual([APART_DAYS, APART_DAYS]);
    expect(src("pipeline.py")).toContain("analogs.similar_move(rets[t], asof)");
  });

  it("says what fits when one day is counted, and when no chart gives the other number", () => {
    const { t } = both.find(({ c }) => c.id === "size-txn")!;
    const line = (trigger: typeof t, marked?: number) =>
      /data-testid="trigger-count">([^<]*)</.exec(renderToStaticMarkup(<SimilarTrigger trigger={trigger} subject="TXN" check="size" headingId="t" marked={marked} />))![1]!;
    const one = { ...t, n_matches: 1, dates: ["2008-10-15"], first_date: "2008-10-15", cases: [] };
    expect(line(one, 3)).toContain(`: 3 past days since 2008. 1 is counted here, on Oct 15, 2008: a day ${LEFT_OUT}`);
    expect(line(one, 1)).toMatch(/: 1 past day since 2008, on Oct 15, 2008\.$/);
    for (const marked of [undefined, 21]) {
      expect(line(t, marked)).toMatch(new RegExp(`: 22 past days counted since 2002, the latest of them on Nov 5, 2026\\. A day ${LEFT_OUT}$`));
    }
  });
});

describe("the two folds: what a reader must not miss stands outside them", () => {
  const packs = [...days.map((d) => ({ date: d.date, cards: d.data_pack.cards })), { date: "2026-11-24", cards: realCards }];
  const all = packs.flatMap(({ date, cards }) => cards.filter((c) => c.past_cases || c.similar_trigger).map((c) => ({ date, c })));
  const html = (date: string, c: Card, caseParam?: string) =>
    renderToStaticMarkup(<CardView card={c} rank={1} status="stats_only" date={date} caseParam={caseParam} />);
  /** The card with every fold shut: its line stays, what is inside goes. */
  const shut = (h: string) => {
    let out = "", depth = 0, last = 0;
    for (const m of h.matchAll(/<details\b[^>]*>|<\/details>/g)) {
      if (depth === 0) out += h.slice(last, m.index);
      if (m[0].startsWith("<details")) {
        if (depth++ === 0) out += /<summary[^>]*>.*?<\/summary>/s.exec(h.slice(m.index))![0];
      } else depth--;
      last = m.index! + m[0].length;
    }
    return text(out + h.slice(last));
  };

  it("every warning about the whole, on every stored card, without opening anything", () => {
    const seen = { cases: 0, own: 0, mixed: 0, few: 0, enough: 0, context: 0 };
    for (const { date, c } of all) {
      const open = shut(html(date, c));
      const items = c.past_cases?.items.length ?? 0;
      if (items > 0) {
        seen.cases++;
        const own = c.past_cases!.items.filter((x) => x.ticker === c.ticker).length;
        const said = /(\d+) past days?( of \S+’s own)? with a move like the one on [A-Z][a-z]{2} \d+, \d{4}(?:: (\d+) of \S+’s own and (\d+) of (?:other stocks|another stock|its large holdings?))?\. (?:Each|It) is/.exec(open)!;
        expect(said, `${c.id}: ${open.slice(0, 300)}`).not.toBeNull();
        expect(Number(said[1]), c.id).toBe(items);
        if (own === items) { seen.own++; expect(said[2], c.id).toBe(` of ${c.ticker}’s own`); expect(said[3], c.id).toBeUndefined(); }
        else { seen.mixed++; expect([Number(said[3]), Number(said[4])], c.id).toEqual([own, items - own]); }
        expect(open, c.id).toMatch(/(Each|It) is one case: not a rate and not a forecast\./);
        expect(open, c.id).toMatch(/(They are|It is) not picked for being closest in size/);
        expect(open, c.id).toMatch(items === 1
          ? /See the case: any event that day, its path, and what came next/
          : new RegExp(`See the ${items} cases: any event on those days, their paths, and what came next`));
      }
      const t = c.similar_trigger;
      if (!t) continue;
      if (t.relation === "context") { seen.context++; expect(open, c.id).toContain("which is not what was flagged."); }
      if (t.n_matches! < 10) {
        seen.few++;
        expect(open, c.id).toMatch(new RegExp(`Only ${t.n_matches} past cases?\\. Too few to lean on`));
        expect(open, c.id).not.toMatch(/, higher in/);
      } else {
        seen.enough++;
        expect(open, c.id).toMatch(/After 1 trading day, higher in .* After 5 trading days, higher in .* After 20 trading days/);
        expect(open, c.id).toContain("A small gap from all days can be chance alone.");
        expect(open, c.id).not.toMatch(/After 60 trading days|Median/);
      }
    }
    expect(Object.values(seen).every((n) => n > 1), JSON.stringify(seen)).toBe(true);
  });

  it("the content is in the page from the server, folded and closed", () => {
    for (const { date, c } of all) {
      const h = html(date, c);
      expect(h.includes('class="fold"'), c.id).toBe(Boolean(c.past_cases?.items.length || c.similar_trigger));
      expect(h, c.id).not.toMatch(/<details class="fold"[^>]* open=/);
      if (c.past_cases?.items.length) expect(h.match(/data-testid="case-detail"/g), c.id).toHaveLength(c.past_cases.items.length);
    }
  });

  it("an address naming one of the cases opens their fold; one naming no case of this card does not", () => {
    const c = cardOn("2024-05-07", "size-cper");
    expect(html("2024-05-07", c, "CPER-2024-02-23")).toMatch(/<details class="fold" data-testid="past-cases-fold" open="">/);
    expect(html("2024-05-07", c, "CPER-1999-01-01")).toMatch(/<details class="fold" data-testid="past-cases-fold">/);
  });
});
