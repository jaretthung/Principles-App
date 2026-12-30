import { textOf } from "./text";
import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { BenchmarkNotice } from "@/components/BenchmarkNotice";
import {
  MINUS, movedBy, rarity, asExtremeCell, asExtremeNote, bpOfFraction, commonHistory, mediumDate, pctRange, roseOn,
} from "@/lib/format";
import { at, domainOf, span } from "@/lib/scale";
import { falseAlarmRate } from "@/lib/context";
import { RangeRows, ticks } from "@/components/RangeRows";
import { SplitBar } from "@/components/SplitBar";
import { SimilarTrigger } from "@/components/SimilarTrigger";
import { reactionCaptions, referenceSections } from "@/components/Context";

/** The reference sections as markup, each as its tile's title and hint followed by its panel body. */
function Context({ pack, date }: { pack: DataPack; date: string }) {
  return <>{referenceSections(pack, date).map((s) => <section key={s.id} className="ctx-test"><h2>{s.title}</h2><p>{s.hint}</p>{s.body}</section>)}</>;
}
import { CardDetail as CardView } from "@/components/CardView";
import { cardId, relationOf } from "@/lib/describe";
import type { Card, DataPack, Outcomes } from "@/lib/types";
import fixtures from "@/fixtures/briefs.json";
import real from "@/fixtures/pack-2026-11-24.real.json";

const packOf = (date: string) => fixtures.briefs.find((b) => b.date === date)!.data_pack as unknown as DataPack;

describe("direction verbs carry the sign", () => {
  it("prints the magnitude after rose or fell, never a double negative", () => {
    expect(movedBy(-0.0401)).toBe("fell 4.01%");
    expect(movedBy(0.169, { digits: 1 })).toBe("rose 16.9%");
    expect(movedBy(-0.00001)).toBe("was unchanged");
    expect(movedBy(null)).toBe("moved n/a");
    expect(movedBy(-0.0401)).not.toContain(MINUS);
  });
  it("names what a check's history counted when it is not every day", () => {
    expect(rarity({ percentile: 1, n_history: 2520, n_as_extreme: 0, history_since: "2012-01-04", daysNoun: "days on which the pair had a clear relationship" }).text)
      .toBe("The most extreme of the 2,520 days on which the pair had a clear relationship (since 2012)");
    expect(rarity({ percentile: 0.99, n_history: 2520, n_as_extreme: 3, history_since: "2012-01-04", daysNoun: "days on which the pair had a clear relationship" }).text)
      .toBe("As extreme on 3 of the past 2,520 days on which the pair had a clear relationship (about 1 in 840, since 2012)");
  });
});

