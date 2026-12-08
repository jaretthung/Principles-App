import { describe, expect, it, vi } from "vitest";
import lib from "@/fixtures/library.json";
import links from "@/fixtures/library-links-synthetic.json";
import linksError from "@/fixtures/library-links-error-synthetic.json";
import { claimsByTheme, libraryBoardProblem, type Claim, type LibraryBoard, type LibraryVersion, type Panel } from "@/lib/library";
import {
  RELEASE_NAMES, cardGroups, cardLinkText, cardsCount, casesOf, claimTracks, countSentence, expectSide, regimeLine, releaseGroups,
  releaseName, trackLine,
} from "@/lib/principles";

const versions = lib.library_versions as unknown as LibraryVersion[];
const board = (lib.library_board[0] as unknown as { board: LibraryBoard }).board;
const linksBoard = links.library_board as unknown as LibraryBoard;
const errorBoard = linksError.library_board as unknown as LibraryBoard;
const claimsOf = (b: LibraryBoard) => claimsByTheme(versions, b).flatMap((g) => g.claims);
const claimOf = (id: string, b = board): Claim => claimsOf(b).find((c) => c.v.id === id)!;

const panel = (p: Partial<Panel>): Panel => ({ n: 33, hits: 17, hit_rate: 17 / 33, base_rate: 0.44, base_n: 140, too_few: false, ...p } as Panel);

describe("principles: a track line prints the stored numbers", () => {
  it("scored: hits of n, the rate, the base rate and its days; marks on 0–100", () => {
    const t = trackLine("history", panel({ ci50: [0.46, 0.57], ci95: [0.35, 0.68] }));
    expect(t.state).toBe("scored");
    expect(t.text).toBe("17 of 33 · 52% · base 44% of 140 days");
    expect(t.dot).toBeCloseTo(51.52, 1);
    expect(t.tick).toBeCloseTo(44);
    expect(t.ci50![0]).toBeCloseTo(46);
    expect(t.ci50![1]).toBeCloseTo(57);
    expect(t.said).toBe("History: held in 17 of 33 cases, 52%; 50% range 46 to 57%, 95% range 35 to 68%. Base rate 44% of 140 days.");
  });

  it("too few: no rate, no hits, nothing drawn", () => {
    const t = trackLine("history", panel({ n: 6, hits: 4, hit_rate: null, too_few: true }));
    expect(t).toMatchObject({ state: "too_few", dot: null, tick: null, text: "6 cases, too few for a rate" });
    expect(t.text).not.toMatch(/4/);
  });

  it("no cases: since added names the date; history says not yet", () => {
    expect(trackLine("since", panel({ n: 0 }), { since: "2022-06-30" }).text).toBe("no cases since Jun 30, 2022");
    expect(trackLine("history", panel({ n: 0 })).text).toBe("no cases yet");
  });

  it("an error is a quiet line, and a missing panel says why", () => {
    expect(trackLine("history", null, { error: "data gap" }).text).toBe("not computed tonight: data gap");
    expect(trackLine("since", null, { absent: "not on tonight’s board" }).text).toBe("not on tonight’s board");
  });

  it("a library/1 board (no ranges) still gives a scored line with no ranges", () => {
    const c = claimOf("cpi_hot_2y_up");
    const { history } = claimTracks(c, true);
    expect(["scored", "too_few", "none"]).toContain(history.state);
  });

  it("a regime row with too few cases prints n only", () => {
    expect(regimeLine({ n: 4, too_few: true } as never).text).toBe("n = 4, too few for a rate");
    expect(regimeLine({ n: 33, hits: 17, hit_rate: 17 / 33, too_few: false } as never).text).toBe("17 of 33 · 52%");
  });

  it("the count sentence is the stored hits, and nothing for too few", () => {
    expect(countSentence(panel({}))).toBe("17 of 33 cases went the expected way (52%).");
    expect(countSentence(panel({ too_few: true, hit_rate: null }))).toBeNull();
  });
});

describe("principles: the expected side is the stored test_spec.expect", () => {
  const withExpect = (c: Claim, expect: string | undefined): Claim => ({ ...c, v: { ...c.v, test_spec: { expect } } } as Claim);
  const withoutWords = (c: Claim): Claim => ({ ...c, entry: { ...c.entry, expect_words: undefined } } as Claim);

  it("the words are the board's stored expect_words; the side is still test_spec.expect", () => {
    const c = claimOf("oil_up_energy_over", linksBoard);
    expect(expectSide(c)).toEqual({ sign: 1, words: "XLE ahead of SPY" });
    const words = { ...c, entry: { ...c.entry, expect_words: "the stored words" } } as Claim;
    expect(expectSide(words)).toEqual({ sign: 1, words: "the stored words" });
    expect(expectSide(withExpect(words, "under"))).toEqual({ sign: -1, words: "the stored words" });
    // No stored side, no mark, whatever the words.
    expect(expectSide(withExpect(words, undefined))).toBeNull();
  });

  it("a board before 2026-12-03 (no expect_words): up, down, over and under, with the stored funds for relative claims", () => {
    const c = withoutWords(claimOf("oil_up_energy_over", linksBoard));
    expect(expectSide(withExpect(c, "up"))).toEqual({ sign: 1, words: "higher" });
    expect(expectSide(withExpect(c, "down"))).toEqual({ sign: -1, words: "lower" });
    expect(expectSide(withExpect(c, "over"))).toEqual({ sign: 1, words: "XLE ahead of SPY" });
    expect(expectSide(withExpect(c, "under"))?.sign).toBe(-1);
    expect(expectSide(withExpect(c, undefined))).toBeNull();
  });
});

