import { readFileSync } from "node:fs";
import { join } from "node:path";
import { withoutPopovers } from "./text";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import fixtures from "@/fixtures/briefs.json";
import real from "@/fixtures/pack-2026-11-24.real.json";
import vixSpans from "@/fixtures/briefs-vix-spans-synthetic.json";
import type { BenchmarkComparison, Card, DataPack } from "@/lib/types";
import { beside, lately, otherMarkets, todayOf, whatItIs, type FactsPack } from "@/lib/card-facts";
import { DRIVER_FIT_DAYS } from "@/lib/describe";
import { mediumDate } from "@/lib/format";
import { CardDetail, CardTile } from "@/components/CardView";
import { DayView } from "@/components/DayView";
import { getBrief } from "@/lib/briefs";

// The whole day is drawn below, outside a request: its parts that read the address find an empty one.
vi.mock("next/navigation", async (orig) => ({
  ...(await orig<typeof import("next/navigation")>()),
  useSearchParams: () => new URLSearchParams(), usePathname: () => "/", useRouter: () => ({ refresh() {}, push() {}, replace() {} }),
}));

const REAL = "2026-11-24";
const packOf = (date: string) =>
  ({ ...((date === REAL ? real : fixtures.briefs.find((b) => b.date === date)!.data_pack) as unknown as DataPack), date });
const cardOf = (date: string, id: string) => packOf(date).cards.find((c) => c.id === id)! as Card;
/** What stands on the page: a closed glossary pop-up inside a sentence is not part of it. */
const text = (html: string) => withoutPopovers(html).replace(/<[^>]*>/g, " ").replace(/&amp;/g, "&").replace(/\s+/g, " ").trim();
const detail = (date: string, id: string, card = cardOf(date, id), pack: FactsPack = packOf(date)) =>
  renderToStaticMarkup(<CardDetail card={card} rank={1} status="stats_only" date={date} pack={pack} />);
const chart = (dates: string[], closes: number[]) =>
  ({ ...cardOf(REAL, "size-txn"), chart: { ...cardOf(REAL, "size-txn").chart, dates, closes } }) as unknown as Card;
const days = (n: number, end: string) =>
  Array.from({ length: n }, (_, i) => new Date(Date.parse(end) - (n - 1 - i) * 86_400_000).toISOString().slice(0, 10));
const part = (html: string, id: string) => {
  const at = html.indexOf(`data-testid="${id}"`);
  return at < 0 ? null : text(html.slice(html.lastIndexOf("<", at), html.indexOf(id === "facts-beside" ? "</dl>" : "</section>", at)));
};
const windows = (date: string, id: string) =>
  Object.fromEntries(lately(cardOf(date, id), date)!.windows.map((w) => [w.key, (w.value * 100).toFixed(1)]));