describe("benchmark notice", () => {
  const cmp = (gaps: { date: string; fund_return: number; index_return: number; gap: number }[], state: "ok" | "gap" | "unchecked" = "gap") => ({
    fund: "SPY", against: "members", index: "S&P 500", state, days_compared: 5, last_compared: "2024-12-03", gaps,
  });
  const g = (date: string, gap: number) => ({ date, fund_return: -0.0031, index_return: -0.0031 - gap, gap });
  it("shows nothing when the funds tracked their indexes", () => {
    expect(renderToStaticMarkup(<BenchmarkNotice benchmark={{ state: "ok", state_today: "ok", comparisons: [cmp([], "ok")] }} place="notices" date="2024-12-03" />)).toBe("");
    expect(renderToStaticMarkup(<BenchmarkNotice benchmark={null} place="notices" date="2024-12-03" />)).toBe("");
  });
  it("says quietly when the check has not run", () => {
    const html = renderToStaticMarkup(<BenchmarkNotice benchmark={{ state: "unchecked", comparisons: [] }} place="notices" date="2024-12-03" />);
    expect(html).toContain("Benchmark not yet checked");
  });
  it("states today's gap in words, with true minus signs", () => {
    const html = renderToStaticMarkup(
      <BenchmarkNotice benchmark={{ state: "gap", state_today: "gap", from: "2024-11-27", to: "2024-12-03", comparisons: [cmp([g("2024-11-28", 0.0078), g("2024-12-03", 0.0063)])] }} place="top" date="2024-12-03" />,
    );
    expect(html).toContain("SPY parted from its index on Dec 3");
    expect(html).toContain(`SPY closed 0.63% above the S&amp;P 500 (SPY ${MINUS}0.31%, S&amp;P 500 ${MINUS}0.94%, rebuilt from its members).`);
    expect(html).toContain("The checks use SPY as a stand-in for the S&amp;P 500, so figures that lean on it carry this gap.");
    expect(html).toContain("Earlier gaps, between Wed, Nov 27 and Tue, Dec 3");
    expect(html).toContain("Nov 28, 2024</time>: SPY closed 0.78% above");
    expect(html).not.toMatch(/\s-\d/);
  });
  it("dates an earlier gap so it is not read as today's", () => {
    const html = renderToStaticMarkup(
      <BenchmarkNotice benchmark={{ state: "gap", state_today: "ok", from: "2024-11-27", to: "2024-12-03", comparisons: [cmp([g("2024-11-29", -0.0085)])] }} place="notices" date="2024-12-03" />,
    );
    expect(html).toContain('<p class="benchmark-earlier__title">SPY matched its index on Dec 3; it parted on Nov 29.</p>');
    expect(html).toMatch(/<details><summary>Show the earlier gap<\/summary><p>Earlier, between Wed, Nov 27 and Tue, Dec 3:<\/p>/);
    expect(html).toContain("Nov 29, 2024</time>: SPY closed 0.85% below the S&amp;P 500");
    expect(html).not.toContain("parted from its index on Dec 3");
    expect(html).not.toContain('class="notice"');
  });
  it("names each fund and each earlier day, and says when today was not checked", () => {
    const qqq = { ...cmp([g("2024-11-28", 0.004)]), fund: "QQQ", index: "Nasdaq-100" };
    const two = renderToStaticMarkup(
      <BenchmarkNotice benchmark={{ state: "gap", state_today: "ok", comparisons: [cmp([g("2024-11-27", 0.005), g("2024-11-29", -0.0085)]), qqq] }} place="notices" date="2024-12-03" />,
    );
    expect(two).toContain("The index funds matched their indexes on Dec 3; earlier, SPY parted on Nov 27 and Nov 29; QQQ parted on Nov 28.");
    expect(two).toContain("Show the 3 earlier gaps");
    const unchecked = renderToStaticMarkup(
      <BenchmarkNotice benchmark={{ state: "gap", state_today: "unchecked", comparisons: [cmp([g("2024-11-29", -0.0085)])] }} place="notices" date="2024-12-03" />,
    );
    expect(unchecked).toContain("SPY was not checked against its index on Dec 3; it parted on Nov 29.");
  });
  it("counts a gap measured two ways (members and FRED) as one fund's one gap, and lists both only where their figures differ", () => {
    const fred = (gaps: ReturnType<typeof g>[]) => ({ ...cmp(gaps), against: "SP500" });
    const today = renderToStaticMarkup(
      <BenchmarkNotice benchmark={{ state: "gap", state_today: "gap", comparisons: [cmp([g("2024-12-03", 0.0063)]), fred([g("2024-12-03", 0.0061)])] }} place="top" date="2024-12-03" />,
    );
    expect(today).toContain("SPY parted from its index on Dec 3");
    expect(today).toContain("The checks use SPY as a stand-in for the S&amp;P 500, so figures that lean on it carry this gap.");
    expect(today).toContain("rebuilt from its members).");
    expect(today).toContain("as published by FRED (SP500)).");
    expect(today.match(/<li>/g)).toHaveLength(2);
    const earlier = renderToStaticMarkup(
      <BenchmarkNotice benchmark={{ state: "gap", state_today: "ok", comparisons: [cmp([g("2024-11-29", -0.0057)]), fred([g("2024-11-29", -0.0057)])] }} place="notices" date="2024-12-03" />,
    );
    expect(earlier).toContain("SPY matched its index on Dec 3; it parted on Nov 29.");
    expect(earlier).toContain("<summary>Show the earlier gap</summary>");
    expect(earlier.match(/<li>/g)).toHaveLength(1);
    expect(earlier).toContain("rebuilt from its members and as published by FRED (SP500)).");
  });
  it("says once what both checks print alike, and how much of the index was rebuilt when it was not all of it", () => {
    const fred = (gap: number) => ({ ...cmp([g("2024-12-03", gap)]), against: "SP500" });
    const shown = (weight: number, other: number) => textOf(renderToStaticMarkup(
      <BenchmarkNotice benchmark={{ state: "gap", state_today: "gap", comparisons: [{ ...cmp([g("2024-12-03", 0.0063)]), weight_covered: { "2024-12-03": weight } }, fred(other)] }} place="top" date="2024-12-03" />,
    ));
    const figures = `SPY closed 0.63% above the S&P 500 (SPY ${MINUS}0.31%, S&P 500 ${MINUS}0.94%, `;
    expect(shown(1, 0.00630001)).toContain(`${figures}rebuilt from its members and as published by FRED (SP500)).`);
    expect(shown(1, 0.00630001).match(/SPY closed/g)).toHaveLength(1);
    expect(shown(0.934, 0.0063)).toContain(`${figures}rebuilt from its members, 93% of the index weight, and as published by FRED (SP500)).`);
    expect(shown(0.934, 0.0061)).toContain(`${figures}rebuilt from its members, 93% of the index weight).`);
    expect(shown(0.9996, 0.0063)).not.toContain("weight");
  });
  it("names the funds that could not be checked, and those that were", () => {
    const spy = (against: string) => ({ ...cmp([], "unchecked"), against, state_today: "unchecked" as const });
    const ok = (fund: string) => ({ ...cmp([], "ok"), fund, against: "FRED", state_today: "ok" as const });
    const html = renderToStaticMarkup(
      <BenchmarkNotice benchmark={{ state: "unchecked", state_today: "unchecked", comparisons: [spy("members"), spy("SP500"), ok("QQQ"), ok("DIA")] }} place="notices" date="2024-05-07" />,
    );
    expect(html).toContain("Benchmark not yet checked: when this day was saved, it was not known whether SPY tracked its index. QQQ and DIA matched theirs.");
    // SPY counts as checked when either of its comparisons ran.
    const half = renderToStaticMarkup(
      <BenchmarkNotice benchmark={{ state: "unchecked", state_today: "unchecked", comparisons: [spy("members"), { ...spy("SP500"), state: "ok", state_today: "ok" }, ok("QQQ")] }} place="notices" date="2024-05-07" />,
    );
    expect(half).toContain("whether SPY and the other index funds");
  });
});

