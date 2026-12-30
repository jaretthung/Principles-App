import { fundRowId, hrefFor } from "@/lib/entities";
import { describe, expect, it } from "vitest";
import { mediumDate } from "@/lib/format";
import ind from "@/fixtures/industries.json";
import {
  basisText, fieldText, grouped, industryBoardProblem, missingText, unitWords, withUnit, ordinal, pctileText, queryHref, readQuery, returnKeys, retText, sensWords, shownAgainst, shownColumn, targetText,
  type IndustryBoard,
} from "@/lib/industries";

const board = (ind.industry_board[0] as unknown as { board: IndustryBoard }).board;

describe("industries: the page's toggles", () => {
  it("reads the URL, anything unknown is the default", () => {
    expect(readQuery({})).toEqual({ view: "abs", sort: null, window: "w250", driver: "y10", fund: null, from: null });
    expect(readQuery({ view: "rel", sort: "d20", window: "60", driver: "oil" })).toEqual({ view: "rel", sort: "d20", window: "w60", driver: "oil", fund: null, from: null });
    expect(readQuery({ view: "x", sort: "d7", window: "250", driver: "gold" })).toEqual({ view: "abs", sort: null, window: "w250", driver: "y10", fund: null, from: null });
  });

  it("changes one toggle and keeps the others, leaving defaults out", () => {
    const q = readQuery({ view: "rel", sort: "ytd" });
    expect(queryHref(q, { window: "w60" }, "#sens-title")).toBe("/industries?view=rel&sort=ytd&window=60#sens-title");
    expect(queryHref(q, { view: "abs", sort: null })).toBe("/industries");
    // The driver picker keeps the rest; the default driver is left out.
    expect(queryHref(q, { driver: "credit" }, "#driver-title")).toBe("/industries?view=rel&sort=ytd&driver=credit#driver-title");
    expect(queryHref({ ...q, driver: "oil" }, { driver: "y10" })).toBe("/industries?view=rel&sort=ytd");
  });
  it("a fund a link asked for: a ticker only, kept across every toggle", () => {
    expect(readQuery({ fund: "XLK" }).fund).toBe("XLK");
    for (const bad of ["xlk", "", "XLK<script>", "TOO-LONG-TICKER", " XLK"]) expect(readQuery({ fund: bad }).fund).toBeNull();
    const q = readQuery({ fund: "XLK" });
    expect(queryHref(q, { view: "rel" }, "#returns-title")).toBe("/industries?view=rel&fund=XLK#returns-title");
    expect(queryHref(q, { driver: "oil" }, "#driver-title")).toBe("/industries?driver=oil&fund=XLK#driver-title");
  });
  it("the day the link sat on: a date only, only beside a fund, kept across every toggle", () => {
    const q = readQuery({ fund: "XLK", from: "2024-12-02" });
    expect(q.from).toBe("2024-12-02");
    for (const bad of ["2024-12-2", "Dec 2", "2024-12-02T00:00", ""]) expect(readQuery({ fund: "XLK", from: bad }).from).toBeNull();
    expect(readQuery({ from: "2024-12-02" }).from).toBeNull();
    expect(queryHref(q, { view: "rel" }, "#returns-title")).toBe("/industries?view=rel&fund=XLK&from=2024-12-02#returns-title");
    expect(queryHref(q, { sort: "d5" }, "#returns-title")).toBe("/industries?sort=d5&fund=XLK&from=2024-12-02#returns-title");
    expect(queryHref(q, { window: "w60" }, "#sens-title")).toBe("/industries?window=60&fund=XLK&from=2024-12-02#sens-title");
  });
  it("the one column a small screen shows: the one asked for, else the sorted one, else the first; only one the view has", () => {
    const shown = (sp: Parameters<typeof readQuery>[0]) => shownColumn(readQuery(sp));
    expect(shown({})).toBe("d1");
    expect(shown({ sort: "d20" })).toBe("d20");
    expect(shown({ sort: "d20", column: "d5" })).toBe("d5");
    expect(shown({ column: "d7" })).toBe("d1");
    expect(shown({ column: "ytd" })).toBe("ytd");
    // "How unusual" has no year to date, asked for or sorted by.
    expect(returnKeys("unusual")).not.toContain("ytd");
    expect(shown({ view: "unusual", column: "ytd" })).toBe("d1");
    expect(shown({ view: "unusual", column: "ytd", sort: "d5" })).toBe("d5");
    expect(shown({ view: "unusual", sort: "ytd" })).toBe("d1");
    expect(shownAgainst(readQuery({}))).toBe("y10");
    expect(shownAgainst(readQuery({ against: "oil" }))).toBe("oil");
    expect(shownAgainst(readQuery({ against: "d5" }))).toBe("y10");
  });
  it("the two tables' columns in the address: each on its own, kept by every toggle, left out where it says nothing", () => {
    const q = readQuery({ column: "d5", against: "oil", fund: "XLK", from: "2024-12-02" });
    expect(queryHref(q, {})).toBe("/industries?fund=XLK&from=2024-12-02&column=d5&against=oil");
    expect(queryHref(q, { column: "d20" })).toContain("column=d20&against=oil");
    expect(queryHref(q, { against: "y10" })).toBe("/industries?fund=XLK&from=2024-12-02&column=d5");
    for (const change of [{ view: "rel" }, { window: "w60" }, { driver: "credit" }] as const) expect(queryHref(q, change)).toContain("column=d5&against=oil");
    // The first column and the sorted one are shown anyway.
    expect(queryHref(readQuery({}), { column: "d1" })).toBe("/industries");
    expect(queryHref(readQuery({ sort: "d5" }), { column: "d5" })).toBe("/industries?sort=d5");
    expect(queryHref(readQuery({ sort: "d5" }), { column: "d1" })).toBe("/industries?sort=d5&column=d1");
    // Sorting by a column shows it, and undoing the sort leaves it on screen.
    expect(queryHref(q, { sort: "d20", column: "d20" })).not.toContain("column=");
    expect(queryHref(readQuery({ sort: "d20" }), { sort: null, column: "d20" })).toBe("/industries?column=d20");
    // Dropped with the view that has it, and not brought back by the way back.
    expect(queryHref(readQuery({ column: "ytd" }), { view: "unusual" })).toBe("/industries?view=unusual");
  });
  it("the marked row's date line says when the board is not the day the reader came from, by equality alone", () => {
    expect(targetText("2024-12-03", null)).toBe(`After the close on ${mediumDate("2024-12-03")}`);
    expect(targetText("2024-12-03", "2024-12-03")).toBe(`After the close on ${mediumDate("2024-12-03")}`);
    expect(targetText("2024-12-03", "2024-11-29")).toBe(`After the close on ${mediumDate("2024-12-03")}: the latest board, not the day you came from`);
  });
});

