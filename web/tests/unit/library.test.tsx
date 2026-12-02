import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import lib from "@/fixtures/library.json";
import packs from "@/fixtures/briefs.json";
import { ClaimDetail, ClaimRow, TonightBlock, WatchRow } from "@/components/Library";
import {
  SINCE_LABEL, claimText, claimsByTheme, firing, missingClaims, splitReason, historyLabel, moveText, panelView, pickBoard, revisedText, triggerResult,
  type BoardRow, type Claim, type ForwardEntry, type LibraryBoard, type LibraryVersion, type Panel,
} from "@/lib/library";

const versions = lib.library_versions as unknown as LibraryVersion[];
const row = lib.library_board[0] as unknown as BoardRow<LibraryBoard>;
const board = row.board;
const ASOF = board.asof;
const text = (html: string) =>
  html.replace(/<[^>]+>/g, " ").replace(/&#x27;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, "&").replace(/\s+/g, " ");
const claimOf = (id: string): Claim => claimsByTheme(versions, board).flatMap((g) => g.claims).find((c) => c.v.id === id)!;

describe("library: which board shows", () => {
  const hashes = new Map([[row.date, row.pack_hash]]);

  it("the fixture board's pack hash is that day's current brief's", () => {
    const brief = packs.briefs.find((b) => b.date === row.date) as unknown as { pack_hash: string };
    expect(brief.pack_hash).toBe(row.pack_hash);
    expect(pickBoard([row], hashes)?.date).toBe(row.date);
  });

  it("a board for a pack that was redone is never shown, even when newest", () => {
    const stale = { ...row, pack_hash: "sha256:older", board: { ...board, pack_hash: "sha256:older" } };
    expect(pickBoard([stale], hashes)).toBeNull();
    // An older day that matches wins over a newer one that doesn't.
    const newer = { ...stale, date: "2024-12-04" };
    expect(pickBoard([newer, row], new Map([...hashes, ["2024-12-04", "sha256:current-04"]]))?.date).toBe(row.date);
  });

  it("the board's own copy of the hash must agree, and a day with no brief matches nothing", () => {
    expect(pickBoard([{ ...row, board: { ...board, pack_hash: "sha256:other" } }], hashes)).toBeNull();
    expect(pickBoard([row], new Map())).toBeNull();
    expect(pickBoard([row], new Map([[row.date, null]]))).toBeNull();
    expect(pickBoard([null, "x", { date: row.date }], hashes)).toBeNull();
  });
});

describe("library: claims and their words", () => {
  it("groups current claims by theme in a fixed order, labels from the board", () => {
    const groups = claimsByTheme(versions, board);
    expect(groups.map((g) => g.theme.id)).toEqual(["rates_policy", "inflation", "dollar_commodities", "credit", "equity_leadership", "volatility"]);
    for (const g of groups) {
      const label = board.entries.find((e) => e.theme?.id === g.theme.id)?.theme?.label;
      expect(g.theme.label).toBe(label);
    }
    expect(groups.flatMap((g) => g.claims)).toHaveLength(versions.length);
  });

  it("an entry for another version is not the claim's", () => {
    const e = board.entries.find((x) => x.id === "claims_up_2y_down")!;
    const g = claimsByTheme(versions, { ...board, entries: [{ ...e, version: 2 }] });
    expect(g.flatMap((x) => x.claims).find((c) => c.v.id === "claims_up_2y_down")!.entry).toBeNull();
  });

  it("every statement leads with Claim:, once", () => {
    expect(claimText({ statement: "Oil up, airlines down." })).toBe("Claim: Oil up, airlines down.");
    expect(claimText({ statement: "Claim: Oil up." })).toBe("Claim: Oil up.");
  });

  it("the two strips carry exactly the planner's labels", () => {
    expect(historyLabel("2022-06-30")).toBe("History to Jun 30, 2022 — written knowing this period (in-sample)");
    expect(SINCE_LABEL).toBe("Since added (out of sample)");
  });

  it("moves are worded in the claim's units", () => {
    expect(moveText(-1.114, "%")).toBe("−1.11%");
    expect(moveText(0.49, "pp")).toBe("+0.49 pp");
    expect(moveText(1.83, "bp")).toBe("+1.8 bp");
    expect(moveText(null, "bp")).toBe("n/a");
  });

  it("a rate only from a panel with enough cases; p only from 20", () => {
    const p = (x: Partial<Panel>) => ({ n: 25, hits: 15, hit_rate: 0.6, base_rate: 0.5, base_n: 300, base_label: "all days", too_few: false, p_value_vs_base: 0.21, median: 0.4, p25: -0.1, p75: 0.9, ...x }) as Panel;
    const v = panelView(p({}), "%");
    expect(v.kind).toBe("scored");
    expect(v.text).toBe("15 of 25 went the expected way (60%).");
    expect(v.kind === "scored" && v.p).toBe("p = 0.210 against the base rate.");
    const small = panelView(p({ n: 19, hits: 12, hit_rate: 0.63 }), "%");
    expect(small.kind === "scored" && small.p).toBeNull();
    expect(panelView(p({ n: 4, too_few: true, hit_rate: null }), "%").text).toBe("Too few cases (n = 4), so no rate is shown.");
    expect(panelView(p({ n: 0, hit_rate: null }), "%").text).toBe("No cases yet.");
    expect(panelView(null, "%", "series missing").kind).toBe("error");
  });

  it("a pending trigger is never given a result", () => {
    expect(triggerResult({ date: ASOF, closes: ASOF, state: "pending", reason: "DGS2 not published yet" } as never, "bp"))
      .toBe("Waiting: DGS2 not published yet.");
    expect(triggerResult({ date: "2024-11-07", closes: "2024-12-06", state: "open" } as never, "bp")).toBe("Window open until Dec 6, 2024.");
    expect(triggerResult({ date: "2024-11-07", closes: "2024-11-07", state: "scored", hit: true, move: -2 } as never, "bp")).toBe("Went the expected way (−2.0 bp).");
  });

  it("revisions are counted in words", () => {
    expect(revisedText(0)).toBeNull();
    expect(revisedText(1)).toBe("Revised 1 time");
    expect(revisedText(3)).toBe("Revised 3 times");
  });
});

describe("library: tonight", () => {
  it("a claim due tonight but waiting for its target is waiting, not scored", () => {
    const f = firing(claimOf("claims_up_2y_down").entry, ASOF);
    expect(f.fired && f.due).toBe(true);
    expect(f.scored).toBeNull();
    expect(f.pending).toHaveLength(1);
  });

  it("a stored result for this close is scored", () => {
    const c = claimOf("claims_up_2y_down");
    const e = c.entry as ForwardEntry;
    const done: ForwardEntry = {
      ...e, open: [],
      last5: [...e.last5!.slice(0, 4), { date: ASOF, closes: ASOF, panel: "since_added", state: "scored", move: -1.2, hit: true, reason: null } as never],
    };
    const f = firing(done, ASOF);
    expect(f.scored?.hit).toBe(true);
    const html = text(renderToStaticMarkup(<TonightBlock claims={[{ ...c, entry: done }]} board={board} />));
    expect(html).toContain("Scored at this close");
    expect(html).toContain("Went the expected way (−1.2 bp).");
    expect(html).not.toContain("Waiting for data");
  });

  it("the block at the top: fired, waiting, windows open; no result for the waiting one", () => {
    const claims = claimsByTheme(versions, board).flatMap((g) => g.claims);
    const html = renderToStaticMarkup(<TonightBlock claims={claims} board={board} />);
    expect(html).toContain('data-testid="tonight-fired"');
    expect(html).toContain('data-testid="tonight-waiting"');
    expect(html).toContain('data-testid="tonight-open"');
    expect(html).not.toContain('data-testid="tonight-due"');
    const t = text(html);
    expect(t).toContain("Fired (may not count as a new case)");
    expect(t).toContain("Waiting: DGS2 for 2024-12-03 not published yet.");
    expect(t).not.toMatch(/Went the expected way|Did not \(/);
  });

  it("the row carries the same marks, the planner's firing words included", () => {
    const t = text(renderToStaticMarkup(<ClaimRow claim={claimOf("claims_up_2y_down")} firedNote={board.triggered_note!} asof={ASOF} />));
    expect(t).toContain("Fired today (may not count as a new case)");
    expect(t).toContain("Waiting for data");
    expect(t).not.toContain("Scored at this close");
    expect(t).toContain("Claim: ");
    expect(t).toContain("History to Jun 30, 2022 — written knowing this period (in-sample)");
    expect(t).toContain("Since added (out of sample)");
    expect(renderToStaticMarkup(<ClaimRow claim={claimOf("copper_gold_up_10y_up")} firedNote="fired" asof={ASOF} />)).toContain("4 windows open");
  });

  it("no combined number anywhere: each strip's rate stands alone", () => {
    for (const c of claimsByTheme(versions, board).flatMap((g) => g.claims)) {
      const html = renderToStaticMarkup(<ClaimRow claim={c} firedNote="fired" asof={ASOF} />);
      expect(html).not.toMatch(/combined|overall|in total|all cases/i);
    }
  });
});

describe("library: the claim in full", () => {
  it("links a past firing to its day only when that brief exists", () => {
    const c = claimOf("claims_up_2y_down");
    const html = renderToStaticMarkup(
      <ClaimDetail claim={c} asof={ASOF} briefDates={new Set(["2024-11-07"])} firedNote="fired" />,
    );
    expect(html.match(/data-testid="last5-day"/g)).toHaveLength(1);
    expect(html).toContain('href="/days/2024-11-07"');
    expect(html).not.toContain('href="/days/2024-08-22"');
    expect(text(html)).toContain("Waiting: DGS2 for 2024-12-03 not published yet.");
  });

  it("a revised claim says so, and its earlier versions are readable", () => {
    const cur = versions.find((v) => v.id === "claims_up_2y_down")!;
    const v1 = { ...cur, version: 1, statement: "Jobless claims up, 2-year yield down.", superseded_by: 2 } as LibraryVersion;
    const v2 = { ...cur, version: 2, added: "2024-09-01" } as LibraryVersion;
    const e = board.entries.find((x) => x.id === "claims_up_2y_down")!;
    const b = { ...board, entries: [{ ...e, version: 2, superseded_count: 1 }] };
    const c = claimsByTheme([v1, v2], b).flatMap((g) => g.claims)[0]!;
    expect(c.v.version).toBe(2);
    expect(c.older.map((o) => o.version)).toEqual([1]);
    const html = text(renderToStaticMarkup(<ClaimDetail claim={c} asof={ASOF} briefDates={new Set()} firedNote="fired" />));
    expect(html).toContain("Revised 1 time");
    expect(html).toContain("Earlier versions");
    expect(html).toContain("Version 1, added");
    expect(html).toContain("Claim: Jobless claims up, 2-year yield down.");
  });

  it("without tonight's board the frozen history still shows, and says the board is missing", () => {
    const c = claimsByTheme(versions, null).flatMap((g) => g.claims).find((x) => x.v.id === "claims_up_2y_down")!;
    const t = text(renderToStaticMarkup(<ClaimRow claim={c} firedNote="fired" asof={null} />));
    expect(t).toContain("85 of 159 went the expected way");
    expect(t).toContain("Tonight’s board isn’t available.");
  });

  it("a watched claim shows its reading, never a hit rate", () => {
    const c = claimOf("stock_bond_corr");
    const t = text(renderToStaticMarkup(<WatchRow claim={c} />));
    expect(t).toContain("Claim: ");
    expect(t).not.toMatch(/went the expected way|Base rate/);
  });
});

describe("library: claims not on tonight's board", () => {
  it("the fixture's claim with no version row is not scored yet, in the board's words", () => {
    const m = missingClaims(versions, board);
    expect(versions.some((v) => v.id === "real_yields_up_gold_down")).toBe(false);
    expect(m.offBoard).toEqual([]);
    expect(m.notYet).toHaveLength(1);
    const n = m.notYet[0]!;
    expect(n.name).toBe("Claim: After a sharp rise in real yields, gold falls over the following month.");
    expect(n.head).toBe("history not backfilled yet");
    expect(n.items).toHaveLength(10);
    expect(n.items[0]).toBe("DFII10 starts Jan 4, 2010, expected Jan 2, 2003");
    expect(n.items).toContain("DFEDTAR not stored, expected from Jan 1, 1996");
    // Its board entry has no version, so it is not a scored claim anywhere.
    expect(claimsByTheme(versions, board).flatMap((g) => g.claims).some((c) => c.v.id === "real_yields_up_gold_down")).toBe(false);
  });

  it("a name from the statement, else the label, else the id; a version on file keeps its one line", () => {
    const b = {
      ...board,
      missing: [
        { id: "labelled", reason: "history not backfilled yet: X starts 2010-01-04, expected 2003-01-02", label: "Breakevens and gold" },
        { id: "bare_claim", reason: "waiting on the run." },
        { id: "claims_up_2y_down", reason: "DGS2 not stored yet" },
      ],
    };
    const m = missingClaims(versions, b);
    expect(m.notYet).toEqual([
      { id: "labelled", name: "Breakevens and gold", head: "history not backfilled yet", items: ["X starts Jan 4, 2010, expected Jan 2, 2003"] },
      { id: "bare_claim", name: "bare_claim", head: "waiting on the run", items: [] },
    ]);
    expect(m.offBoard.map((x) => x.id)).toEqual(["claims_up_2y_down"]);
    expect(missingClaims(versions, null)).toEqual({ notYet: [], offBoard: [] });
  });

  it("only a backfill reason is split; every other reason is shown whole, as given", () => {
    expect(splitReason("added 2024-12-02 is after the last stored close")).toEqual({ head: "added 2024-12-02 is after the last stored close", items: [] });
    expect(splitReason("history depth not checked: ValueError: bad spec; window 0")).toEqual({ head: "history depth not checked: ValueError: bad spec; window 0", items: [] });
    expect(splitReason("KeyError: 'DFII10'")).toEqual({ head: "KeyError: 'DFII10'", items: [] });
    expect(splitReason("history not backfilled yet: A starts 2010-01-04, expected 2003-01-02; B not stored, expected from 1996-01-01").items)
      .toEqual(["A starts Jan 4, 2010, expected Jan 2, 2003", "B not stored, expected from Jan 1, 1996"]);
  });
});