describe("increment 2 formatters", () => {
  it("shows index contributions in basis points", () => {
    expect(bpOfFraction(-0.008014785919447731)).toBe(`${MINUS}80.1 bp`);
    expect(bpOfFraction(0.00004)).toBe("+0.4 bp");
    expect(bpOfFraction(null)).toBe("n/a");
  });
  it("prints ranges with signs on both ends", () => {
    expect(pctRange(-0.0375, 0.0641)).toBe(`${MINUS}3.75% and +6.41%`);
    expect(pctRange(-0.01, null)).toBe("n/a");
  });
  it("counts small groups and shares large ones", () => {
    expect(roseOn(0.47058823529411764, 17)).toBe("rose on 8 of 17");
    expect(roseOn(0.5230928905033732, 3854)).toBe("rose on 52% of days");
    expect(roseOn(null, 17)).toBe("n/a");
    expect(roseOn(0.5, 0)).toBe("n/a");
  });
  it("writes rarity cells as bare counts when the history matches the table", () => {
    expect(asExtremeCell({ percentile: 0.998, n_history: 2520, n_as_extreme: 3 }, 2520)).toBe("3");
    expect(asExtremeCell({ percentile: 0.998, n_history: 1800, n_as_extreme: 3 }, 2520)).toBe("3 of 1,800");
    expect(asExtremeCell({ percentile: 0.9996 })).toBe("bigger than 99.9%");
    expect(asExtremeCell({ percentile: null })).toBe("n/a");
  });
  it("finds the history most rows share", () => {
    const h = commonHistory([
      { n_history: 2520, history_since: "2014-11-18" },
      { n_history: 1800 },
      { n_history: 2520 },
    ]);
    expect(h).toEqual({ n: 2520, since: "2014-11-18" });
    expect(asExtremeNote(h.n, h.since)).toContain("of the past 2,520 trading days (since 2014)");
    expect(asExtremeNote()).toContain("Bigger than");
  });
  it("dates read as calendar days, without a time zone shift", () => {
    expect(mediumDate("2024-10-29")).toBe("Oct 29, 2024");
    expect(mediumDate("2024-03-13T00:00:00")).toBe("Mar 13, 2024");
  });
  it("states each check's ordinary-day rate as 1 in N", () => {
    expect(falseAlarmRate(1.06, 106)).toBe("1 in 100");
    expect(falseAlarmRate(0, 10)).toBeNull();
  });
});