// Expected figures were worked out from the fixtures on their own, not read off the page.
describe("a card's facts, one kind of card at a time", () => {
  it("a stock's size card: its stored move, the S&P 500's and its sector fund's, none of them a share from the split", () => {
    const html = detail(REAL, "size-txn");
    expect(part(html, "facts-beside")).toBe("TXN −11.25% 5.6 times its usual daily swing S&P 500 SPY −0.49% 0.7 times its usual daily swing Chip stocks SOXX −8.27% 3.5 times its usual daily swing");
    // The split's market and sector figures are shares of TXN's own move, and the closes give −11.26%.
    for (const never of ["−0.96%", "−3.30%", "−11.26%"]) expect(part(html, "facts-beside")).not.toContain(never);
    expect(windows(REAL, "size-txn")).toEqual({ "5": "-12.7", "21": "-12.9", "63": "-0.8", "252": "65.6", ytd: "52.2" });
    expect(part(html, "facts-lately")).toMatch(/^Up to this day These are approximate, with dividends counted: each payment lowers the closes before it, so figures elsewhere can differ\. 5 days /);
    expect(part(html, "facts-lately")).toContain("5 days −12.7% 1 month −12.9% 3 months −0.8% 1 year +65.6% Since January 1 +52.2%");
    expect(part(html, "facts-lately")).toContain("With dividends counted, about 21.5% below its highest close of the past year (Jun 22, 2026) and 65.6% above its lowest (Nov 21, 2025).");
    expect(html).toContain('data-testid="card-is">Company in Semiconductors, Information Technology<');
  });

  it("a fund that went its own way: its move and the S&P 500's, and the sentence stays, since it says more than the figure", () => {
    const html = detail(REAL, "own-way-xlv");
    expect(part(html, "facts-beside")).toBe("XLV +2.95% 3.1 times its usual daily swing S&P 500 SPY −0.49% 0.7 times its usual daily swing");
    expect(html).toContain('data-testid="card-is">Health Care sector fund<');
    expect(html).toContain('data-testid="what-happened"');
    expect(html).not.toContain('data-testid="card-move"');
    expect(windows(REAL, "own-way-xlv")).toEqual({ "5": "-0.3", "21": "3.0", "63": "6.8", "252": "21.4", ytd: "20.8" });
  });

  it("a volume card and a streak card keep their own figure beside the day's move", () => {
    const ktos = detail("2024-12-03", "volume-ktos");
    expect(part(ktos, "facts-beside")).toBe("KTOS +0.01% under 0.1 times its usual daily swing S&P 500 SPY −0.58% 0.6 times its usual daily swing Industrials XLI −0.12% 0.2 times its usual daily swing");
    expect(ktos).toMatch(/data-testid="card-move">[\d.]+× usual volume</);
    const jnj = detail("2024-12-03", "streak-jnj-200d");
    expect(part(jnj, "facts-beside")).toBe("JNJ +0.17% 0.1 times its usual daily swing S&P 500 SPY −0.58% 0.6 times its usual daily swing Health Care XLV −2.14% 3.1 times its usual daily swing");
    expect(jnj).toMatch(/data-testid="card-move">[+−][\d.]+% vs 200-day</);
    // A fund without a split takes the day's move stored with its past cases.
    expect(part(detail("2024-12-03", "volume-xlre"), "facts-beside")).toBe("XLRE −0.28% 0.4 times its usual daily swing S&P 500 SPY −0.58% 0.6 times its usual daily swing");
  });

  it("a pair card: both legs, the S&P 500 not said twice, and no longer windows", () => {
    const html = detail("2024-07-16", "broken-pair-spy-tlt");
    expect(part(html, "facts-beside")).toBe("S&P 500 SPY −4.42% Long Treasuries TLT −4.25%");
    expect(part(html, "facts-lately")).toBeNull();
    expect(html).not.toContain('data-testid="card-is"');
    expect(html).toContain('data-testid="what-happened"');
  });

  it("the VIX: its stored move, and no windows, since it is an index in points and no one's return", () => {
    const html = detail("2024-07-16", "size-vix");
    expect(part(html, "facts-beside")).toBe("VIX +18.60% S&P 500 SPY −4.42%");
    expect(part(html, "facts-lately")).toBeNull();
  });

  it("a card about the whole market: the S&P 500 alone", () => {
    const base = cardOf(REAL, "own-way-xlv");
    const card = {
      ...base, id: "under-surface-breadth", check: "under_surface", ticker: undefined, chart: undefined, past_cases: undefined,
      cause_candidates: undefined, split: undefined, subject: "market:breadth",
      lead: { ...base.lead, check: "under_surface", subject: "market:breadth", detail: { share_up: 0.7, expected_share_up: 0.4, spy_return: -0.0049 } },
    } as unknown as Card;
    const html = detail(REAL, "", card);
    expect(part(html, "facts-beside")).toBe("S&P 500 SPY −0.49% 0.7 times its usual daily swing");
    // Its own figure is the share of stocks that rose: not said a second time.
    expect(html).not.toContain("facts-breadth");
    expect(html).toContain("70% of stocks up");
    expect(part(html, "facts-lately")).toBeNull();
  });

  it("names a company's class only from the pack, and never a name it does not hold", () => {
    expect(whatItIs(cardOf("2024-12-03", "volume-ktos"), packOf("2024-12-03"))).toBe("Company in Industrials");
    expect(whatItIs({ ...cardOf(REAL, "size-txn"), cause_candidates: undefined, split: undefined } as unknown as Card, { date: REAL })).toBeNull();
  });
});

