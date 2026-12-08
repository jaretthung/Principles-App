import { withoutPopovers } from "./text";
import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import lib from "@/fixtures/library.json";
import { ClaimDetail } from "@/components/Library";
import { caveatOf } from "@/lib/glossary";
import { claimsByTheme, noteOf, type BoardRow, type Claim, type LibraryBoard, type LibraryVersion } from "@/lib/library";
import { CAVEATS } from "../caveats";

// Where a stored note already says how far a figure can be trusted, the page prints the note; where the note is
// missing, the glossary entry's caveat takes its place. Never both, never neither (tests/caveats.ts `stored`).

const versions = lib.library_versions as unknown as LibraryVersion[];
const board = (lib.library_board[0] as unknown as BoardRow<LibraryBoard>).board;
const ASOF = board.asof;
const text = (html: string) =>
  withoutPopovers(html).replace(/<[^>]+>/g, " ").replace(/&#x27;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, "&").replace(/\s+/g, " ");
const claimOf = (id: string): Claim => claimsByTheme(versions, board).flatMap((g) => g.claims).find((c) => c.v.id === id)!;
const render = (c: Claim, b: LibraryBoard) =>
  text(renderToStaticMarkup(<ClaimDetail claim={c} board={b} asof={ASOF} briefDates={new Set()} showP />));
const count = (t: string, s: string) => t.split(s).length - 1;

describe("a caveat takes a missing stored note's place, never sits beside it", () => {
  const c = claimOf("cpi_hot_2y_up");

  it("the fixture claim shows a p-value, ranges and a surprise reading, each with its stored note", () => {
    const t = render(c, board);
    expect(t).toMatch(/History: p = /);
    expect(t).toContain(board.multiple_testing_note!);
    expect(t).toContain(board.interval_note!);
    expect(t).toContain(noteOf(c)!);
    expect(t).toContain("Core CPI, m/m surprise");
    for (const id of ["p-value", "ranges", "surprise"]) expect(count(t, caveatOf(id)), id).toBe(0);
  });

  it("p is never shown bare: with no note on testing many principles, the p-value caveat is beside it, once", () => {
    const t = render(c, { ...board, multiple_testing_note: null } as LibraryBoard);
    expect(t).toMatch(/History: p = /);
    expect(count(t, caveatOf("p-value"))).toBe(1);
  });

  it("ranges drawn with no interval note: the ranges caveat, once", () => {
    const t = render(c, { ...board, interval_note: null } as LibraryBoard);
    expect(count(t, caveatOf("ranges"))).toBe(1);
  });

  it("a surprise reading with no note, stored or on the board: the surprise caveat, once; with a note, none", () => {
    const storedless: Claim = { ...c, v: { ...c.v, note: null, history: c.v.history ? { ...c.v.history, note: null } : null } };
    // Tonight's board note alone is a note: no caveat beside it.
    expect(count(render(storedless, board), caveatOf("surprise"))).toBe(0);
    const bare: Claim = { ...storedless, entry: { ...storedless.entry!, note: null } as Claim["entry"] };
    expect(count(render(bare, board), caveatOf("surprise"))).toBe(1);
    // A principle with no surprise reading gets no surprise caveat, note or not.
    const other = claimOf("oil_up_energy_over");
    expect(count(render(other, board), caveatOf("surprise"))).toBe(0);
  });

  it("the table's stored views are exactly these three", () => {
    expect(Object.entries(CAVEATS).filter(([, v]) => v.stored).map(([k]) => k).sort()).toEqual(["p-value", "ranges", "surprise"]);
  });
});