describe("linear scales", () => {
  it("always include zero, padded by 5%", () => {
    const [a, b] = domainOf([0.02, 0.1]);
    expect(a).toBeCloseTo(-0.005, 12);
    expect(b).toBeCloseTo(0.105, 12);
    const [lo, hi] = domainOf([-0.04, 0.02], { symmetric: true });
    expect(lo).toBeCloseTo(-0.044);
    expect(hi).toBeCloseTo(0.044);
    expect(domainOf([null, undefined, NaN])).toEqual([-1, 1]);
  });
  it("place values linearly and clamp to the track", () => {
    expect(at(0, [-1, 1])).toBe(50);
    expect(at(5, [-1, 1])).toBe(100);
    expect(span(0.5, -0.5, [-1, 1])).toEqual({ left: 25, width: 50 });
  });
  it("tick at round steps and always at zero", () => {
    const t = ticks([-0.044, 0.044]);
    expect(t).toContain(0);
    expect(t).toEqual([-0.04, -0.02, 0, 0.02, 0.04]);
    expect(ticks([-0.0116, 0.0063])).toEqual([-0.01, -0.005, 0, 0.005]);
    expect(ticks([-0.18, 0.24])).toEqual([-0.1, 0, 0.1, 0.2]);
  });
});

describe("split bar", () => {
  const split = { ticker: "ACN", return: 0.0773, market: 0.0366, sector: 0.0162, leftover: 0.0245, beta_market: 1.3566, sector_fund: "XLK" };
  it("says the move in parts, in words and printed values, and that it is no cause", () => {
    const html = renderToStaticMarkup(<SplitBar split={split} headingId="s" />);
    expect(html).toContain("ACN’s +7.73% adds up from +3.66% that went with the market, +1.62% with its sector (XLK) and +2.45% left over.");
    expect(textOf(html)).toContain("This is arithmetic from how ACN moved with them over the past 60 days. It doesn’t say why it moved.");
    expect(textOf(html)).toContain("The parts add up to the total before rounding.");
    expect(textOf(html)).toContain("beta of 1.36");
    expect(html).toContain('aria-hidden="true"');
  });
  it("leaves the sector out when there is no sector fund", () => {
    const html = renderToStaticMarkup(<SplitBar split={{ ...split, sector: 0, sector_fund: null }} headingId="s" />);
    expect(html).not.toContain("Sector (");
    expect(html).toContain("adds up from +3.66% that went with the market and +2.45% left over.");
    expect(textOf(html)).toContain("This is arithmetic from how ACN moved with it over the past 60 days. It doesn’t say why it moved.");
  });
  it("holds for parts of any sign: against the move, exactly nothing, and cancelling each other", () => {
    const said = (s: Partial<typeof split>) => textOf(renderToStaticMarkup(<SplitBar split={{ ...split, ...s }} headingId="s" />));
    expect(said({ return: 0.0071, market: 0.03, sector: 0.0115, leftover: -0.0344 }))
      .toContain(`ACN’s +0.71% adds up from +3.00% that went with the market, +1.15% with its sector (XLK) and ${MINUS}3.44% left over.`);
    expect(said({ return: 0.0544, market: -0.006, sector: -0.002, leftover: 0.0624 }))
      .toContain(`ACN’s +5.44% adds up from ${MINUS}0.60% that went with the market, ${MINUS}0.20% with its sector (XLK) and +6.24% left over.`);
    expect(said({ return: 0.012, market: 0, sector: 0.003, leftover: 0.009 }))
      .toContain("ACN’s +1.20% adds up from 0.00% that went with the market, +0.30% with its sector (XLK) and +0.90% left over.");
    expect(said({ return: 0.01, market: 0.02, sector: -0.02, leftover: 0.01 }))
      .toContain(`ACN’s +1.00% adds up from +2.00% that went with the market, ${MINUS}2.00% with its sector (XLK) and +1.00% left over.`);
    expect(said({ return: 0, market: 0.005, sector: 0, leftover: -0.005 }))
      .toContain(`ACN’s 0.00% adds up from +0.50% that went with the market, 0.00% with its sector (XLK) and ${MINUS}0.50% left over.`);
  });
  it("points a falling part the other way", () => {
    const html = renderToStaticMarkup(<SplitBar split={{ ...split, market: -0.01 }} headingId="s" />);
    expect(html).toContain("split__bar--down");
  });
});