describe("hrefFor: where each named thing is shown", () => {
  it("one URL per kind, from ids only", () => {
    expect(hrefFor({ kind: "day", date: "2024-12-03" })).toBe("/days/2024-12-03");
    expect(hrefFor({ kind: "fund", ticker: "XLK" })).toBe("/industries?fund=XLK#fund-XLK");
    expect(hrefFor({ kind: "fund", ticker: "XLK", from: "2024-12-02" })).toBe("/industries?fund=XLK&from=2024-12-02#fund-XLK");
    expect(hrefFor({ kind: "driver", id: "oil" })).toBe("/industries?driver=oil#driver-title");
    expect(hrefFor({ kind: "principle", id: "cpi_hot_2y_up" })).toBe("/principles?claim=cpi_hot_2y_up");
    // The fund's link lands on its row, and the page reads the same ticker back.
    const url = new URL(hrefFor({ kind: "fund", ticker: "BRK.B", from: "2024-12-02" }), "http://x");
    expect(readQuery(Object.fromEntries(url.searchParams)).fund).toBe("BRK.B");
    expect(readQuery(Object.fromEntries(url.searchParams)).from).toBe("2024-12-02");
    expect(url.hash).toBe(`#${fundRowId("BRK.B")}`);
  });
});

describe("industries: grouping and sorting", () => {
  it("keeps sectors, industries, commodities in that order, the board's order within", () => {
    const g = grouped(board.funds, readQuery({}));
    expect(g.map((x) => x.group)).toEqual(["sector", "industry", "commodity"]);
    expect(g.flatMap((x) => x.funds)).toHaveLength(34);
    expect(g[0]!.funds.map((f) => f.ticker)).toEqual(board.funds.filter((f) => f.group === "sector").map((f) => f.ticker));
  });

  it("sorts each group by one return, largest first, a missing value last", () => {
    const g = grouped(board.funds, readQuery({ sort: "ytd" }));
    const industries = g.find((x) => x.group === "industry")!.funds;
    expect(industries.at(-1)!.ticker).toBe("HACK");
    const vals = industries.slice(0, -1).map((f) => f.ret.ytd as number);
    expect(vals).toEqual([...vals].sort((a, b) => b - a));
  });

  it("sorts on the return against the S&P 500 in that view", () => {
    const g = grouped(board.funds, readQuery({ view: "rel", sort: "d20" }));
    const sectors = g[0]!.funds.map((f) => f.rel_spy.d20 as number);
    expect(sectors).toEqual([...sectors].sort((a, b) => b - a));
  });
});

