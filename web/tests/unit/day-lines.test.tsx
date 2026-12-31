import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import fixtures from "@/fixtures/briefs.json";
import eventsDay from "@/fixtures/event-explainers.json";
import { BenchmarkNotice, benchmarkNoticeKind } from "@/components/BenchmarkNotice";
import { Completeness, completenessKind } from "@/components/Completeness";
import { DayNotices, NOTICE_WORDS, noticeKinds, noticeSummary } from "@/components/DayNotices";
import { EventsBand } from "@/components/EventsBand";
import { RELEASES_LEAD, ReleasesLine, releasesNames } from "@/components/ReleasesLine";
import type { Benchmark, Completeness as C, EventExplainers } from "@/lib/types";

const DATE = "2024-10-11";
const gap = (date: string) => ({ date, fund_return: -0.01, index_return: -0.012, gap: 0.002 });
const bm = (dates: string[], today: "ok" | "unchecked" = "ok"): Benchmark => ({
  state: "ok", state_today: today,
  comparisons: [{ fund: "SPY", against: "members", index: "S&P 500", state: "ok", state_today: today, days_compared: 5, last_compared: DATE, gaps: dates.map(gap) }],
} as unknown as Benchmark);

describe("what each notice shows, said once by its kind", () => {
  it("the benchmark: a gap today at the top, an earlier gap or an unchecked day in the notices", () => {
    expect(benchmarkNoticeKind(bm([DATE]), DATE, "top")).toBe("gap");
    expect(benchmarkNoticeKind(bm([DATE]), DATE, "notices")).toBeNull();
    expect(benchmarkNoticeKind(bm(["2024-10-09"]), DATE, "notices")).toBe("earlier");
    expect(benchmarkNoticeKind(bm(["2024-10-09"]), DATE, "top")).toBeNull();
    expect(benchmarkNoticeKind(bm([], "unchecked"), DATE, "notices")).toBe("unchecked");
    expect(benchmarkNoticeKind(bm([]), DATE, "notices")).toBeNull();
    expect(benchmarkNoticeKind(null, DATE, "notices")).toBeNull();
  });

  it("the benchmark notice shows something exactly when its kind is named, on every case and every stored day", () => {
    const cases: [Benchmark | null | undefined, string][] = [
      [bm([DATE]), DATE], [bm(["2024-10-09"]), DATE], [bm([], "unchecked"), DATE], [bm([]), DATE], [null, DATE],
      [bm([DATE, "2024-10-09"]), DATE],
      ...fixtures.briefs.map((b) => [b.data_pack.benchmark as unknown as Benchmark, b.date] as [Benchmark, string]),
    ];
    for (const [b, date] of cases) {
      for (const place of ["top", "notices"] as const) {
        const html = renderToStaticMarkup(<BenchmarkNotice benchmark={b} date={date} place={place} />);
        expect(html !== "", `${date} ${place}`).toBe(benchmarkNoticeKind(b, date, place) !== null);
      }
    }
  });

  it("completeness: missing, not recorded, a few small stocks with no close, or nothing; the notice agrees", () => {
    const cases: [C | null, string | null][] = [
      [{ complete: false, reasons: ["prices did not arrive"] }, "missing"],
      [{ complete: null }, "unrecorded"],
      [{ complete: true, held_back: { names: ["ABC"] } }, "held_back"],
      [{ complete: true }, null],
      [null, null],
    ];
    for (const [c, kind] of cases) {
      expect(completenessKind(c)).toBe(kind);
      expect(renderToStaticMarkup(<Completeness value={c} />) !== "").toBe(kind !== null);
    }
  });
});

describe("the day's notices line, above the cards", () => {
  const all = {
    news: { check: "partial" }, dataQuality: [{ ticker: "ABC", return: 0.4, reason: "move beyond 40% for a stock" }],
    completeness: { complete: false, reasons: ["x"] }, benchmark: bm(["2024-10-09"]), date: DATE,
  } as unknown as Parameters<typeof noticeKinds>[0];

  it("names each kind present, in the order the notices sit, in fixed words with no counts", () => {
    const kinds = noticeKinds(all);
    expect(kinds).toEqual(["news_partial", "held_back", "missing", "benchmark_earlier"]);
    const summary = noticeSummary(kinds);
    expect(summary).toBe(
      "The news check ran only in part; some moves were held back from the checks; some of this day’s data did not arrive; " +
      "a benchmark fund parted from its index on an earlier day.",
    );
    for (const w of Object.values(NOTICE_WORDS)) expect(w).not.toMatch(/\d/);
  });

  it("a closed details element: the summary outside, every notice inside", () => {
    const html = renderToStaticMarkup(<DayNotices {...all} />);
    expect(html.startsWith('<details class="day-notices"')).toBe(true);
    expect(html).not.toMatch(/<details[^>]* open/);
    const body = html.slice(html.indexOf("</summary>"));
    for (const id of ["news-coverage", "data-quality", "completeness", "benchmark-earlier"]) expect(body).toContain(`data-testid="${id}"`);
  });

  it("nothing at all on a day with nothing to say, and never the gap that stays open above the cards", () => {
    expect(renderToStaticMarkup(<DayNotices date={DATE} news={{ check: "ran" } as never} benchmark={bm([DATE])} />)).toBe("");
    expect(noticeKinds({ date: DATE, news: { check: "did_not_run" } as never })).toEqual(["news_did_not_run"]);
  });

  it("every stored day: one summary word per notice the old box would have shown", () => {
    for (const b of fixtures.briefs) {
      const p = b.data_pack as unknown as { news: never; data_quality: never; completeness: never; benchmark: never };
      const kinds = noticeKinds({ news: p.news, dataQuality: p.data_quality, completeness: p.completeness, benchmark: p.benchmark, date: b.date });
      const html = renderToStaticMarkup(
        <DayNotices news={p.news} dataQuality={p.data_quality} completeness={p.completeness} benchmark={p.benchmark} date={b.date} />,
      );
      expect(html === "", b.date).toBe(kinds.length === 0);
    }
  });
});

