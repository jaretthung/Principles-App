import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import boardV1 from "./data/industries-1-board.json";
import ind from "@/fixtures/industries.json";
import { asExtremeNote, num } from "@/lib/format";
import {
  OVERLAP_TEXT, UNRANKED_TEXT, closesWords, columnHistory, grouped, hasCloses, hasScores, pricePath, sessionsRange, shownQuery, unusualCell, unusualWords, withUnit,
  type Fund, type IndustryBoard, type Query,
} from "@/lib/industries";

// The Returns table's "How unusual" view and its 60-session line (industries/2 on: fund.score, fund.closes_60 and the
// board's sessions_60), drawn from fixtures/industries.json (industries/3). Every count and close is the board's own.

vi.mock("server-only", () => ({}));
const read = vi.hoisted(() => ({ board: null as unknown }));
vi.mock("@/lib/boards-read", () => ({
  readIndustries: async () => ({ state: "ok", value: { date: "2024-12-03", board: read.board } }),
}));
vi.mock("@/lib/briefs", () => ({ listBriefs: async () => [] }));

const board = ind.industry_board[0]!.board as unknown as IndustryBoard;
const v1 = boardV1 as unknown as IndustryBoard;
const fund = (t: string) => board.funds.find((f) => f.ticker === t)!;
/** The same board with one history length throughout: HACK (98 days of history) left out. */
const even: IndustryBoard = { ...board, funds: board.funds.filter((f) => f.ticker !== "HACK") };
const q = (over: Partial<Query> = {}): Query => ({ view: "unusual", sort: null, window: "w250", ...over });

async function page(b: unknown, sp: Record<string, string> = {}) {
  read.board = b;
  const { default: IndustriesPage } = await import("@/app/industries/page");
  return renderToStaticMarkup(await IndustriesPage({ searchParams: Promise.resolve(sp) }));
}
const returnsOf = (html: string) => html.split('data-testid="returns"')[1]!.split('data-testid="sensitivities"')[0]!;
const rowOf = (html: string, t: string) => html.split(`data-ticker="${t}"`)[1]!.split("</tr>")[0]!;
const text = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/&#x27;/g, "'").replace(/&amp;/g, "&").replace(/\s+/g, " ");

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

describe("how unusual: the stored count, fewest first only where the counts can be ranked", () => {
  it("each column's history is the one most rows share; it ranks only when every count shares it", () => {
    expect(columnHistory(board.funds, "d1")).toEqual({ n: 2520, since: "2015-04-07", rankable: false });
    expect(columnHistory(even.funds, "d20")).toEqual({ n: 2520, since: "2015-04-07", rankable: true });
  });

  it("the view only on a board with scores; its sort only on a scored column that ranks", () => {
    expect(hasScores(board)).toBe(true);
    expect(hasScores(v1)).toBe(false);
    expect(shownQuery(q(), v1).view).toBe("abs");
    expect(shownQuery(q({ sort: "d1" }), board).sort).toBeNull();
    expect(shownQuery(q({ sort: "ytd" }), even).sort).toBeNull();
    expect(shownQuery(q({ sort: "d5" }), even).sort).toBe("d5");
    // The other views keep their sort.
    expect(shownQuery(q({ view: "rel", sort: "ytd" }), board).sort).toBe("ytd");
  });

  it("sorted by the stored count, fewest first; ties keep the board's order; an old basis or no count sorts last", () => {
    const funds: Fund[] = ["A", "B", "C", "D", "E"].map((t, i) => ({
      ticker: t, group: "sector", label: t, ret: {}, rel_spy: {},
      score: { d1: i === 4 ? null : { percentile: 0.5, n_history: 100, n_as_extreme: [5, 1, 5, 1, 0][i]! } },
      basis_stale: t === "D" ? { since: "2024-11-29" } : null,
    }));
    expect(grouped(funds, q({ sort: "d1" }))[0]!.funds.map((f) => f.ticker)).toEqual(["B", "A", "C", "D", "E"]);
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

  it("the notes: what the count is, the 5- and 20-day overlap, and why it cannot be sorted on this board", async () => {
    const html = returnsOf(await page(board, { view: "unusual" }));
    expect(text(html)).toContain(asExtremeNote(2520, "2015-04-07"));
    expect(text(html)).toContain(OVERLAP_TEXT);
    expect(text(html)).toContain(UNRANKED_TEXT);
    // No sort links on the counts; heads say what the figure is.
    const head = html.split("<thead>")[1]!.split("</thead>")[0]!;
    expect(head).not.toContain('class="sort"');
    // Seen under each head, and heard with its name.
    expect(head.match(/<span class="funds__unit" aria-hidden="true">days as extreme<\/span>/g)).toHaveLength(3);
    expect(head.match(/<span class="visually-hidden">, (<!-- -->)?days as extreme<\/span>/g)).toHaveLength(3);
    expect(text(head)).not.toContain("Year to date");
  });

  it("where every history matches: each scored head sorts most unusual first; the unranked note is gone", async () => {
    const html = returnsOf(await page(even, { view: "unusual", sort: "d20" }));
    expect(html.match(/class="sort"/g)).toHaveLength(3);
    expect(html).toContain('aria-sort="descending"');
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
