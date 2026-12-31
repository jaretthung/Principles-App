import { withoutPopovers } from "./text";
import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import boardV1 from "./data/industries-1-board.json";
import ind from "@/fixtures/industries.json";
import { asExtremeNote, longDate, mediumDate, num } from "@/lib/format";
import {
  OVERLAP_TEXT, OTHER_LENGTH_TEXT, UNRANKED_TEXT, closesWords, columnHistory, grouped, hasCloses, hasScores, pricePath, sessionsRange, shownQuery,
  unusualCell, unusualNotes, unusualWords, withUnit,
  type Fund, type IndustryBoard, type Query,
} from "@/lib/industries";

// The Returns table's "How unusual" view and its 60-session line (industries/2 on: fund.score, fund.closes_60 and the
// board's sessions_60), drawn from fixtures/industries.json (industries/3). Every count and close is the board's own.

vi.mock("server-only", () => ({}));
const read = vi.hoisted(() => ({ board: null as unknown }));
vi.mock("@/lib/boards-read", async () => {
  // The board's own date, from the fixture the board comes from.
  const { date } = (await import("@/fixtures/industries.json")).default.industry_board[0]!;
  return { readIndustries: async () => ({ state: "ok", value: { date, board: read.board } }) };
});
vi.mock("@/lib/briefs", () => ({ listBriefDates: async () => [], briefCardRefs: async () => [] }));

const board = ind.industry_board[0]!.board as unknown as IndustryBoard;
const v1 = boardV1 as unknown as IndustryBoard;
const fund = (t: string) => board.funds.find((f) => f.ticker === t)!;
/** The same board with one history length throughout: HACK (98 days of history) left out. */
const even: IndustryBoard = { ...board, funds: board.funds.filter((f) => f.ticker !== "HACK") };
const q = (over: Partial<Query> = {}): Query => ({ view: "unusual", sort: null, window: "w250", driver: "y10", fund: null, from: null, ...over });