describe("the releases line, above the cards", () => {
  const section = (eventsDay as unknown as { event_explainers: EventExplainers }).event_explainers;

  it("the pack's own names, each once, parted by semicolons since a name can hold a comma", () => {
    expect(releasesNames(["Consumer prices (CPI), January 2026", "Fed rate decision (FOMC)", "Fed rate decision (FOMC)"]))
      .toBe("Consumer prices (CPI), January 2026; Fed rate decision (FOMC)");
  });

  it("a closed details element: the names in the summary, the events band unchanged inside", () => {
    const html = renderToStaticMarkup(<ReleasesLine section={section} date={section.items[0]!.date ?? DATE} />);
    expect(html).toMatch(/^<details class="releases" id="events" data-testid="releases"><summary/);
    expect(html).not.toMatch(/<details[^>]* open/);
    const summary = html.slice(0, html.indexOf("</summary>"));
    expect(summary).toContain(`${RELEASES_LEAD}:`);
    for (const e of section.items) expect(summary).toContain(e.name.replace(/&/g, "&amp;"));
    expect(html.slice(html.indexOf("</summary>"))).toContain('data-testid="events-band"');
  });

  it("what goes while the line is open is the names alone: a warning is never in that part, and stands in the band", () => {
    // The fixture has an event withheld and one still pending; here a price is held back and the links failed too.
    const held = { ...section, day_moves: { ...section.day_moves!, held_back: [{ instrument: "TLT", instrument_name: "Treasury bonds" }] } };
    expect(section.items.some((e) => e.status !== "pass")).toBe(true);
    expect(section.items.some((e) => e.state === "pending")).toBe(true);
    const html = renderToStaticMarkup(<ReleasesLine section={held as unknown as EventExplainers} date={section.items[0]!.date ?? DATE} links={{ state: "error" }} />);
    const parts = [...html.matchAll(/<span class="releases__names">(.*?)<\/span>/g)].map((m) => m[1]);
    expect(parts).toEqual([releasesNames(section.items.map((e) => e.name)).replace(/&/g, "&amp;").replace(/'/g, "&#x27;")]);
    const summary = html.slice(0, html.indexOf("</summary>")), band = html.slice(summary.length);
    for (const warning of ["Not shown: ", "reacts next trading day", 'data-testid="day-moves-held"', 'data-testid="links-error"']) {
      expect(summary, warning).not.toContain(warning);
      expect(band, warning).toContain(warning);
    }
    // Every name that goes is still there to read, as a link of its own.
    for (const e of section.items) expect(band).toMatch(new RegExp(`id="event-${e.id}"`));
  });

  it("a day with none has no line, and still says it has none: the band's one quiet line, as it is", () => {
    const html = renderToStaticMarkup(<ReleasesLine section={{ ...section, items: [] }} date={DATE} />);
    expect(html).not.toContain('data-testid="releases"');
    // Bare, so it keeps the band's own spacing; no section nav link points at a day with no events.
    expect(html).toBe(renderToStaticMarkup(<EventsBand section={{ ...section, items: [] }} date={DATE} />));
    expect(html).toContain('data-testid="events-none"');
  });

  it("events with no name to list have no line either: the band shows as it is, at the same address", () => {
    const unnamed = { ...section, items: section.items.map((e) => ({ ...e, name: " " })) };
    const date = section.items[0]!.date ?? DATE;
    const html = renderToStaticMarkup(<ReleasesLine section={unnamed} date={date} />);
    expect(html).not.toContain('data-testid="releases"');
    expect(html).toBe(`<div id="events">${renderToStaticMarkup(<EventsBand section={unnamed} date={date} />)}</div>`);
    expect(html).toContain('data-testid="events-band"');
  });
});
