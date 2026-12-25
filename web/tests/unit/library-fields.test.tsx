import { withoutPopovers } from "./text";
import { stored } from "../stored";
import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import lib from "@/fixtures/library.json";
import links from "@/fixtures/library-links-synthetic.json";
import sidesFixture from "@/fixtures/library-links-sides-synthetic.json";
import spansFixture from "@/fixtures/library-vix-spans-synthetic.json";
import eventsLib from "@/fixtures/events-day-library-synthetic.json";
import { ClaimDetail, TodayBlock } from "@/components/Library";
import {
  SIDES_RELEASE, claimsByTheme, readingLine, sidesDiffer, type BoardRow, type Claim, type ForwardEntry, type LibraryBoard,
  type LibraryVersion, type TodayReading,
} from "@/lib/library";
import { labelsTableIndex, pReason, releaseGroups } from "@/lib/principles";
import { releaseLinksView } from "@/lib/release-links";

// Build's ask B fields (analyst/schema/library_and_sectors.md, 2026-12-03): reading labels, sides_differ and the
// board's today_size_text, p_value_reason. The links boards are served with library.json's versions, as the page does.
const versions = lib.library_versions as unknown as LibraryVersion[];
const linksBoard = links.library_board as unknown as LibraryBoard;
const sidesBoard = sidesFixture.library_board as unknown as LibraryBoard;
const eventsRow = (eventsLib.library_board as unknown as (BoardRow<LibraryBoard> & { case: string })[]).find((r) => r.case === "links")!;
const eventsVersions = eventsLib.library_versions as unknown as LibraryVersion[];
const claimsOf = (b: LibraryBoard, v = versions) => claimsByTheme(v, b).flatMap((g) => g.claims);
const claimOf = (id: string, b: LibraryBoard, v = versions): Claim => claimsOf(b, v).find((c) => c.v.id === id)!;
const readingsOf = (id: string, b: LibraryBoard) => (claimOf(id, b).entry as ForwardEntry).today_reading ?? [];
const text = (html: string) =>
  withoutPopovers(html).replace(/<[^>]+>/g, " ").replace(/&#x27;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, "&").replace(/\s+/g, " ");
const count = (html: string, s: string) => html.split(s).length - 1;
const SIZE_TEXT = stored(sidesBoard.today_size_text, "today_size_text");

describe("a condition reading: its stored label, never the series id", () => {
  it("named by the board's label, the value as before", () => {
    const [r] = readingsOf("claims_up_2y_down", sidesBoard);
    expect(readingLine(r!)).toBe(`At this close, ${r!.label}: 22.31.`);
    expect(readingLine(r!)).not.toContain(r!.series);
  });

  it("no value: the stored reason, in the sentence's own case", () => {
    const [r] = readingsOf("payrolls_strong_2y_up", sidesBoard);
    expect(readingLine(r!)).toBe("At this close, Payrolls, monthly change surprise: no release today.");
  });

  it("a VIX change over two sessions says so after its value, in the board's stored words; the level beside it does not", () => {
    const b = (spansFixture.library_board as unknown as BoardRow<LibraryBoard>[])[0]!.board;
    const [level, change] = readingsOf("vix_spike_rebound_5", b);
    const said = "This change covers 2 sessions: no VIX close is stored for Dec 2.";
    expect(readingLine(level!)).toBe("At this close, VIX: 51.42.");
    expect(readingLine(change!)).toBe(`At this close, VIX, 1-day change: 0.26. ${said}`);
    expect(readingLine({ ...change!, spans: 1 })).toBe("At this close, VIX, 1-day change: 0.26.");
    expect(readingLine({ ...change!, sides_differ: true, board_value: 0.1 })).toMatch(/on the other side of the threshold\. This change covers 2 sessions: /);
    // In the principle's own view, once.
    const own = claimOf("vix_spike_rebound_5", b);
    const html = renderToStaticMarkup(<ClaimDetail claim={own} board={b} asof={b.asof} briefDates={new Set()} showP={false} />);
    expect(count(html, said)).toBe(1);
  });

  it("a board before 2026-12-03 (no label): 'condition reading', and still no id", () => {
    const r: TodayReading = { series: "surprise:ICSA", value: 21.45, reason: null };
    expect(readingLine(r)).toBe("At this close, condition reading: 21.45.");
  });

  it("sides_differ: today's figure decided, and the stored history's reading on the other side", () => {
    const [r] = readingsOf("cpi_hot_2y_up", sidesBoard);
    expect(sidesDiffer(r!)).toBe(true);
    expect(readingLine(r!)).toBe(
      "At this close, Core CPI, m/m surprise: 1.50 — today’s figure, which decided. The stored history reads 0.55, on the other side of the threshold.");
    // Without a stored value, only what is known.
    expect(readingLine({ ...r!, board_value: null })).toBe("At this close, Core CPI, m/m surprise: 1.50 — today’s figure, which decided.");
    // False or absent: nothing is said.
    expect(readingLine({ ...r!, sides_differ: false })).toBe("At this close, Core CPI, m/m surprise: 1.50.");
    expect(readingLine({ ...r!, sides_differ: undefined })).toBe("At this close, Core CPI, m/m surprise: 1.50.");
  });
});

describe("sides_differ on the principles page", () => {
  it("release lines say today's figure decided only where the board says so", () => {
    const r = releaseGroups(sidesBoard, claimsOf(sidesBoard));
    if (r.state !== "list") throw new Error("list expected");
    expect(r.items.map((g) => [g.key, g.lines.map((l) => l.sides)])).toEqual([["JOBLESS_CLAIMS", [false]], ["CPI", [true, true]]]);
    const plain = releaseGroups(linksBoard, claimsOf(linksBoard));
    expect(plain.state === "list" && plain.items.flatMap((g) => g.lines).some((l) => l.sides)).toBe(false);
  });

  it("the close: each such line in words, and the board's rule printed once, verbatim", () => {
    const html = renderToStaticMarkup(<TodayBlock claims={claimsOf(sidesBoard)} board={sidesBoard} briefDates={new Set()} />);
    expect(count(html, 'data-testid="sides-differ"')).toBe(2);
    expect(count(text(html), SIDES_RELEASE)).toBe(2);
    expect(count(html, 'data-testid="today-size-text"')).toBe(1);
    expect(text(html)).toContain(SIZE_TEXT);
  });

  it("no such line, no rule: on a board where none differs, or one with no text", () => {
    const plain = renderToStaticMarkup(<TodayBlock claims={claimsOf(linksBoard)} board={linksBoard} briefDates={new Set()} />);
    expect(plain).not.toContain("sides-differ");
    expect(plain).not.toContain("today-size-text");
    expect(text(plain)).not.toContain(linksBoard.today_size_text!);
    const noText = { ...sidesBoard, today_size_text: null };
    const html = renderToStaticMarkup(<TodayBlock claims={claimsOf(noText)} board={noText} briefDates={new Set()} />);
    expect(count(html, 'data-testid="sides-differ"')).toBe(2);
    expect(html).not.toContain("today-size-text");
  });

  it("a claim's panel: the reading and its release line in words, the rule once, no series id", () => {
    const c = claimOf("cpi_hot_2y_up", sidesBoard);
    const html = renderToStaticMarkup(<ClaimDetail claim={c} board={sidesBoard} asof={sidesBoard.asof} briefDates={new Set()} showP />);
    expect(html).toContain('data-sides-differ="true"');
    expect(text(html)).toContain("today’s figure, which decided. The stored history reads 0.55, on the other side of the threshold.");
    expect(count(text(html), SIDES_RELEASE)).toBe(1);
    expect(count(html, 'data-testid="today-size-text"')).toBe(1);
    expect(html).not.toContain("surprise:CPILFESL");
    // A claim whose reading and links agree: no rule.
    const calm = renderToStaticMarkup(
      <ClaimDetail claim={claimOf("claims_up_2y_down", sidesBoard)} board={sidesBoard} asof={sidesBoard.asof} briefDates={new Set()} showP />);
    expect(calm).not.toContain("today-size-text");
    expect(calm).not.toContain("sides-differ");
  });
});

describe("the day page's release lines", () => {
  const date = sidesBoard.asof;
  const row = (b: LibraryBoard): BoardRow<LibraryBoard> => ({ date, pack_hash: b.pack_hash, version: b.version, board: b });

  it("carry sides_differ, and the rule only when a line says today's figure decided", () => {
    const v = releaseLinksView(date, row(sidesBoard), versions);
    if (v.state !== "links") throw new Error("links expected");
    expect(v.byKey.get("CPI")!.map((l) => l.sides)).toEqual([true, true]);
    expect(v.byKey.get("JOBLESS_CLAIMS")!.map((l) => l.sides)).toEqual([false]);
    expect(v.sizeText).toBe(SIZE_TEXT);
    const plain = releaseLinksView(date, row(linksBoard), versions);
    expect(plain.state === "links" && plain.sizeText).toBeNull();
  });

  it("NoReleaseKeys: could not look, so not available tonight; the error is never shown", () => {
    const b = { ...linksBoard, release_links: null, release_links_error: "NoReleaseKeys" };
    expect(releaseLinksView(date, row(b), versions)).toEqual({ state: "error" });
    const r = releaseGroups(b, claimsOf(b));
    expect(r).toEqual({ state: "error" });
    const html = renderToStaticMarkup(<TodayBlock claims={claimsOf(b)} board={b} briefDates={new Set()} />);
    expect(text(html)).toContain("Not available tonight.");
    expect(html).not.toContain("NoReleaseKeys");
  });
});

describe("where a p-value would be: the board's reason there is none", () => {
  const events = eventsRow.board;

  it("a panel with a rate and no p (base rate exactly 0): the stored reason, said once in the panel", () => {
    const c = claimOf("claims_up_2y_down", events, eventsVersions);
    const since = (c.entry as ForwardEntry).since_added!;
    expect(since.p_value_vs_base).toBeNull();
    expect(pReason("since", since)).toBe(`Since added, no p-value: ${since.p_value_reason}.`);
    const html = renderToStaticMarkup(<ClaimDetail claim={c} board={events} asof={events.asof} briefDates={new Set()} showP />);
    expect(count(html, 'data-testid="p-reason"')).toBe(1);
    expect(text(html)).toContain(`Since added, no p-value: ${since.p_value_reason}.`);
  });

  it("too few cases, or a p given: nothing (the track already says too few; the p is printed instead)", () => {
    const few = (claimOf("cpi_hot_2y_up", linksBoard).entry as ForwardEntry).since_added!;
    expect(few.too_few).toBe(true);
    expect(pReason("since", few)).toBeNull();
    expect(pReason("since", { ...few, too_few: false, hit_rate: 0.5, p_value_vs_base: 0.2, p_value_reason: "x" })).toBeNull();
    expect(pReason("since", null)).toBeNull();
  });
});

describe("the link to what the labels mean", () => {
  it("sits in the first table that has a label, not always the first table", () => {
    const tables = claimsByTheme(versions, linksBoard).map((g) => ({ claims: g.claims }));
    expect(labelsTableIndex(tables, "rubric")).toBe(0);
    const unlabelled = tables[0]!.claims.map((c) => ({ ...c, entry: { ...c.entry, evidence: null } } as Claim));
    expect(labelsTableIndex([{ claims: unlabelled }, ...tables.slice(1)], "rubric")).toBe(1);
    expect(labelsTableIndex([{ claims: unlabelled }], "rubric")).toBe(-1);
    expect(labelsTableIndex(tables, null)).toBe(-1);
  });
});

describe("no warning is logged for a board with every new field", () => {
  it("the sides board's lists all read", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    releaseGroups(sidesBoard, claimsOf(sidesBoard));
    releaseLinksView(sidesBoard.asof, { date: sidesBoard.asof, pack_hash: "x", version: "library/2", board: sidesBoard }, versions);
    expect(warn).not.toHaveBeenCalled();
    warn.mockRestore();
  });
});