describe("similar trigger and range rows", () => {
  const o = (n: number) => ({ n, median: 0.001, p10: -0.02, p90: 0.02, share_up: 0.5 });
  const outcomes: Outcomes = { "5": { analogs: o(9), ordinary: o(3800) }, "1": { analogs: o(9), ordinary: o(3800) } };
  it("orders horizons and prints every row's numbers", () => {
    const html = renderToStaticMarkup(<RangeRows outcomes={outcomes} analogsLabel="Similar days" />);
    expect(html.indexOf("After 1 trading day")).toBeLessThan(html.indexOf("After 5 trading days"));
    expect(html).toContain(`Median +0.10%; 8 in 10 between ${MINUS}2.00% and +2.00%; rose on 5 of 9.`);
    expect(html).toContain("rose on 50% of days");
  });
  const nine = ["2011-04-20", "2014-07-21", "2014-09-01", "2014-10-14", "2014-12-05", "2020-06-26", "2020-11-23", "2023-04-14", "2023-11-14"];
  it("below ten cases draws no range: dates and plain counts instead, and labels a volume card's price trigger", () => {
    const trigger = { rule: "days when LQD fell at least 5.7 typical daily moves", dates: [...nine].reverse(), outcomes };
    const html = renderToStaticMarkup(<SimilarTrigger trigger={trigger} subject="LQD" check="volume" headingId="t" />);
    expect(html).toContain("What usually followed days the price also moved sharply");
    expect(html).toContain("Days when LQD fell at least 5.7 typical daily moves: 9 past days counted since 2011, the latest of them on Nov 14, 2023. A day less than 20 trading days after one already counted is left out, because days that close together are not separate cases.");
    expect(textOf(html)).toContain("Only 9 past cases. Too few to lean on, so no range is drawn.");
    expect(html).not.toContain("range-rows");
    expect(html).not.toContain("8 in 10");
    expect(html).toContain("The 9 past days:");
    expect(html).toContain("After 1 trading day: rose on 5 of 9. All days: rose on 50% of days.");
  });
  it("shows small sets case by case once the pack carries each case's returns", () => {
    const cases = nine.slice(0, 2).map((date, i) => ({ date, returns: { "1": i ? 0.012 : -0.0034, "5": null } }));
    const html = renderToStaticMarkup(
      <SimilarTrigger trigger={{ rule: "days when LQD fell", dates: nine.slice(0, 2), outcomes, cases }} subject="LQD" check="size" headingId="t" />,
    );
    expect(html).toContain("case by case");
    expect(html).toContain(`Apr 20, 2011</time>`);
    expect(html).toContain(`<span class="visually-hidden">after </span>1 day</span> <span class="num">${MINUS}0.34%</span>`);
    expect(html).toContain(`<span class="visually-hidden">after </span>5 days</span> <span class="num">n/a</span>`);
    expect(html).toContain("n/a: that many trading days had not yet passed.");
    expect(html).toContain("For comparison, all days rose");
    expect(html).not.toContain("range-rows");
  });
  it("uses the analyst's full count and first date when the list is cut", () => {
    const big: Outcomes = { "1": { analogs: o(95), ordinary: o(3800) } };
    const html = renderToStaticMarkup(
      <SimilarTrigger trigger={{ rule: "days when PM rose", dates: ["2019-01-15", "2024-06-03"], outcomes: big, n_matches: 95, first_date: "2010-06-04" }} subject="PM" check="streak" headingId="t" />,
    );
    expect(html).toContain("Days when PM rose: 95 past days counted since 2010, the latest of them on Jun 3, 2024. A day less than 20 trading days");
    expect(html).toContain("Show the latest 2 counted");
  });
  it("counts every match when the date list is cut to the most recent 40", () => {
    const big: Outcomes = { "1": { analogs: o(95), ordinary: o(3800) } };
    const dates = Array.from({ length: 40 }, (_, i) => `2020-01-${String((i % 28) + 1).padStart(2, "0")}`);
    const html = renderToStaticMarkup(
      <SimilarTrigger trigger={{ rule: "days when PM rose", dates: [...new Set(dates)], outcomes: big }} subject="PM" check="streak" headingId="t" />,
    );
    expect(html).toContain("Days when PM rose: 95 past days counted, the latest of them on");
    expect(html).not.toContain("since 2020");
    expect(html).toMatch(/Show the latest \d+ counted/);
  });
  it("has no warning with enough cases", () => {
    const many: Outcomes = { "1": { analogs: o(34), ordinary: o(3800) } };
    const html = renderToStaticMarkup(
      <SimilarTrigger trigger={{ rule: "days when HD rose", dates: ["2010-12-06"], outcomes: many }} subject="HD" check="own_way" headingId="t" />,
    );
    expect(html).toContain("What usually followed days like this");
    expect(html).not.toContain("Too few");
  });
});