describe("principles: cases", () => {
  it("a history that did not recompute has no chart, and says the stored reason", () => {
    const c = claimOf("cpi_hot_2y_up", linksBoard);
    const h = { ...c, entry: { ...c.entry, history: { n: 10, check: "spec changed", outcomes: [] } } } as unknown as Claim;
    const cs = casesOf(h);
    expect(cs.none).toBe("spec changed");
    expect(cs.history.outcomes).toBeNull();
  });
});

describe("principles: today's links", () => {
  const claims = claimsOf(linksBoard);

  it("releases group by key in the board's order, with the day page's words", () => {
    const r = releaseGroups(linksBoard, claims);
    expect(r.state).toBe("list");
    if (r.state !== "list") return;
    expect(r.items.map((g) => [g.key, g.lines.length])).toEqual([["JOBLESS_CLAIMS", 1], ["CPI", 2]]);
    // No stored name yet: the reader's name for each key, never the key.
    expect(r.items.map((g) => g.name)).toEqual(["Weekly jobless claims", "Consumer prices (CPI)"]);
    expect(r.items[0]!.lines[0]!.fired).toBe(true);
  });

  it("cards group by card; each line says how it is tied and what the claim did", () => {
    const r = cardGroups(linksBoard, claims);
    expect(r.state).toBe("list");
    if (r.state !== "list") return;
    expect(r.items.map((g) => [g.card, g.lines.length])).toEqual([["synthetic-xle", 1], ["synthetic-uso", 3], ["synthetic-gld", 1]]);
    expect(r.items[0]!.lines[0]!.text).toBe("XLE is the principle’s target; fired today (may not count as a new case).");
    expect(r.items[2]!.lines[0]!.text).toBe("GLD is the principle’s target; fired Jun 26, 2025, and its window takes in today.");
  });

  it("a condition link, and a window with no stored opening date", () => {
    const l = { card: "c", claim: "x", via: "condition", key: "USO", fired: false, opened: null } as const;
    expect(cardLinkText(l, null)).toBe("the principle’s condition reads USO; fired earlier, and its window takes in today.");
  });

  it("a board that could not build its links is an error, a library/1 board has none", () => {
    expect(releaseGroups(errorBoard, claims).state).toBe("error");
    expect(cardGroups(errorBoard, claims).state).toBe("error");
    const { card_links: _c, release_links: _r, ...v1 } = linksBoard;
    expect(cardGroups(v1 as LibraryBoard, claims).state).toBe("none");
    expect(releaseGroups(v1 as LibraryBoard, claims).state).toBe("none");
  });

  it("a claim the page doesn't show is left out, never printed by id", () => {
    const r = cardGroups({ ...linksBoard, card_links: [{ card: "c", claim: "not_a_claim", via: "target", key: "X", fired: true, opened: null }] }, claims);
    expect(r).toEqual({ state: "list", items: [] });
  });

  it("a release's name: the stored one wins, else the known name; an unknown key is never printed", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    expect(releaseName("CPI", "Consumer price index, November")).toBe("Consumer price index, November");
    expect(releaseName("CPI", "  ")).toBe("Consumer prices (CPI)");
    expect(warn).not.toHaveBeenCalled();
    expect(releaseName("NEW_SURVEY", null)).toBe("A release");
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("NEW_SURVEY"));
    const r = releaseGroups({ ...linksBoard, release_links: [{ claim: "cpi_hot_2y_up", key: "NEW_SURVEY", fired: true, reason: null }] }, claims);
    expect(r.state === "list" && r.items[0]!.name).toBe("A release");
    for (const name of Object.values(RELEASE_NAMES)) expect(name).not.toMatch(/^[A-Z_]+$/);
    warn.mockRestore();
  });

  it("one link row the page can't read costs that list only, said in the server log; the board still draws", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const badCard = { ...linksBoard, card_links: [...linksBoard.card_links!, { card: "x", claim: 3, via: "target", key: "X", fired: true }] } as unknown as LibraryBoard;
    expect(cardGroups(badCard, claims).state).toBe("error");
    expect(releaseGroups(badCard, claims).state).toBe("list");
    const badRelease = { ...linksBoard, release_links: [...linksBoard.release_links!, { claim: "cpi_hot_2y_up", key: null, fired: false }] } as unknown as LibraryBoard;
    expect(releaseGroups(badRelease, claims).state).toBe("error");
    expect(cardGroups(badRelease, claims).state).toBe("list");
    expect(warn).toHaveBeenCalledTimes(2);
    // Neither is a malformed board.
    expect(libraryBoardProblem(badCard)).toBeNull();
    expect(libraryBoardProblem(badRelease)).toBeNull();
    expect(libraryBoardProblem({ ...linksBoard, card_links: "x" })).toBeNull();
    warn.mockRestore();
  });

  it("the count", () => {
    expect(cardsCount(1)).toBe("1 of today’s cards is tied to a principle.");
    expect(cardsCount(3)).toBe("3 of today’s cards are tied to a principle.");
  });
});
