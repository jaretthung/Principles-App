import { withoutPopovers } from "./text";
import { stored } from "../stored";
import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import lib from "@/fixtures/library.json";
import linksFixture from "@/fixtures/library-links-synthetic.json";
import packs from "@/fixtures/briefs.json";
import { mediumDate } from "@/lib/format";
import { ClaimDetail, ThemeTable, TodayBlock, WatchRow } from "@/components/Library";
import {
  claimText, claimsByTheme, firing, libraryBoardProblem, libraryView, missingClaims, splitReason, versionOk, moveText, panelView, pickBoard, revisedText, triggerResult,
  type BoardRow, type Claim, type ForwardEntry, type LibraryBoard, type LibraryVersion, type Panel, type WatchEntry,
} from "@/lib/library";

const versions = lib.library_versions as unknown as LibraryVersion[];
const row = lib.library_board[0] as unknown as BoardRow<LibraryBoard>;
const board = row.board;
const ASOF = board.asof;
const text = (html: string) =>
  withoutPopovers(html).replace(/<[^>]+>/g, " ").replace(/&#x27;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, "&").replace(/\s+/g, " ");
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
  it("groups current claims by theme in the order the board first lists them, labels from the board; nothing sorted", () => {
    const groups = claimsByTheme(versions, board);
    const order: string[] = [];
    for (const e of board.entries) if (e.theme?.id && !order.includes(e.theme.id)) order.push(e.theme.id);
    expect(groups.map((g) => g.theme.id)).toEqual(order);
    expect(order).toEqual(["inflation", "rates_policy", "equity_leadership", "dollar_commodities", "credit", "volatility"]);
    // Claims within a theme in board order.
    for (const g of groups) {
      const ids = board.entries.filter((e) => e.theme?.id === g.theme.id).map((e) => e.id).filter((id) => g.claims.some((c) => c.v.id === id));
      expect(g.claims.map((c) => c.v.id)).toEqual(ids);
    }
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

  it("every statement leads with Principle:, once, an older stored \"Claim:\" replaced", () => {
    expect(claimText({ statement: "Oil up, airlines down." })).toBe("Principle: Oil up, airlines down.");
    expect(claimText({ statement: "Claim: Oil up." })).toBe("Principle: Oil up.");
    // After the prefix, the stored statement byte for byte; without it, the stored text whole and unchanged.
    const odd = "Oil  up ≥2%,\u00a0'claims' & “jobless claims” — Claim: no.";
    expect(claimText({ statement: `Claim: ${odd}` })).toBe(`Principle: ${odd}`);
    for (const t of [odd, "claim: lower case stays.", " Claim: a leading space stays.", "Claims are tested here.", "Claim:no space stays."]) {
      expect(claimText({ statement: t })).toBe(`Principle: ${t}`);
    }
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
    const html = text(renderToStaticMarkup(<TodayBlock claims={[{ ...c, entry: done }]} board={board} briefDates={new Set()} />));
    // Fired and scored at this close: listed once, under fired, with its result.
    expect(html).toContain("Fired (may not count as a new case)");
    expect(html).toContain("Went the expected way (−1.2 bp).");
    expect(html).not.toContain("Waiting for data");
    const due = text(renderToStaticMarkup(
      <TodayBlock claims={[{ ...c, entry: { ...done, triggered_today: false } }]} board={board} briefDates={new Set()} />));
    expect(due).toContain("Due at this close");
    expect(due).toContain("Went the expected way (−1.2 bp).");
  });

  it("only an outcome waits in practice mode; a result that isn't one never does", () => {
    const c = claimOf("claims_up_2y_down");
    const e = c.entry as ForwardEntry;
    const at = (hit: boolean | null, reason: string | null) => renderToStaticMarkup(
      <TodayBlock board={board} briefDates={new Set()} claims={[{ ...c, entry: {
        ...e, open: [], last5: [{ date: ASOF, closes: ASOF, panel: "since_added", state: "scored", move: hit === null ? null : -1.2, hit, reason } as never],
      } }]} />);
    for (const hit of [true, false]) {
      expect(at(hit, null)).toMatch(new RegExp(`data-why-answer="">${hit ? "Went the expected way" : "Did not"} \\(`));
      expect(at(hit, null)).toContain("Due at this close.");
    }
    const none = at(null, "no value stored");
    expect(text(none)).toContain("Not scored: no value stored.");
    expect(none).not.toContain("data-why-answer");
  });

  it("the block at the top: each claim once, under the first kind it belongs to; no result for the waiting one", () => {
    const claims = claimsByTheme(versions, board).flatMap((g) => g.claims);
    const html = renderToStaticMarkup(<TodayBlock claims={claims} board={board} briefDates={new Set()} />);
    expect(html).toContain('data-testid="today-fired"');
    // claims_up_2y_down fired and waits for DGS2: one line, under fired.
    expect(html).not.toContain('data-testid="today-waiting"');
    expect(html.match(/data-claim="claims_up_2y_down"/g)).toHaveLength(1);
    expect(html).toContain('data-testid="today-open"');
    expect(html).not.toContain('data-testid="today-due"');
    // library.json looked and found no links ([]): nothing is drawn for them.
    expect(html).not.toMatch(/today-releases|today-cards/);
    const t = text(html);
    expect(t).toContain("Fired (may not count as a new case)");
    expect(t).toContain("Waiting: DGS2 for 2024-12-03 not published yet.");
    expect(t).not.toMatch(/Went the expected way|Did not \(/);
  });

  it("the row says what the board says of it: the evidence label, fired today", () => {
    const row = (c: Claim, asof: string | null = ASOF) => text(renderToStaticMarkup(<ThemeTable id="t" label="T" claims={[c]} asof={asof} />));
    const t = row(claimOf("claims_up_2y_down"));
    expect(t).toContain("long history, tested since added; Fired today");
    expect(t).toContain("Principle: ");
    expect(t).toContain("History 76 of 159 · 48% · base 48% of 639 days");
    expect(row(claimOf("copper_gold_up_10y_up"))).not.toContain("Fired today");
  });

  it("no combined number anywhere, and no p on the index: each sample stands alone", () => {
    for (const c of claimsByTheme(versions, board).flatMap((g) => g.claims)) {
      const html = renderToStaticMarkup(<ThemeTable id="t" label="T" claims={[c]} asof={ASOF} />);
      expect(html).not.toMatch(/combined|overall|in total|all cases|p = /i);
    }
  });
});

describe("library: the claim in full", () => {
  it("links a past firing to its day only when that brief exists", () => {
    const c = claimOf("claims_up_2y_down");
    const html = renderToStaticMarkup(
      <ClaimDetail claim={c} board={board} asof={ASOF} briefDates={new Set(["2024-11-07"])} showP />,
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
    const markup = renderToStaticMarkup(<ClaimDetail claim={c} board={b} asof={ASOF} briefDates={new Set()} showP />);
    // In practice mode they wait with the record: each prints how often that version held.
    expect(/<section[^>]*data-testid="claim-older"[^>]*>/.exec(markup)?.[0]).toContain('data-why-with="record"');
    const html = text(markup);
    expect(html).toContain("Revised 1 time");
    expect(html).toContain("Earlier versions");
    expect(html).toContain("Version 1, added");
    expect(html).toContain("Principle: Jobless claims up, 2-year yield down.");
  });

  it("stored case lists that are empty say so, and draw no chart", () => {
    const e = board.entries.find((x) => x.id === "claims_up_2y_down")! as ForwardEntry;
    const empty = { n: 0, outcomes: [] } as unknown as Panel;
    const b = { ...board, entries: [{ ...e, history: empty, since_added: { ...e.since_added, n: 0, outcomes: [] } as Panel }] };
    const c = claimsByTheme(versions, b).flatMap((g) => g.claims).find((x) => x.v.id === "claims_up_2y_down")!;
    const html = renderToStaticMarkup(<ClaimDetail claim={c} board={b} asof={ASOF} briefDates={new Set()} showP={false} />);
    expect(text(html)).toContain("No cases yet.");
    expect(html).not.toContain('data-testid="cases-chart"');
  });

  describe("the case table", () => {
    type Case = { date: string; closes: string; move: number | null; hit: boolean | null };
    const cpi = board.entries.find((x) => x.id === "cpi_hot_2y_up")! as ForwardEntry;
    const drawn = (history: Case[] | null, since: Case[]) => {
      const e = history === null ? cpi : {
        ...cpi, history: { ...cpi.history, outcomes: history, quantiles: null }, since_added: { ...cpi.since_added, outcomes: since },
      };
      const b = { ...board, entries: [e] } as unknown as LibraryBoard;
      const c = claimsByTheme(versions, b).flatMap((g) => g.claims).find((x) => x.v.id === cpi.id)!;
      return renderToStaticMarkup(<ClaimDetail claim={c} board={b} asof={ASOF} briefDates={new Set()} showP={false} />);
    };
    const rows = (html: string) => [...html.matchAll(/<tr data-held="(\w+)"><th scope="row">([^<]+)<\/th><td>([^<]+)<\/td><td class="n">[^<]*<\/td><td>([^<]+)<\/td>/g)].map((m) => m.slice(1));
    const one = (date: string, hit: boolean | null): Case => ({ date, closes: date, move: hit === null ? null : 1, hit });

    it("every stored case once, newest first, each marked with its own stored result", () => {
      const stored = [...(cpi.history!.outcomes ?? []), ...(cpi.since_added!.outcomes ?? [])];
      const got = rows(drawn(null, []));
      const newest = [...stored].sort((a, b) => b.date.localeCompare(a.date));
      expect(got.map((r) => r[1])).toEqual(newest.map((o) => mediumDate(o.date)));
      expect(got.map((r) => r[0])).toEqual(newest.map((o) => (o.hit ? "yes" : "no")));
      expect(got[0]![2]).toBe("Since added");
      expect(got.at(-1)![2]).toBe("History");
    });

    it("stored out of order it is still newest first; a case that is not scored is neither kind", () => {
      const html = drawn([one("2015-01-02", true), one("2020-01-02", null)], [one("2023-01-03", false), one("2024-01-02", true)]);
      expect(rows(html)).toEqual([
        ["yes", "Jan 2, 2024", "Since added", "yes"], ["no", "Jan 3, 2023", "Since added", "no"],
        ["none", "Jan 2, 2020", "History", "not scored"], ["yes", "Jan 2, 2015", "History", "yes"],
      ]);
      expect(html).not.toContain("cases-show-none");
    });

    it("three choices, All chosen, and no count beside them", () => {
      const html = drawn(null, []);
      const show = html.match(/<fieldset[^>]*data-testid="cases-show">.*?<\/fieldset>/)![0];
      expect(show.replace(/<[^>]+>/g, "|").split("|").filter(Boolean)).toEqual(["Show", "All", "Went the expected way", "Did not"]);
      expect(show.match(/<input[^>]*>/g)!.map((i) => [/value="(\w+)"/.exec(i)![1], /checked/.test(i)])).toEqual([["all", true], ["yes", false], ["no", false]]);
      expect(show).not.toContain("data-empty");
    });

    it("a kind with no case here says so in words", () => {
      const only = (hit: boolean) => drawn([one("2015-01-02", hit)], []);
      expect(only(true)).toContain('data-none="no" data-testid="cases-show-none">No scored case listed here went any other way.</p>');
      expect(only(false)).toContain('data-none="yes" data-testid="cases-show-none">No scored case listed here went the expected way.</p>');
      expect(only(true).match(/data-empty=""/g)).toHaveLength(1);
      // A move with no stored result: neither kind, and both sentences are true.
      expect(drawn([{ ...one("2015-01-02", null), move: 1 }], []).match(/cases-show-none/g)).toHaveLength(2);
    });

    it("when it fails comes straight after the cases, before the conditions", () => {
      const heads = [...drawn(null, []).matchAll(/<h3[^>]*>([^<]+)<\/h3>/g)].map((m) => m[1]);
      expect(heads.slice(2, 5)).toEqual(["The cases", "When it fails", "By market conditions"]);
    });
  });

  it("the first label on the page links to what the labels mean; no other row does", () => {
    const claims = claimsByTheme(versions, board).flatMap((g) => g.claims);
    const html = renderToStaticMarkup(<ThemeTable id="t" label="T" claims={claims} asof={ASOF} labelsLink />);
    expect(html.match(/data-testid="labels-link"/g)).toHaveLength(1);
    expect(html).toContain('href="#what-the-labels-mean"');
    expect(text(html)).toContain("(what the labels mean)");
    expect(renderToStaticMarkup(<ThemeTable id="t" label="T" claims={claims} asof={ASOF} />)).not.toContain("labels-link");
  });

  it("one bad card link row: the cards say not available, the releases and the rest still draw", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const lb = (linksFixture as unknown as { library_board: LibraryBoard }).library_board;
    const b = { ...lb, card_links: [...lb.card_links!, { card: "", claim: "oil_up_energy_over", via: "target", key: "XLE", fired: true, opened: null }] };
    const claims = claimsByTheme(versions, b).flatMap((g) => g.claims);
    const html = renderToStaticMarkup(<TodayBlock claims={claims} board={b} briefDates={new Set()} />);
    expect(html).toContain('data-testid="today-cards-error"');
    expect(html).not.toContain('data-testid="today-card"');
    expect(html).toContain('data-testid="today-release"');
    expect(html).toContain('data-testid="today-fired"');
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });

  it("without tonight's board the frozen history still shows, and says the board is missing", () => {
    const c = claimsByTheme(versions, null).flatMap((g) => g.claims).find((x) => x.v.id === "claims_up_2y_down")!;
    const t = text(renderToStaticMarkup(<ThemeTable id="t" label="T" claims={[c]} asof={null} />));
    expect(t).toContain("History 76 of 159 · 48% · base 48% of 639 days");
    expect(t).toContain("Since added tonight’s board isn’t available");
  });

  it("a watched claim shows its reading, never a hit rate", () => {
    const c = claimOf("stock_bond_corr");
    const t = text(renderToStaticMarkup(<WatchRow claim={c} watchText={board.evidence_rubric!.watch_text!} />));
    expect(t).toContain("Principle: ");
    expect(t).not.toMatch(/went the expected way|Base rate/);
    // library/2: the rubric's words for a watched entry.
    expect(t).toContain("Watched, not scored: no forward test is defined for this entry.");
  });
});

describe("library: claims not on tonight's board", () => {
  it("the fixture's claim with no version row is not scored yet, in the board's words, under its theme", () => {
    const m = missingClaims(versions, board);
    expect(versions.some((v) => v.id === "real_yields_up_gold_down")).toBe(false);
    expect(m.map((g) => g.theme)).toEqual([{ id: "rates_policy", label: "Rates and the Fed" }]);
    expect(m[0]!.claims).toHaveLength(1);
    const n = m[0]!.claims[0]!;
    expect(n.name).toBe("Principle: After a sharp rise in real yields, gold falls over the following month.");
    expect(n.head).toBe("history not backfilled yet");
    expect(n.items).toHaveLength(10);
    expect(n.items[0]).toBe("DFII10 starts Jan 4, 2010, expected Jan 2, 2003");
    expect(n.items).toContain("DFEDTAR not stored, expected from Jan 1, 1996");
    // Its board entry has no version, so it is not a scored claim anywhere.
    expect(libraryView(versions, board).all.some((c) => c.v.id === "real_yields_up_gold_down")).toBe(false);
  });

  it("a name from the statement, else the version's, else the label, else the id; each id once", () => {
    const b = {
      ...board,
      missing: [
        { id: "labelled", reason: "history not backfilled yet: X starts 2010-01-04, expected 2003-01-02", label: "Breakevens and gold" },
        { id: "bare_claim", reason: "waiting on the run." },
        { id: "claims_up_2y_down", reason: "history not frozen yet" },
        { id: "claims_up_2y_down", reason: "history not frozen yet" },
      ],
    };
    const m = missingClaims(versions, b);
    expect(m.map((g) => g.theme.label)).toEqual(["Rates and the Fed", "Other principles"]);
    // A theme the board lists comes first; one it doesn't, after.
    expect(m[0]!.claims).toEqual([
      { id: "claims_up_2y_down", name: claimText(versions.find((v) => v.id === "claims_up_2y_down")!), head: "history not frozen yet", items: [] },
    ]);
    expect(m[1]!.claims).toEqual([
      { id: "labelled", name: "Breakevens and gold", head: "history not backfilled yet", items: ["X starts Jan 4, 2010, expected Jan 2, 2003"] },
      { id: "bare_claim", name: "bare_claim", head: "waiting on the run", items: [] },
    ]);
    // A claim on the missing list is never also a scorecard.
    expect(libraryView(versions, b).all.some((c) => c.v.id === "claims_up_2y_down")).toBe(false);
    expect(missingClaims(versions, null)).toEqual([]);
  });

  it("tonight's first real board: 22 forward claims refused, 3 readings; each drawn exactly once, no p note", () => {
    // What the analyst emits tonight: every id in entries with its numeric version; the 22 forward ones also in
    // missing (history not frozen yet, since-added n = 0), one of them still listed as fired and due; the
    // tracker and slow claims carry their readings and have version rows (history null).
    const watchedIds = ["stock_bond_corr", "curve_inversion_recession", "sahm_rule"];
    const fwd = board.entries.filter((e) => e.kind === "forward");
    const first: LibraryBoard = {
      ...board,
      triggered: ["claims_up_2y_down"], due: ["claims_up_2y_down"],
      entries: board.entries.map((e) =>
        e.kind === "forward"
          ? { ...e, since_added: { ...(e as ForwardEntry).since_added, n: 0, hits: 0, rate: null, p: null, error: null } }
          : e),
      missing: fwd.map((e) => ({
        id: e.id, statement: versions.find((v) => v.id === e.id)?.statement ?? e.id, theme: e.theme?.id,
        target_label: e.target_label, reason: "history not frozen yet",
      })),
    } as unknown as LibraryBoard;
    expect(first.entries).toHaveLength(25);
    expect(first.entries.every((e) => typeof e.version === "number")).toBe(true);
    expect(first.missing).toHaveLength(22);
    expect(first.entries.find((e) => e.id === "claims_up_2y_down")).toMatchObject({ triggered_today: true });
    expect(libraryBoardProblem(first)).toBeNull();

    const onlyWatched = versions.filter((v) => watchedIds.includes(v.id)).map((v) => ({ ...v, history: null }));
    for (const vs of [onlyWatched, versions]) {
      const view = libraryView(vs, first);
      const drawn = [...view.all.map((c) => c.v.id), ...view.notYet.flatMap((g) => g.claims.map((c) => c.id))];
      expect(drawn.sort()).toEqual(board.entries.map((e) => e.id).sort());
      expect(new Set(drawn).size).toBe(25);
      expect(view.scored).toEqual([]);
      // The board's multiple-testing note counts claims with no scorecard tonight: neither it nor any p shows.
      expect(view.showP).toBe(false);
      expect(view.watched.map((c) => c.v.id).sort()).toEqual([...watchedIds].sort());
      expect(view.watched.every((c) => c.entry !== null)).toBe(true);
      // Theme groups carry the board's labels, every claim says why it isn't scored, in the board's words.
      expect(view.notYet.map((g) => g.theme.label)).toEqual(
        ["Inflation", "Rates and the Fed", "Equity leadership", "Dollar and commodities", "Credit", "Volatility"]);
      for (const n of view.notYet.flatMap((g) => g.claims)) {
        expect(n.name).toMatch(/^Principle: /);
        expect(n).toMatchObject({ head: "history not frozen yet", items: [] });
      }
      // A claim the board lists as fired and due, but missing, is not in tonight's block.
      const t = text(renderToStaticMarkup(<TodayBlock board={first} claims={view.all} briefDates={new Set()} />));
      for (const m of first.missing!) expect(t).not.toContain(m.statement!.slice(0, 40));
      expect(t).not.toMatch(/0 of 0|went the expected way|p = /);
    }
    // The fixture's own board, with scorecards, keeps its note and p-values.
    expect(libraryView(versions, board).showP).toBe(true);
  });

  it("only a backfill reason is split; every other reason is shown whole, as given", () => {
    expect(splitReason("added 2024-12-02 is after the last stored close")).toEqual({ head: "added 2024-12-02 is after the last stored close", items: [] });
    expect(splitReason("history depth not checked: ValueError: bad spec; window 0")).toEqual({ head: "history depth not checked: ValueError: bad spec; window 0", items: [] });
    expect(splitReason("KeyError: 'DFII10'")).toEqual({ head: "KeyError: 'DFII10'", items: [] });
    expect(splitReason("history not backfilled yet: A starts 2010-01-04, expected 2003-01-02; B not stored, expected from 1996-01-01").items)
      .toEqual(["A starts Jan 4, 2010, expected Jan 2, 2003", "B not stored, expected from Jan 1, 1996"]);
    // The analyst's further item forms: two dates, or a bare year, read as written.
    expect(splitReason(
      "history not backfilled yet: SAHM last value 2024-11-01, expected within 5 sessions of added 2024-12-03; "
      + "ICSA first prints end 2023-06-30, expected within 10 days of added 2024-12-03; PAYEMS first prints in 2009: 4, expected at least 12",
    ).items).toEqual([
      "SAHM last value Nov 1, 2024, expected within 5 sessions of added Dec 3, 2024",
      "ICSA first prints end Jun 30, 2023, expected within 10 days of added Dec 3, 2024",
      "PAYEMS first prints in 2009: 4, expected at least 12",
    ]);
  });
});

describe("library: reviewer's fixes", () => {
  const all = () => claimsByTheme(versions, board).flatMap((g) => g.claims);

  it("p only in the detail, beside the multiple-testing note; none without it", () => {
    const scored = all().filter((c) => (c.v.history?.n ?? 0) >= 20 && typeof c.v.history?.p_value_vs_base === "number");
    expect(scored.length).toBeGreaterThan(5);
    for (const c of scored) {
      const html = renderToStaticMarkup(<ClaimDetail claim={c} board={board} asof={ASOF} briefDates={new Set()} showP />);
      const note = html.match(/data-testid="multiple-testing"[^>]*>([\s\S]*?)<\/p>/)![1]!;
      expect(text(note)).toContain(stored(board.multiple_testing_note, "multiple_testing_note"));
      expect(text(note)).toMatch(/History: p = /);
      // Exactly once, and only there.
      expect(html.match(/p = /g)!.length).toBe(text(note).match(/p = /g)!.length);
    }
    // Versions present, no board: no note, so no p-value in the rows or the panel.
    const bare = claimsByTheme(versions, null).flatMap((g) => g.claims);
    for (const c of bare) {
      expect(renderToStaticMarkup(<ThemeTable id="t" label="T" claims={[c]} asof={null} />)).not.toMatch(/p = |p_value/);
      expect(renderToStaticMarkup(<ClaimDetail claim={c} board={null} asof={null} briefDates={new Set()} showP={false} />)).not.toMatch(/p = /);
    }
  });

  it("each sample's unscored dates sit under its own label, never one list", () => {
    const c = claimOf("claims_up_2y_down");
    const both: Claim = { ...c, v: { ...c.v, history: { ...c.v.history!, unscored: [{ date: "2015-03-05", reason: "DGS2 has no value" }] } } };
    const html = renderToStaticMarkup(<ClaimDetail claim={both} board={board} asof={ASOF} briefDates={new Set()} showP />);
    const hist = html.match(/data-testid="unscored-history"[^>]*>([^<]*)</)![1]!;
    const since = html.match(/data-testid="unscored-since"[^>]*>([^<]*)</)![1]!;
    expect(hist).toContain("Mar 5, 2015");
    expect(hist).not.toContain("2024");
    expect(since).toContain("Dec 3, 2024");
    expect(since).not.toContain("2015");
    // In the list, no unscored lines at all.
    expect(renderToStaticMarkup(<ThemeTable id="t" label="T" claims={[both]} asof={ASOF} />)).not.toContain("unscored");
  });

  it("an empty firing note falls back to the plain word, never a crash", () => {
    const html = text(renderToStaticMarkup(<TodayBlock claims={all()} board={{ ...board, triggered_note: "" }} briefDates={new Set()} />));
    expect(html).toContain("Fired ");
  });

  it("a malformed board is found, not drawn", () => {
    expect(libraryBoardProblem(board)).toBeNull();
    expect(libraryBoardProblem(null)).toBe("board is not an object");
    expect(libraryBoardProblem({ ...board, entries: {} })).toBe("entries is not an array");
    expect(libraryBoardProblem({ ...board, asof: "" })).toBe("asof missing");
    expect(libraryBoardProblem({ ...board, triggered_note: 3 })).toBe("triggered_note is not text");
    expect(libraryBoardProblem({ ...board, entries: [{ id: "x", version: "1" }] })).toMatch(/entries\[0\] has no id or a bad version/);
    // An entry not frozen yet has no version.
    expect(libraryBoardProblem({ ...board, entries: [{ id: "x", version: null }] })).toBeNull();
    expect(libraryBoardProblem({ ...board, entries: [{ id: "x", version: 1, last5: [{ date: "2024-01-02" }] }] })).toMatch(/without a date or state/);
    expect(libraryBoardProblem({ ...board, missing: [{ id: "x" }] })).toMatch(/missing\[0\]/);
    expect(versionOk(versions[0])).toBe(true);
    expect(versionOk({ ...versions[0], statement: "" })).toBe(false);
    expect(versionOk({ id: "x" })).toBe(false);
  });

  it("a reading prints the unit it carries, and none when it carries none", () => {
    const c = claimOf("stock_bond_corr");
    const e = c.entry as WatchEntry;
    // The fixture's reading prints whatever unit the analyst gives it, if any (a correlation has none).
    const own = text(renderToStaticMarkup(<WatchRow claim={c} watchText={null} />));
    const u = e.reading!.units?.trim();
    expect(own).toContain(u ? `−0.57${u === "%" ? "%" : ` ${u}`} the 60-session` : "−0.57 the 60-session");
    const none: Claim = { ...c, entry: { ...e, reading: { ...e.reading!, units: null, with: { ...e.reading!.with!, units: null } } } };
    const plain = text(renderToStaticMarkup(<WatchRow claim={none} watchText={null} />));
    expect(plain).toContain("−0.57 the 60-session");
    expect(plain).toContain("1.81 macro:T10YIE");
    const withUnits: Claim = { ...c, entry: { ...e, reading: { ...e.reading!, units: "corr", with: { ...e.reading!.with!, units: "%" } } } };
    const t = text(renderToStaticMarkup(<WatchRow claim={withUnits} watchText={null} />));
    expect(t).toContain("−0.57 corr");
    expect(t).toContain("1.81%");
  });
});