describe("each move in its own usual daily swings", () => {
  const LQD = "2024-07-16", SMH = "2023-12-19";
  const rare = (html: string) => text(/<p class="card__rarity">(.*?)<\/p>/s.exec(html)![1]!);

  it("a move that looks small and was not: LQD's 2.16% was 7.2 of its usual swings, its volume another figure under its own name", () => {
    const html = detail(LQD, "volume-lqd");
    expect(part(html, "facts-beside")).toBe("LQD −2.16% 7.2 times its usual daily swing S&P 500 SPY −4.42% 5.1 times its usual daily swing");
    expect(rare(html)).toMatch(/^Its trading volume: the most extreme of the 2,520 days on record \(since 2014\)\. Robust z \+4\.3\./);
  });

  it("a fund that went its own way: its move in its swings, and the part its link leaves over under its own name, never one for the other", () => {
    const html = detail(SMH, "own-way-smh");
    expect(part(html, "facts-beside")).toBe("SMH −7.76% 7.1 times its usual daily swing S&P 500 SPY −2.15% 2.4 times its usual daily swing");
    expect(part(html, "facts-beside")).not.toContain("11.1");
    // The badge is that part's, so it stands after the sentence that names it, not under the move.
    const order = ["facts-beside", "what-happened", "rarity-badge", "card__rarity"].map((id) => html.indexOf(id));
    expect(order).toEqual([...order].sort((a, b) => a - b));
    const lqd = detail(LQD, "volume-lqd");
    expect(lqd.indexOf("rarity-badge")).toBeLessThan(lqd.indexOf("what-happened"));
    expect(rare(html)).toMatch(/^The part beyond its usual link to QQQ: as extreme on 1 of the past 2,520 days \(since 2014\)\. Robust z −11\.1\./);
  });

  it("a streak's rarity is the run's, or the distance's, and a size card's is the move's own, with no name before it", () => {
    expect(rare(detail("2024-10-11", "streak-tmo"))).toMatch(/^Its run of days: as extreme on 16 of the past 2,520 days/);
    expect(rare(detail("2024-12-03", "streak-jnj-200d"))).toMatch(/^Its distance from its 200-day average: as extreme on 11 of the past 2,520 days/);
    expect(rare(detail(REAL, "size-txn"))).toMatch(/^As extreme on 5 of the past 2,520 days/);
  });

  it("a size card gives its figure once, as usual daily swings: its own z goes only where the row prints it", () => {
    const html = detail(REAL, "size-txn"), card = cardOf(REAL, "size-txn");
    expect(rare(html)).toBe("As extreme on 5 of the past 2,520 days (since 2016). One flag on a day can be chance alone.");
    // The way to the glossary is the footnote under the swings.
    expect(html).toMatch(/<p class="footnote">Each one’s <button [^>]*data-term-id="usual-daily-swing">usual daily swing<\/button>/);
    // The VIX has no swings in its row, a change over two sessions none either, and without a z the line stays as it was.
    expect(rare(detail(LQD, "size-vix"))).toMatch(/Robust z \+4\.4\./);
    expect(rare(detail(REAL, "", { ...card, spans: 2, spans_reason: "covers 2 sessions" } as unknown as Card))).toMatch(/Robust z −5\.6\./);
    expect(rare(detail(REAL, "", { ...card, lead: { ...card.lead, z: null } } as unknown as Card))).toMatch(/Robust z /);
    // On every other kind it measures something else and stays, even where the two print alike (XLV: 3.1 and 3.1).
    for (const pack of [...fixtures.briefs.map((b) => b.date), REAL].map(packOf)) for (const c of pack.cards as unknown as (Card & { id: string })[]) {
      const own = beside(c, pack).find((r) => r.key === "own");
      expect(/Robust z/.test(rare(detail(pack.date, c.id))), `${pack.date} ${c.id}`).toBe(!(c.check === "size" && own?.z != null));
    }
  });

  it("an own-way card says once what its usual link is, after the cause and right above the time that uses the words", () => {
    const html = detail(SMH, "own-way-smh"), said = text(html);
    const line = "Its usual link to QQQ is worked out from how the two moved together over the 60 trading days before.";
    expect(said.split(line)).toHaveLength(2);
    expect(said).toContain("leaving −7.12% beyond it.");
    expect(said).toContain(`${line} The part of SMH’s move beyond its usual link to QQQ: half of it was`);
    // The cause keeps its place on a small phone's first screen (day-layout.spec.ts), so the line does not stand above it.
    const order = ["what-happened", "card__rarity", "card-answer", "card-link", "card-timing"].map((id) => html.indexOf(id));
    expect(order[0]).toBeGreaterThan(0);
    expect(order).toEqual([...order].sort((a, b) => a - b));
    expect(html).toContain('data-term-id="usual-link"');
    for (const [d, id] of [[REAL, "size-txn"], [LQD, "volume-lqd"], [LQD, "broken-pair-spy-tlt"]] as const) expect(detail(d, id)).not.toContain("card-link");
    // No fund stored, no line.
    const c = cardOf(SMH, "own-way-smh");
    expect(detail(SMH, "", { ...c, lead: { ...c.lead, detail: { ...c.lead.detail, driver: null } } } as unknown as Card)).not.toContain("card-link");
  });

  it("no own-way card or tile says unexplained: on this site the word is for a move with no cause found", () => {
    let seen = 0;
    for (const pack of [...fixtures.briefs.map((b) => b.date), REAL].map(packOf)) for (const c of (pack.cards as unknown as (Card & { id: string })[]).filter((x) => x.check === "own_way")) {
      const tile = renderToStaticMarkup(<CardTile card={c} rank={1} status="stats_only" date={pack.date} />);
      expect(text(tile)).toMatch(/, leaving [+−][\d.]+% beyond it\./);
      for (const html of [tile, detail(pack.date, c.id)]) expect(html).not.toMatch(/unexplained/i);
      seen++;
    }
    expect(seen).toBe(6);
  });

  it("the days of that link are the analyst's own setting, read from its file", () => {
    const config = readFileSync(join(__dirname, "../../../analyst/src/mca/config.py"), "utf8");
    expect([...config.matchAll(/^ +driver_fit: int = (\d+)$/gm)].map((m) => Number(m[1]))).toEqual([DRIVER_FIT_DAYS]);
  });

  it("a pair card's correlation opens its entry, and the sentence reads as before", () => {
    const html = detail(LQD, "broken-pair-spy-tlt");
    expect(html).toMatch(/\(60-day <button [^>]*data-term-id="correlation">correlation<\/button>/);
    expect(text(html)).toContain("(60-day correlation −0.47)");
  });

  it("a size card's is the flag's own z, never the past cases' figure, which leaves the median in: 4.6 and not 4.7", () => {
    const c = cardOf("2024-10-11", "size-acn"), pack = packOf("2024-10-11");
    expect(c.past_cases!.today.swings.at(-1)).toBe(4.66);
    expect(beside(c, pack)[0]!.z!.toFixed(2)).toBe("4.61");
    // Without it nothing is printed: the other figure does not stand in.
    expect(beside({ ...c, lead: { ...c.lead, z: null } } as unknown as Card, pack)[0]!.z).toBeNull();
  });

  it("another card's is the one the day's own tables print for that fund, before the past cases' figure", () => {
    const xlv = cardOf(REAL, "own-way-xlv");
    expect(xlv.past_cases!.today.swings.at(-1)).toBe(2.99);
    expect(beside(xlv, packOf(REAL))[0]!.z!.toFixed(2)).toBe("3.06");
    expect(beside(xlv, { ...packOf(REAL), sector_table: [] })[0]!.z).toBe(2.99);
  });

  it("a figure the day does not hold prints nothing: no slot, no zero, and the percent stays", () => {
    const c = cardOf(LQD, "volume-lqd"), t = c.past_cases!.today;
    const card = { ...c, past_cases: { ...c.past_cases!, today: { ...t, swings: t.swings.map(() => null) } } } as unknown as Card;
    const pack = packOf(LQD);
    const bare = { ...pack, glance: (pack.glance as { ticker: string }[]).map((r) => (r.ticker === "SPY" ? { ...r, z: null } : r)) } as unknown as FactsPack;
    const html = detail(LQD, "", card, bare);
    expect(part(html, "facts-beside")).toBe("LQD −2.16% S&P 500 SPY −4.42%");
    expect(html.slice(html.indexOf("facts-beside"), html.indexOf("</dl>"))).not.toContain("facts__usual");
    // A change over more than one session is not set against one day's swing.
    expect(beside({ ...c, spans: 2, spans_reason: "covers 2 sessions" } as unknown as Card, pack)[0]!.z).toBeNull();
  });

  it("on a day the S&P 500 fund parted from its index the row has no size: that would be the fund's own price's, and the line says what the index did", () => {
    const day = "2024-10-11", c = cardOf(day, "size-acn"), pack = packOf(day);
    const html = detail(day, "size-acn");
    expect(part(html, "facts-beside")).toBe("ACN +7.73% 4.6 times its usual daily swing S&P 500 SPY +2.58% Information Technology XLK +4.74% 5.1 times its usual daily swing");
    expect(html).toContain("SPY parted from its index this day: the S&amp;P 500 itself rose 3.19%.");
    // On a day it did not part, the size is there.
    expect(beside(c, { ...pack, benchmark: null }).map((r) => r.z?.toFixed(1))).toEqual(["4.6", "2.9", "5.1"]);
  });

  it("what a usual daily swing is, once on a card, under the first figures that use it", () => {
    const said = "about half of its days are under 0.7";
    for (const [date, id, where] of [[LQD, "volume-lqd", "card-numbers"], [REAL, "size-txn", "card-numbers"], [LQD, "size-vix", "facts-others"], [LQD, "broken-pair-spy-tlt", "facts-others"]] as const) {
      const html = detail(date, id);
      expect(html.split(said).length - 1, id).toBe(1);
      expect(part(html, where), id).toContain(said);
    }
    expect(text(detail(LQD, "volume-lqd"))).toContain("Each one’s usual daily swing is worked out from its own past year; about half of its days are under 0.7.");
  });

  it("the pair card and the VIX's stand as they were", () => {
    for (const id of ["broken-pair-spy-tlt", "size-vix"]) {
      const html = detail(LQD, id);
      expect(part(html, "facts-beside")).not.toContain("times");
      expect(rare(html)).toMatch(/^(The most extreme|As extreme)/);
    }
  });

  it("what is of this one day stands together: the other markets come before the months up to it, on every card", () => {
    let both = 0;
    for (const date of [REAL, ...fixtures.briefs.map((b) => b.date)]) for (const c of packOf(date).cards) {
      const [others, lately] = ["facts-others", "facts-lately"].map((id) => detail(date, c.id!).indexOf(`data-testid="${id}"`)) as [number, number];
      if (others < 0 || lately < 0) continue;
      expect(others, `${date} ${c.id}`).toBeLessThan(lately);
      both++;
    }
    expect(both).toBeGreaterThan(15);
  });

  it("how broad the day was, with the other markets below the cause, in the day page's own words, and of how many stocks where the day says so", () => {
    const at = (html: string) => ["card-answer", "facts-others", "facts-breadth", "facts-lately"].map((id) => html.indexOf(`data-testid="${id}"`));
    for (const id of ["size-txn", "own-way-xlv"]) expect(at(detail(REAL, id)), id).toEqual(at(detail(REAL, id)).toSorted((a, b) => a - b));
    const line = (pack: FactsPack, date = REAL, id = "size-txn") => part(detail(date, id, undefined, pack).replace(/(data-testid="facts-breadth".*?<\/p>)/, "$1</section>"), "facts-breadth");
    const pack = packOf(REAL);
    expect(line(pack)).toBe("Share of S&P 500 stocks rising on this day: 69%.");
    expect(line(packOf(LQD), LQD, "volume-lqd")).toBe("Share of S&P 500 stocks rising on this day: 0%.");
    const counted = (breadth: unknown) => ({ ...pack, completeness: { complete: true, held_back: { names: ["HLT"], breadth } } }) as unknown as FactsPack;
    expect(line(counted({ stocks: 499, members: 500 }))).toBe("Share of S&P 500 stocks rising on this day: 69%, counted on 499 of 500 stocks.");
    for (const odd of [null, { stocks: 501, members: 500 }, { stocks: 1.5, members: 500 }]) expect(line(counted(odd))).toBe("Share of S&P 500 stocks rising on this day: 69%.");
    for (const none of [undefined, {}, { breadth_1d: null }]) expect(line({ ...pack, features: none } as unknown as FactsPack)).toBeNull();
  });

  it("they are facts: they stand before the call and wait behind no gate", () => {
    const html = detail(SMH, "own-way-smh");
    for (const id of ["facts-beside", "card__rarity", "facts-breadth"]) {
      expect(html.indexOf(id), id).toBeGreaterThan(0);
      expect(html.indexOf(id), id).toBeLessThan(html.indexOf('data-testid="why-gate"'));
    }
  });
});

describe("what is missing is left out", () => {
  it("no stored move of its own: no row at all, and the card's figure stays", () => {
    const c = cardOf("2024-12-03", "volume-xlre");
    const card = { ...c, past_cases: undefined } as unknown as Card;
    expect(todayOf(card)).toBeNull();
    expect(beside(card, packOf("2024-12-03"))).toEqual([]);
    expect(detail("2024-12-03", "", card)).toContain('data-testid="card-move"');
  });

  it("a stock whose own fund the pack holds no return for is set beside its sector's fund, never a blank", () => {
    const c = cardOf(REAL, "size-txn");
    const card = { ...c, split: { ...c.split!, sector_fund: "IGV" } } as unknown as Card;
    expect(beside(card, packOf(REAL)).map((r) => [r.name, r.ticker])).toEqual([["This day", "TXN"], ["S&P 500", "SPY"], ["Information Technology", "XLK"]]);
    const unknown = { ...card, cause_candidates: undefined } as unknown as Card;
    expect(beside(unknown, { ...packOf(REAL), movers_by_rarity: [], index_drivers: [] }).map((r) => r.ticker)).toEqual(["TXN", "SPY"]);
  });

  it("the year's range is the one the day page's own list uses: today against the 252 closes before it", () => {
    for (const { date, data_pack } of fixtures.briefs) {
      const edges = (data_pack as unknown as DataPack).edges ?? [];
      for (const c of packOf(date).cards) {
        const l = c.ticker ? lately(c, date) : null;
        if (!l || l.fromHigh === null || l.fromLow === null) continue;
        const edge = edges.find((e) => e.ticker === c.ticker)?.edge;
        expect([l.fromHigh === 0, l.fromLow === 0], `${date} ${c.ticker}`).toEqual([edge === "52-week high", edge === "52-week low"]);
      }
    }
  });

  it("the year's highest and lowest close carry their dates: a tie takes the latest, and a day that is itself the highest or the lowest says so, with no distance to itself", () => {
    const at = (date: string, id: string) => { const l = lately(cardOf(date, id), date)!; return [l.highOn, l.lowOn]; };
    // Two closes of the year's highest, on June 26 and 27.
    expect(at("2023-12-19", "own-way-xlv")).toEqual(["2023-06-27", "2023-01-18"]);
    expect(at("2024-12-03", "volume-ktos")).toEqual(["2023-12-26", "2024-11-29"]);
    expect(part(detail("2024-10-11", "size-acn"), "facts-lately")).toMatch(/ With dividends counted, this day’s close is its highest of the past year, about 74\.3% above its lowest \(Dec 5, 2023\)\.$/);
    expect(part(detail("2024-07-16", "volume-jnj"), "facts-lately")).toMatch(/ With dividends counted, this day’s close is its lowest of the past year, about 29\.5% below its highest \(Sep 8, 2023\)\.$/);
    // A distance that rounds to nothing, to another day's close, is "level with" it and keeps that day's date.
    const near = (last: number) => part(detail(REAL, "size-txn", chart(days(253, REAL), days(253, REAL).map((_, i) => (i === 252 ? last : i === 200 ? 110 : 100 + i / 100)))), "facts-lately");
    expect(near(109.99)).toMatch(/ With dividends counted, about level with its highest close of the past year \(\w{3} \d+, 2026\) and 10\.0% above its lowest \(\w{3} \d+, 2026\)\.$/);
    // The closes are stored in four figures. Where another day holds the same one, the page can't tell which was the highest.
    const tied = part(detail(REAL, "size-txn", chart(days(253, REAL), days(253, REAL).map((_, i) => (i === 100 || i === 252 ? 120 : 100 + i / 100)))), "facts-lately");
    expect(tied).toContain(`With dividends counted, about level with its highest close of the past year (${mediumDate(days(253, REAL)[100]!)}) and 20.0% above its lowest (`);
  });

  it("a fund whose price is held back today is not shown, whatever figure an older day still carries for it", () => {
    const pack = { ...packOf(REAL), held: new Set(["SPY", "SOXX", "TLT", "VIX"]) };
    expect(beside(cardOf(REAL, "size-txn"), pack).map((r) => r.ticker)).toEqual(["TXN", "XLK"]);
    expect(beside(cardOf(REAL, "size-txn"), { ...pack, held: new Set([...pack.held, "XLK"]) }).map((r) => r.ticker)).toEqual(["TXN"]);
    expect(otherMarkets(pack).map((r) => r.id)).toEqual(["UUP", "USO"]);
  });

  it("a fund the tables lack is dropped, never printed as zero", () => {
    expect(beside(cardOf(REAL, "size-txn"), { date: REAL }).map((r) => r.key)).toEqual(["own"]);
    expect(otherMarkets({ date: REAL })).toEqual([]);
    expect(part(detail(REAL, "size-txn", undefined, { date: REAL }), "facts-others")).toBeNull();
  });

  it("a window longer than the closes held is not shown, nor the year's range without a year", () => {
    const l = lately(chart(days(30, REAL), days(30, REAL).map((_, i) => 100 + i)), REAL)!;
    expect(l.windows.map((w) => w.key)).toEqual(["5", "21"]);
    expect([l.fromHigh, l.fromLow, l.highOn, l.lowOn, l.line.length]).toEqual([null, null, null, null, 0]);
  });

  it("the year's row and its two dates need 252 sessions, so 253 closes, and never look further back", () => {
    const year = (n: number) => lately(chart(days(n, REAL), days(n, REAL).map((_, i) => 100 + i)), REAL)!;
    expect(year(252).windows.map((w) => w.key)).not.toContain("252");
    expect([year(252).highOn, year(252).lowOn]).toEqual([null, null]);
    expect(year(253).windows.find((w) => w.key === "252")).toEqual({ key: "252", name: "1 year", value: 352 / 100 - 1 });
    expect([year(253).highOn, year(253).lowOn]).toEqual([REAL, days(253, REAL)[0]]);
    // 300 closes: the lowest is the first of the last 253, not the first held.
    expect(year(300).lowOn).toBe(days(253, REAL)[0]);
  });

  it("closes that do not end on the pack's day, or hold a gap, give nothing", () => {
    expect(lately(chart(days(300, "2026-11-23"), days(300, REAL).map(() => 100)), REAL)).toBeNull();
    expect(lately(chart(days(300, REAL), days(300, REAL).map((_, i) => (i === 40 ? 0 : 100))), REAL)).toBeNull();
  });

  it("on the year's first session, 'since January 1' would be the day's move again, so it waits a day", () => {
    const first = (end: string) => lately(chart(days(100, end), days(100, end).map((_, i) => 100 + i)), end)!.windows.map((w) => w.key);
    expect(first("2026-01-01")).toEqual(["5", "21", "63"]);
    expect(first("2026-01-02")).toEqual(["5", "21", "63", "ytd"]);
  });
});

describe("other markets that day", () => {
  it("are the same rows in the same order on every card, with one sentence and no word of cause", () => {
    for (const date of [REAL, "2024-07-16", "2024-12-03"]) {
      const all = packOf(date).cards.map((c) => part(detail(date, c.id!), "facts-others")!.replace(/^.*?Other markets/, "Other markets")
        // What a usual swing is, said here only on a card that has not said it above.
        .replace(/ Each market’s usual daily swing is .*$/, ""));
      expect(new Set(all).size, date).toBe(1);
      expect(otherMarkets(packOf(date)).map((r) => r.id)).toEqual(["TLT", "UUP", "USO", "VIX"]);
      expect(all[0]).toContain("They moved on the same day. That alone doesn’t show that one moved the other.");
      expect(all[0]).not.toMatch(/\b(as|amid|with|after|because)\b|→/);
    }
  });

  it("give each its size against its own usual daily swing, and the VIX in points, bare when the pack holds no size for it", () => {
    expect(part(detail(REAL, "size-txn"), "facts-others")).toContain(
      "Long Treasuries TLT −0.24% 0.4 times its usual daily swing Dollar UUP −0.50% 1.7 times its usual daily swing Oil USO +1.55% 0.4 times its usual daily swing VIX −0.26 points They");
    expect(part(detail("2024-12-03", "volume-ktos"), "facts-others")).toContain("VIX +2.82 points 2.6 times its usual daily swing");
    // An ordinary day is under 1: half of a market's days are, since a usual daily swing is worked out from its middle day.
    expect(part(detail("2024-07-16", "size-vix"), "facts-others")).toMatch(/Each market’s usual daily swing is worked out from its own past year; about half of its days are under 0\.7\.$/);
  });

  // The build session's day with no VIX close for the session before it: spans 2, a change of 11.87 points.
  const twoDays = { ...(vixSpans.briefs[0]!.data_pack as unknown as DataPack), date: "2024-12-03" };
  const vixRowIs = (over: Record<string, unknown>): FactsPack => {
    const p = structuredClone(packOf("2024-12-03")) as unknown as FactsPack & { display: { glance: { rows: Record<string, unknown>[] } } };
    Object.assign(p.display.glance.rows.find((r) => r.id === "VIX")!, over);
    return p;
  };

  it("a VIX change over two sessions is not the day's: it is left out, and the older figure does not bring it back", () => {
    expect(twoDays.macro_glance?.vix_change).toBeCloseTo(11.87, 2);
    expect(otherMarkets(twoDays).map((r) => r.id)).toEqual(["TLT", "UUP", "USO"]);
    // The same on the VIX's own card: no row that would set two days beside the S&P 500's one.
    const card = cardOf("2024-07-16", "size-vix");
    expect(beside(card, vixRowIs({ spans: 1 })).map((r) => r.ticker)).toEqual(["VIX", "SPY"]);
    expect(beside(card, vixRowIs({ spans: 2 }))).toEqual([]);
  });

  it("nor does it bring back a VIX row the pack marks as an earlier day's or missing", () => {
    for (const over of [{ stale: true }, { missing: true, change: null }]) {
      const pack = vixRowIs(over);
      expect((pack.macro_glance as { vix_change?: number }).vix_change).toBeCloseTo(2.82, 2);
      expect(otherMarkets(pack).map((r) => r.id), JSON.stringify(over)).toEqual(["TLT", "UUP", "USO"]);
    }
  });
});

describe("the day page hands the card what it needs", () => {
  beforeEach(() => { vi.stubEnv("MCA_DATA_SOURCE", "fixtures"); });
  afterEach(() => vi.unstubAllEnvs());
  const day = async (card: string, change: (p: DataPack) => void = () => {}) => {
    const brief = structuredClone((await getBrief("2024-10-11"))!);
    change(brief.data_pack);
    return renderToStaticMarkup(await DayView({ brief, sp: { card }, at: `/days/${brief.date}` }));
  };

  it("a price held back that day is on no card of it, though the pack still carries its figure", async () => {
    const [before, after] = [await day("size-acn"), await day("size-acn", (p) => {
      p.data_quality = [...p.data_quality, ...["SPY", "TLT"].map((ticker) => ({ ticker, return: null, reason: "no close today" }) as unknown as DataPack["data_quality"][number])];
    })];
    expect(part(before, "facts-beside")).toContain("S&P 500 SPY");
    expect(part(before, "facts-others")).toContain("Long Treasuries TLT");
    expect(part(after, "facts-beside")).toMatch(/^ACN /);
    expect(part(after, "facts-beside")).not.toContain("SPY");
    expect(part(after, "facts-others")).toMatch(/^Other markets that day Share of S&P 500 stocks rising on this day: \d+%\. Dollar UUP/);
  });

  it("a size card with a written brief doesn't say its figure again in the pack's sentence", async () => {
    const html = await day("size-acn");
    expect(html).toContain("card__what--written");
    expect(html).not.toContain('data-testid="what-happened-pack"');
    // Another kind keeps it, for practice mode: it says more than the figure.
    expect(await day("own-way-avgo")).toContain('data-testid="what-happened-pack"');
  });
});

describe("a card that shows SPY on a day it parted from its index", () => {
  const DAY = "2024-10-11", pack = packOf(DAY), bm = pack.benchmark!;
  const spy = (against: string) => bm.comparisons!.find((c) => c.fund === "SPY" && c.against === against)!;
  const others = bm.comparisons!.filter((c) => c.fund !== "SPY");
  const lineOf = (html: string) => text(html.match(/data-testid="spy-gap"[^>]*>(.*?)<\/p>/)?.[1] ?? "") || null;
  const line = (p: FactsPack, id = "size-acn", date = DAY) => lineOf(detail(date, id, cardOf(date, id), p));
  const withSpy = (...cs: BenchmarkComparison[]) => ({ ...pack, benchmark: { ...bm, comparisons: [...cs, ...others] } });
  const none = (against: string, state: "ok" | "unchecked") => ({ ...spy(against), state, state_today: state, gaps: [] });
  const SAID = "SPY parted from its index this day: the S&P 500 itself rose 3.19%";

  it("every open card says what the index did, under its row, and the row stays SPY's own return", () => {
    for (const c of pack.cards as Card[]) {
      const html = detail(DAY, c.id!);
      expect(part(html, "facts-beside"), c.id).toContain("SPY +2.58%");
      expect(lineOf(html), c.id).toBe(`${SAID}.`);
      expect(html.indexOf('data-testid="spy-gap"')).toBeGreaterThan(html.indexOf('data-testid="facts-beside"'));
    }
  });

  it("gives no figure when the two checks print different ones", () => {
    const fred = spy("SP500");
    expect(line(withSpy(spy("members"), { ...fred, gaps: [{ ...fred.gaps[0]!, index_return: 0.0325, gap: 0.0258 - 0.0325 }] }))).toBe("SPY parted from its index this day.");
  });

  it("says nothing when the other check matched, and names its source when the other did not run", () => {
    expect(line(withSpy(spy("members"), none("SP500", "ok")))).toBeNull();
    expect(line(withSpy(none("members", "ok"), spy("SP500")))).toBeNull();
    // Its gap is on another day of the window, so on this one it matched.
    expect(line(withSpy(spy("members"), { ...spy("SP500"), state_today: undefined, gaps: [{ ...spy("SP500").gaps[0]!, date: "2024-10-09" }] }))).toBeNull();
    expect(line(withSpy(spy("members"), none("SP500", "unchecked")))).toBe(`${SAID} (rebuilt from its members).`);
    expect(line(withSpy(none("members", "unchecked"), spy("SP500")))).toBe(`${SAID} (as published by FRED).`);
    expect(line(withSpy({ ...spy("members"), weight_covered: { [DAY]: 0.93 } }, none("SP500", "unchecked")))).toBe(`${SAID} (rebuilt from its members, 93% of the index weight).`);
  });

  it("says nothing of an older gap, of another fund's, without the check, or where SPY has no row", () => {
    // 2024-12-03's window holds a gap on 11-29 alone.
    expect(packOf("2024-12-03").benchmark!.comparisons!.some((c) => c.gaps.length > 0)).toBe(true);
    expect(line(packOf("2024-12-03"), "volume-ktos", "2024-12-03")).toBeNull();
    expect(line({ ...pack, benchmark: { ...bm, comparisons: [{ ...spy("members"), fund: "QQQ", index: "Nasdaq-100" }] } })).toBeNull();
    expect(line({ ...pack, benchmark: undefined })).toBeNull();
    expect(line({ ...pack, benchmark: null })).toBeNull();
    expect(line({ ...pack, held: new Set(["SPY"]) })).toBeNull();
  });

  it("is on the open card alone, never on a tile", () => {
    const c = cardOf(DAY, "size-acn");
    expect(renderToStaticMarkup(<CardTile card={c} rank={1} status="stats_only" date={DAY} pack={pack} />)).not.toContain("parted");
  });
});

describe("no figure said twice, and no price nobody paid", () => {
  it("a size card's sentence only repeats its figure, so the tile and the panel leave it out; other kinds keep theirs", () => {
    const tile = (date: string, id: string) =>
      renderToStaticMarkup(<CardTile card={cardOf(date, id)} rank={1} status="stats_only" date={date} pack={packOf(date)} />);
    expect(tile(REAL, "size-txn")).toContain('data-testid="card-move">−11.25%<');
    expect(tile(REAL, "size-txn")).not.toContain("TXN fell");
    expect(tile(REAL, "size-txn")).toContain('data-testid="tile-is">Company in Semiconductors, Information Technology<');
    expect(detail(REAL, "size-txn")).not.toContain('data-testid="what-happened"');
    expect(tile(REAL, "own-way-xlv")).toContain('data-testid="card-takeaway"');
  });

  it("an open card says how rare the move was once: the badge gives the ratio, the sentence under it the count", () => {
    const rare = (html: string) => /class="card__rarity">(.*?)<span (?:class="card__z"|data-testid="flag-caveat")>/.exec(html)?.[1];
    const said: Record<string, string> = {};
    for (const date of [REAL, ...fixtures.briefs.map((b) => b.date)]) {
      for (const c of packOf(date).cards) {
        const html = detail(date, c.id!);
        const badge = /data-testid="rarity-badge">([^<]*)</.exec(html)![1]!;
        const line = text(rare(html)!);
        expect(line, `${date} ${c.id}`).not.toMatch(/about 1 in/);
        said[badge.replace(/[\d,.]+/g, "n")] = `${badge} | ${line}`;
      }
    }
    // Every kind of badge the fixtures hold, each with the last such card's sentence whole.
    expect(said).toEqual({
      "Rarest on record": "Rarest on record | Its trading volume: the most extreme of the 2,520 days on record (since 2014).",
      "About n in n days": "About 1 in 100 days | The part beyond its usual link to SPY: as extreme on 25 of the past 2,520 days (since 2014).",
      "n of n days": "1 of 2,520 days | Its trading volume: as extreme on 1 of the past 2,520 days (since 2014).",
    });
  });

  it("no dollar sign and no broken value in any card's facts", () => {
    for (const date of [REAL, ...fixtures.briefs.map((b) => b.date)]) {
      for (const c of packOf(date).cards) {
        const html = detail(date, c.id!);
        for (const id of ["facts-beside", "facts-lately", "facts-others"]) {
          expect(part(html, id) ?? "", `${date} ${c.id} ${id}`).not.toMatch(/\$|NaN|undefined|n\/a|Infinity/);
        }
      }
    }
  });
});