describe("industries: words", () => {
  it("returns in % and relative returns in pp", () => {
    expect(retText(1.234, "abs", board.units)).toBe("+1.23%");
    expect(retText(-0.5, "rel", board.units)).toBe("−0.50 pp");
    expect(retText(null, "abs", board.units)).toBe("n/a");
    // The unit is the board's: another unit is printed as given, none as none.
    expect(retText(1, "rel", { rel_spy: "bp" })).toBe("+1.00 bp");
    expect(retText(1, "abs", {})).toBe("+1.00");
    expect(withUnit(1.54, board.units.chg_20d)).toBe("+1.54%");
    expect(unitWords("pp")).toBe("percentage points");
    expect(unitWords("bp")).toBe("bp");
  });

  it("a sensitivity cell in words, too few said plainly", () => {
    expect(sensWords({ beta: 2.512, r2: 0.41, n: 250 }, "% per +1%")).toBe("+2.51 % per +1%; r² 0.41; 250 days.");
    expect(sensWords({ beta: 2.512, r2: 0.41, n: 250 }, "% per +1%", "clear", { kind: "flag" }))
      .toBe("+2.51 % per +1%; r² 0.41; 250 days; detectable over this window.");
    expect(sensWords({ beta: 0.04, r2: 0.0, n: 250 }, "% per +1%", "grey", { kind: "flag" }))
      .toBe("+0.04 % per +1%; r² 0.00; 250 days; within two standard errors of zero.");
    expect(sensWords({ beta: 0.04, r2: 0.01, n: 250 }, "% per +1%", "grey", { kind: "r2", below: 0.02 }))
      .toBe("+0.04 % per +1%; r² 0.01; 250 days; r² under the board’s threshold of 2%.");
    expect(sensWords({ beta: 0.04, r2: 0.03, n: 60 }, "% per +1%", "clear", { kind: "r2", below: 0.02 }))
      .toBe("+0.04 % per +1%; r² 0.03; 60 days; r² at or above the board’s threshold of 2%.");
    expect(sensWords({ beta: 0.04, r2: 0.01, n: 250 }, "% per +1%", "na", { kind: "flag" })).toBe("Not available.");
    expect(sensWords({ beta: null, r2: null, n: 40, too_few: true }, "% per +1%")).toBe("Too few days (n = 40).");
    expect(sensWords(undefined, "")).toBe("Not computed.");
  });

  it("HACK has too few days for the past year", () => {
    const hack = board.funds.find((f) => f.ticker === "HACK")!;
    const s = hack.sens?.w250?.y10;
    expect(s?.too_few || typeof s?.beta !== "number").toBe(true);
  });

  it("percentiles as ordinals, none below a year", () => {
    expect([1, 2, 3, 4, 11, 12, 13, 21, 69, 100].map(ordinal)).toEqual(["1st", "2nd", "3rd", "4th", "11th", "12th", "13th", "21st", "69th", "100th"]);
    expect(pctileText({ id: "x", label: "x", level: 1, chg_20d: 0, pctile_1y: null, n: 120 })).toBe("Less than a year of data, so no percentile.");
    // The n is the ratio's own, from the board.
    const r = board.ratios[0]!;
    expect(pctileText(r)).toBe(`${ordinal(r.pctile_1y!)} percentile of the past year (${r.n} sessions)`);
    expect(pctileText({ ...r, n: null })).toBe(`${ordinal(r.pctile_1y!)} percentile of the past year`);
  });

  it("an old price basis, a missing field and a missing fund each in one line", () => {
    const kre = board.funds.find((f) => f.ticker === "KRE")!;
    expect(basisText(kre)).toMatch(/^Prices on an old basis since Nov 29, 2024: /);
    expect(fieldText("ret.ytd")).toBe("year to date");
    expect(fieldText("rel_spy.d5")).toBe("Against the S&P 500, 5 days");
    expect(missingText({ ticker: "XOP", reason: "no close for 2024-12-03." })).toBe("XOP: not shown tonight, no close for 2024-12-03.");
  });

  it("a malformed board is found, not drawn", () => {
    expect(industryBoardProblem(board)).toBeNull();
    expect(industryBoardProblem({ ...board, label: "" })).toBe("label missing");
    expect(industryBoardProblem({ ...board, funds: null })).toBe("funds is not an array");
    expect(industryBoardProblem({ ...board, ratios: {} })).toBe("ratios is not an array");
    expect(industryBoardProblem({ ...board, units: null })).toBe("units is not an object");
    expect(industryBoardProblem({ ...board, funds: [{ ticker: "XLK", group: "sector", label: "Tech" }] })).toBe("funds[0] has no returns");
    expect(industryBoardProblem({ ...board, ratios: [{ id: "A/B" }] })).toBe("ratios[0] has no id or label");
    expect(industryBoardProblem("x")).toBe("board is not an object");
  });

  it("the board's label is the co-movement words", () => {
    expect(board.label).toBe("measured co-movement, not cause");
  });
});