async function page(b: unknown, sp: Record<string, string> = {}) {
  read.board = b;
  const { default: IndustriesPage } = await import("@/app/industries/page");
  return renderToStaticMarkup(await IndustriesPage({ searchParams: Promise.resolve(sp) }));
}
const returnsOf = (html: string) => html.split('data-testid="returns"')[1]!.split('data-testid="sensitivities"')[0]!;
const rowOf = (html: string, t: string) => html.split(`data-ticker="${t}"`)[1]!.split("</tr>")[0]!;
const text = (html: string) => withoutPopovers(html).replace(/<[^>]+>/g, " ").replace(/&#x27;/g, "'").replace(/&amp;/g, "&").replace(/\s+/g, " ");

describe("the 60-session line: the fund's own closes, on its own scale", () => {
  it("lowest close at the bottom, highest at the top, no zero line; a missing close breaks the line", () => {
    const { d, last } = pricePath([100, 110, null, 105, 120], 40, 20);
    expect(d).toBe("M0 20L10 10M30 15L40 0");
    expect(last).toEqual({ x: 40, y: 0 });
  });

  it("a flat run across the middle; fewer than two closes, nothing drawn", () => {
    expect(pricePath([50, 50, 50], 20, 10).d).toBe("M0 5L10 5L20 5");
    expect(pricePath([null, 50, null], 20, 10)).toEqual({ d: "", last: null });
  });

  it("the head's dates are sessions_60's stored first and last; years shown only when they differ", () => {
    expect(sessionsRange(board)).toBe("Sep 11 – Dec 3");
    expect(sessionsRange({ ...board, sessions_60: ["2024-12-02", "2025-01-03"] })).toBe("Dec 2, 2024 – Jan 3, 2025");
  });

  it("read aloud as two stored closes and their sessions; a fund whose closes start later says its own first date", () => {
    const f = fund("XLC");
    const c = f.closes_60!;
    expect(closesWords(f, board)).toBe(
      `Closes over the past 60 sessions: from ${num(c[0], 2)} on Sep 11, 2024 to ${num(c[59], 2)} on Dec 3, 2024.`);
    const late: Fund = { ...f, closes_60: [null, null, ...c.slice(2)] };
    expect(closesWords(late, board)).toContain(`from ${num(c[2], 2)} on ${new Date(`${board.sessions_60![2]}T12:00:00Z`)
      .toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" })}`);
    // Closes that don't line up with the sessions are not read at all.
    expect(closesWords({ ...f, closes_60: c.slice(1) }, board)).toBeNull();
  });

  it("drawn for every fund, in one ink, the old-basis fund dashed in secondary ink; the column's own-scale note once", async () => {
    const html = returnsOf(await page(board));
    expect(html.match(/data-testid="fund-spark"/g)).toHaveLength(board.funds.length);
    expect(html).toContain("Closes, past 60 sessions");
    expect(text(html)).toContain("Sep 11 – Dec 3");
    expect(rowOf(html, "KRE")).toContain("data-stale");
    expect(text(rowOf(html, "KRE"))).toContain("On an old price basis.");
    expect(html.match(/data-testid="spark-note"/g)).toHaveLength(1);
    // The line is aria-hidden; its words are the two closes, never a computed change.
    expect(rowOf(html, "XLC")).toMatch(/<svg[^>]*aria-hidden="true"/);
    expect(text(rowOf(html, "XLC"))).not.toMatch(/rose|fell|change/i);
  });
});

/** Funds whose d1 counts are each over a history of a different length: no two share one. */
const allDifferent: Fund[] = board.funds.slice(0, 3).map((f, i) => ({
  ...f, score: { ...f.score, d1: { ...f.score!.d1!, n_history: 100 + i } },
}));

describe("how unusual: the stored count, fewest first, ranked over the history the counts share", () => {
  it("each column's history is the one most rows share; it ranks when two counts share it; another length is uneven", () => {
    expect(columnHistory(board.funds, "d1")).toEqual({ n: 2520, since: "2015-04-07", rankable: true, uneven: true });
    expect(columnHistory(even.funds, "d20")).toEqual({ n: 2520, since: "2015-04-07", rankable: true, uneven: false });
    expect(columnHistory(allDifferent, "d1")).toMatchObject({ rankable: false, uneven: true });
  });

  it("the view only on a board with scores; its sort only on a scored column that ranks", () => {
    expect(hasScores(board)).toBe(true);
    expect(hasScores(v1)).toBe(false);
    expect(shownQuery(q(), v1).view).toBe("abs");
    // One fund with a short history does not turn the sort off.
    expect(shownQuery(q({ sort: "d1" }), board).sort).toBe("d1");
    expect(shownQuery(q({ sort: "d1" }), { ...board, funds: allDifferent }).sort).toBeNull();
    expect(shownQuery(q({ sort: "ytd" }), even).sort).toBeNull();
    expect(shownQuery(q({ sort: "d5" }), even).sort).toBe("d5");
    // The other views keep their sort.
    expect(shownQuery(q({ view: "rel", sort: "ytd" }), board).sort).toBe("ytd");
  });

  it("sorted by the stored count, fewest first; ties keep the board's order; an old basis, another history or no count sorts last", () => {
    const funds: Fund[] = ["A", "B", "F", "C", "D", "E"].map((t, i) => ({
      ticker: t, group: "sector", label: t, ret: {}, rel_spy: {},
      score: { d1: t === "E" ? null : { percentile: 0.5, n_history: t === "F" ? 40 : 100, n_as_extreme: [5, 1, 0, 5, 1, 0][i]! } },
      basis_stale: t === "D" ? { since: "2024-11-29" } : null,
    }));
    // F's count (0) is the smallest, but over 40 days, not the shared 100: it is listed with the unranked, in board order.
    expect(grouped(funds, q({ sort: "d1" }))[0]!.funds.map((f) => f.ticker)).toEqual(["B", "A", "C", "F", "D", "E"]);
  });

  it("the fixture's one short-history fund (HACK, 98 days): the sort is offered, HACK is listed last, and the page says why", async () => {
    const html = returnsOf(await page(board, { view: "unusual", sort: "d1" }));
    expect(html.match(/class="sort"/g)).toHaveLength(3);
    expect(html).toContain('aria-sort="ascending"');
    expect(html).not.toContain('aria-sort="descending"');
    const industries = html.split("<tbody>").find((b) => b.includes('data-ticker="HACK"'))!;
    const order = industries.match(/data-ticker="([A-Z]+)"/g)!.map((m) => m.slice(13, -1));
    expect(order[order.length - 1]).toBe("HACK");
    // Fewer days as extreme than any other industry, and still last: its count is not ranked against theirs.
    expect(fund("HACK").score!.d1!.n_as_extreme!).toBeLessThan(Math.min(...order.slice(0, -2).map((t) => fund(t).score!.d1!.n_as_extreme!)));
    expect(text(html)).toContain(OTHER_LENGTH_TEXT);
    expect(text(html)).not.toContain(UNRANKED_TEXT);
    // Still "k of n", where the bare counts are over the shared history.
    expect(text(rowOf(html, "HACK"))).toContain(`of ${num(fund("HACK").score!.d1!.n_history, 0)}`);
  });

  it("one note per history among the shown columns, each naming its columns; one note when they agree", () => {
    const h = (n: number, since: string) => ({ n, since });
    expect(unusualNotes(new Map([["d1", h(2520, "2015-04-07")], ["d5", h(2520, "2015-04-07")], ["d20", h(2520, "2015-04-07")]])))
      .toEqual([asExtremeNote(2520, "2015-04-07")]);
    expect(unusualNotes(new Map([["d1", h(2520, "2015-04-07")], ["d5", h(2520, "2015-04-07")], ["d20", h(2500, "2015-05-12")]]))).toEqual([
      "Days as extreme, 1 day and 5 days: of the past 2,520 trading days (since 2015), how many moved at least as far, up or down. 0 means none did.",
      "Days as extreme, 20 days: of the past 2,500 trading days (since 2015), how many moved at least as far, up or down. 0 means none did.",
    ]);
  });

  it("each cell: days as extreme as the strip writes it, the stored return under it; no z on the page", async () => {
    const html = returnsOf(await page(board, { view: "unusual" }));
    expect(html).toContain('data-view="unusual"');
    const xlc = fund("XLC"), hack = fund("HACK");
    const cells = (t: string) => rowOf(html, t).split('data-testid="unusual-cell"').slice(1);
    expect(text(cells("XLC")[0]!)).toContain(`${num(xlc.score!.d1!.n_as_extreme, 0)} `);
    expect(text(cells("XLC")[0]!)).not.toContain(" of 2,520");
    // The stored return under it, as the Own return view prints it.
    expect(cells("XLC")[0]).toContain(`class="unusual__ret">${withUnit(xlc.ret.d1, board.units.ret)}</span>`);
    // A history of another length: "k of n".
    expect(text(cells("HACK")[0]!)).toContain(`${num(hack.score!.d1!.n_as_extreme, 0)} of ${num(hack.score!.d1!.n_history, 0)}`);
    // Year to date has no score: its column is left out, and the lede says so once.
    expect(rowOf(html, "XLC").match(/<td/g)).toHaveLength(4);
    expect(text(html)).toContain("Year to date is not scored.");
    // KRE's price basis is old: its counts are greyed.
    expect(rowOf(html, "KRE").match(/data-state="stale"/g)).toHaveLength(3);
    expect(text(html)).not.toMatch(/Robust z|\bz [+−-]\d/);
  });

  it("a score with no stored count reads as the strip's fallback, seen and heard alike", () => {
    const s = { percentile: 0.4256, n_history: 2520, history_since: "2015-04-07" };
    expect(unusualCell(s, 2520)).toBe("bigger than 42.5%");
    expect(unusualWords(s)).toBe("bigger than 42.5% of the past 2,520 trading days (since 2015), up or down");
    expect(unusualWords(null)).toBe("how unusual: not available");
  });

  it("the notes: what the count is and the 5- and 20-day overlap; the different-length line only once sorted", async () => {
    const html = returnsOf(await page(board, { view: "unusual" }));
    expect(html.match(/data-testid="unusual-note"/g)).toHaveLength(1);
    expect(text(html)).toContain(asExtremeNote(2520, "2015-04-07"));
    expect(text(html)).toContain(OVERLAP_TEXT);
    expect(text(html)).not.toContain(UNRANKED_TEXT);
    expect(text(html)).not.toContain(OTHER_LENGTH_TEXT);
    // Heads say what the figure is, and offer the sort.
    const head = html.split("<thead>")[1]!.split("</thead>")[0]!;
    expect(head.match(/class="sort"/g)).toHaveLength(3);
    // Seen under each head, and heard with its name.
    expect(head.match(/<span class="funds__unit" aria-hidden="true">days as extreme<\/span>/g)).toHaveLength(3);
    expect(head.match(/<span class="visually-hidden">, (<!-- -->)?days as extreme(<!-- -->)?, select to sort (<!-- -->)?most unusual first/g)).toHaveLength(3);
    expect(text(head)).not.toContain("Year to date");
  });

  it("where no two counts share a history: no head sorts, and one line says why", async () => {
    const html = returnsOf(await page({ ...board, funds: allDifferent }, { view: "unusual", sort: "d1" }));
    const head = html.split("<thead>")[1]!.split("</thead>")[0]!;
    expect(head.match(/class="sort"/g)?.length ?? 0).toBe(2);
    expect(html).not.toContain("aria-sort");
    expect(text(html)).toContain(UNRANKED_TEXT);
    expect(text(html)).not.toContain(OTHER_LENGTH_TEXT);
    expect(text(html)).not.toContain("Sorted by");
  });

  it("where every history matches: each scored head sorts most unusual first; the unranked note is gone", async () => {
    const html = returnsOf(await page(even, { view: "unusual", sort: "d20" }));
    expect(html.match(/class="sort"/g)).toHaveLength(3);
    // Fewest first is ascending, said so to assistive tech; "most unusual first" is what a reader sees.
    expect(html).toContain('aria-sort="ascending"');
    expect(text(html)).toContain("Sorted by 20 days, most unusual first, within each group.");
    expect(text(html)).not.toContain(UNRANKED_TEXT);
    const sectors = html.split("<tbody>")[1]!.match(/data-ticker="([A-Z]+)"/g)!.map((m) => m.slice(13, -1));
    const counts = sectors.map((t) => fund(t)).filter((f) => !f.basis_stale).map((f) => f.score!.d20!.n_as_extreme!);
    expect(counts).toEqual([...counts].sort((a, b) => a - b));
  });

  it("an industries/1 board: no third option, ?view=unusual shows its own returns, and no line column", async () => {
    expect(hasCloses(v1)).toBe(false);
    const html = returnsOf(await page(v1, { view: "unusual" }));
    expect(html).toContain('data-view="abs"');
    expect(html).not.toContain("How unusual");
    expect(html).not.toContain("fund-spark");
  });
});

describe("a fund reached by a link from another page (lib/entities.ts)", () => {
  const date = ind.industry_board[0]!.date;
  it("its Returns row carries the id the link scrolls to, is marked, and says which board's date it is", async () => {
    const html = await page(board, { fund: "XLK" });
    const rows = returnsOf(html);
    expect(rows).toContain('id="fund-XLK"');
    expect(rowOf(rows, "XLK")).toContain("data-target");
    expect(text(rowOf(rows, "XLK"))).toContain(`After the close on ${mediumDate(date)}`);
    // Only that row: every other row has its id but no mark.
    expect(rows.match(/data-target/g)).toHaveLength(1);
    expect(rows.match(/data-testid="fund-target"/g)).toHaveLength(1);
    expect(rows).toContain('id="fund-XLE"');
    expect(html).not.toContain('data-testid="fund-missing"');
  });

  it("reached from another day: the same line says this is the latest board, not that day; from its own day, it does not", async () => {
    const other = text(rowOf(returnsOf(await page(board, { fund: "XLK", from: "2024-11-29" })), "XLK"));
    expect(other).toContain(`After the close on ${mediumDate(date)}: the latest board, not the day you came from`);
    const same = text(rowOf(returnsOf(await page(board, { fund: "XLK", from: date })), "XLK"));
    expect(same).toContain(`After the close on ${mediumDate(date)}`);
    expect(same).not.toContain("not the day you came from");
  });

  it("a ticker not on the board: one plain line, nothing marked", async () => {
    const html = await page(board, { fund: "ZZZZ" });
    expect(html.match(/data-testid="fund-missing"/g)).toHaveLength(1);
    expect(text(html.split('data-testid="fund-missing"')[1]!.split("</p>")[0]!)).toContain(`ZZZZ is not on the industries board for ${longDate(date)}.`);
    expect(html).not.toContain("data-target");
  });

  it("no fund asked for, or not a ticker: no mark and no line", async () => {
    for (const sp of [{}, { fund: "<b>x</b>" }] as Record<string, string>[]) {
      const html = await page(board, sp);
      expect(html).not.toContain("data-target");
      expect(html).not.toContain('data-testid="fund-missing"');
    }
  });

  it("the board's date links to its day only when that day has a brief", async () => {
    const html = await page(board);
    // This harness lists no briefs: the date stays plain text.
    expect(html).not.toContain('data-testid="asof-day"');
  });
});