describe("context sections", () => {
  it("render all ten, the day at a glance first, for every fixture day", () => {
    for (const b of fixtures.briefs) {
      const html = renderToStaticMarkup(<Context pack={b.data_pack as unknown as DataPack} date="2024-07-16" />);
      expect(html.match(/<section class="ctx-test"/g)).toHaveLength(10);
      expect(referenceSections(b.data_pack as unknown as DataPack, b.date)[0]!.id).toBe("glance");
      expect(html).not.toMatch(/undefined|NaN/);
    }
  });
  it("show plain empty states when a pack has no context at all", () => {
    const base = packOf("2024-05-07");
    const bare = { date: base.date, chance: base.chance, glance: [], macro_glance: {}, cards: [], data_quality: [] } as DataPack;
    const html = renderToStaticMarkup(<Context pack={bare} date="2024-07-16" />);
    expect(html.match(/<section class="ctx-test"/g)).toHaveLength(10);
    expect(html).toContain("No sector funds in the data for this day.");
    expect(html).toContain("Not enough history to find similar days.");
    expect(html).toContain("Nothing scheduled in the data for the next trading day.");
  });
  it("list events, reactions and next-session events, linking only https sources", () => {
    const pack = {
      ...packOf("2024-05-07"),
      events_today: [
        { event_key: "CPI", name: "Consumer prices", time_et: "08:30", actual: 3.4, expected: 3.3, source: "FRED", source_url: "https://fred.stlouisfed.org/x" },
        { event_key: "X", name: "Odd source", time_et: null, source_url: "javascript:alert(1)" },
      ],
      reactions: [{ event_key: "CPI", ticker: "SPY", r_30m: -0.004, r_close: 0.002, r_next_day: null }],
      events_next: [{ event_key: "FOMC", name: "FOMC statement", date: "2024-05-08", time_et: "14:00" }],
    } as DataPack;
    const html = renderToStaticMarkup(<Context pack={pack} date="2024-07-16" />);
    expect(html).toContain("Consumer prices");
    expect(html).toContain("actual 3.4, the estimate before the release was 3.3");
    expect(html).toContain('href="https://fred.stlouisfed.org/x"');
    expect(html).not.toContain("javascript:");
    expect(html).toContain("Time not given");
    // Prices after the release, by the pack's own name for it (the list above prints it); never "how prices reacted
    // to" it, nor its raw key.
    expect(html).toContain("<caption>Prices after the Consumer prices release</caption>");
    expect(html).not.toContain("reacted");
    expect(html).toContain(`${MINUS}0.40%`);
    expect(html).toContain("May 8, 2024, 14:00 ET");
    expect(html).toContain("FOMC statement");
  });
});

describe("reaction tables' captions", () => {
  it("say what kind of event it was: a data release, the Fed's decision, a company's results", () => {
    expect(reactionCaptions(["CPI", "FOMC", "EARNINGS:TXN"], [])).toEqual([
      "Prices after the Consumer prices (CPI) release",
      "Prices after the Fed rate decision (FOMC)",
      "Prices after TXN’s quarterly results",
    ]);
  });
  it("use the pack's own name for the event when it has one", () => {
    const today = [
      { event_key: "EARNINGS:TXN", name: "TXN earnings (Q4 2025)" },
      { event_key: "FOMC", name: "FOMC statement" },
      { event_key: "INDUSTRIAL_PRODUCTION", name: "Industrial Production and Capacity Utilization" },
      { event_key: "CPI", name: "  " },
    ];
    expect(reactionCaptions(["EARNINGS:TXN", "FOMC", "INDUSTRIAL_PRODUCTION", "CPI"], today)).toEqual([
      "Prices after TXN earnings (Q4 2025)",
      "Prices after the FOMC statement",
      "Prices after the Industrial Production and Capacity Utilization release",
      "Prices after the Consumer prices (CPI) release",
    ]);
  });
  it("never print a raw key, and never give two tables the same caption", () => {
    const caps = reactionCaptions(["ODD_ONE", "Event", "EARNINGS:A"], []);
    expect(caps).toEqual(["Prices after a release (1 of 2)", "Prices after a release (2 of 2)", "Prices after A’s quarterly results"]);
    expect(caps.join(" ")).not.toMatch(/ODD_ONE|EARNINGS/);
  });
  it("on the real pack: one table per window, each event by name with its day and time, and the server logs nothing", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const pack = ((real as { pack?: unknown }).pack ?? real) as unknown as DataPack;
    const html = renderToStaticMarkup(<Context pack={pack} date={pack.date} />);
    const caps = [...html.matchAll(/<caption[^>]*>(Prices[^<]*)<\/caption>/g)].map((m) => m[1]!.replace(/&#x27;/g, "'"));
    // Nine events, two windows: one table each, its events named beside it.
    expect(caps).toEqual(["Prices after what came out before the open on Nov 24", "Prices after what came out after the close on Nov 23"]);
    const said = html.split('data-testid="reaction-shared">').slice(1).map((m) => [m.slice(0, m.indexOf("<")), ...[...m.slice(0, m.indexOf("</ul>")).matchAll(/<li>([^<]*)</g)].map((x) => x[1])]);
    expect(said).toEqual([
      [
        "These came out before the same open, so these prices cannot tell them apart.",
        "Industrial Production and Capacity Utilization: Nov 24, 09:15 ET", "ADI earnings (Q4 2026): Nov 24, before the open",
        "BBY earnings (Q3 2027): Nov 24, before the open", "DLTR earnings (Q3 2027): Nov 24, before the open",
        "MDT earnings (Q2 2027): Nov 24, before the open", "SJM earnings (Q2 2027): Nov 24, before the open",
      ],
      [
        "These came out after the same close, so these prices cannot tell them apart.",
        "A earnings (Q4 2026): Nov 23, after the close", "HPE earnings (Q4 2026): Nov 23, after the close", "J earnings (Q4 2026): Nov 23, after the close",
      ],
    ]);
    expect(html).not.toMatch(/EARNINGS:|a release/);
    expect(warn).not.toHaveBeenCalled();
    warn.mockRestore();
  });
});

describe("evidence says whether it explains the flag", () => {
  const card = (id: string) => {
    for (const b of fixtures.briefs) {
      const c = b.data_pack.cards.find((x) => x.id === id);
      if (c) return c as unknown as Card;
    }
    throw new Error(id);
  };
  it("frames a 200-day card's split as context, naming what was flagged", () => {
    const html = renderToStaticMarkup(<CardView card={card("streak-jnj-200d")} rank={1} status="stats_only" date="2024-07-16" />);
    expect(html).toContain("This day’s move, for context");
    expect(html).toContain("What was flagged: distance from 200-day average. This splits this day’s one-day move, which is not what was flagged.");
    expect(html).not.toContain("The move in parts");
  });
  it("shows a size card's split and trigger as explaining the flag", () => {
    const html = renderToStaticMarkup(<CardView card={card("size-acn")} rank={1} status="stats_only" date="2024-07-16" />);
    expect(html).toContain("The move in parts");
    expect(html).toContain("What usually followed days like this");
    expect(html).not.toContain("for context");
  });
  it("labels a volume card's price trigger as context", () => {
    const html = renderToStaticMarkup(<CardView card={card("volume-lqd")} rank={1} status="stats_only" date="2024-07-16" />);
    expect(html).toContain("What usually followed days the price also moved sharply, for context");
    expect(html).toContain("What was flagged: today’s trading volume.");
  });
  it("names the split's different method once on a went-its-own-way card", () => {
    const html = renderToStaticMarkup(<CardView card={card("own-way-hd")} rank={1} status="stats_only" date="2024-07-16" />);
    expect(html).toContain("% beyond it.");
    expect(html).toContain("left over, by a slightly different method from the line above.");
    expect(html.match(/slightly different method/g)).toHaveLength(1);
  });
  it("stands once on every card: before the call where the flag is the day's move, behind the gate elsewhere", () => {
    const seen = { before: 0, behind: 0 };
    for (const b of fixtures.briefs) {
      for (const c of b.data_pack.cards as unknown as Card[]) {
        const html = renderToStaticMarkup(<CardView card={c} rank={1} status="stats_only" date={b.data_pack.date} />);
        const at = [...html.matchAll(/data-testid="split-(?:bar|missing)"/g)].map((m) => m.index);
        expect(at.length, cardId(c)).toBe(c.split ? 1 : 0);
        if (!c.split) continue;
        const first = relationOf(c, c.split) === "explains_flag" && c.check !== "own_way";
        expect(at[0]! < html.indexOf('data-testid="card-why"'), cardId(c)).toBe(first);
        // What the day's other moves were can name its story: behind the gate on every card.
        const members = html.indexOf('class="members"');
        if (members >= 0) expect(members, cardId(c)).toBeGreaterThan(html.indexOf('data-testid="card-why"'));
        seen[first ? "before" : "behind"]++;
      }
    }
    expect(seen.before).toBeGreaterThan(3);
    expect(seen.behind).toBeGreaterThan(3);
  });
  it("falls back to the check type for packs without a relation", () => {
    const old = { ...card("streak-tmo") };
    old.split = { ...old.split!, relation: undefined };
    expect(relationOf(old, old.split)).toBe("context");
    const size = { ...card("size-acn") };
    expect(relationOf(size, { ...size.split!, relation: undefined })).toBe("explains_flag");
  });
});
