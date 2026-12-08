import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import notes from "@/fixtures/library-notes-synthetic.json";
import lib from "@/fixtures/library.json";
import { stored } from "../stored";
import { ClaimDetail, WatchRow } from "@/components/Library";
import {
  claimsByTheme, noteOf, type BoardRow, type Claim, type LibraryBoard, type LibraryVersion, type WatchEntry,
} from "@/lib/library";

// The build session's notes case (fixtures/library-notes-synthetic.json): cpi_hot_2y_up's stored row keeps the
// wording frozen before its note was reworded, and the board carries library.toml's current one; claims_up_2y_down's
// board entry carries no note, so its stored one stands.
const versions = notes.library_versions as unknown as LibraryVersion[];
const row = notes.library_board[0] as unknown as BoardRow<LibraryBoard>;
const board = row.board;
const claimOf = (id: string): Claim => claimsByTheme(versions, board).flatMap((g) => g.claims).find((c) => c.v.id === id)!;
const versionOf = (id: string) => versions.find((v) => v.id === id)!;
const entryOf = (id: string) => board.entries.find((e) => e.id === id)!;

const BOARD_NOTE = stored(entryOf("cpi_hot_2y_up").note, "library_board cpi_hot_2y_up.note");
const FROZEN_NOTE = stored(versionOf("cpi_hot_2y_up").note, "library_versions cpi_hot_2y_up.note");
const CLAIMS_NOTE = stored(versionOf("claims_up_2y_down").note, "library_versions claims_up_2y_down.note");
const ASOF = board.asof;
const detail = (c: Claim) => renderToStaticMarkup(<ClaimDetail claim={c} board={board} asof={ASOF} briefDates={new Set()} showP={false} />);
const versionNote = (html: string) => [...html.matchAll(/data-testid="version-note">([^<]*)</g)].map((m) => m[1]!.replace(/&#x27;/g, "'"));

describe("library notes: tonight's board note over the stored one", () => {
  it("the fixture is the case it says: two different wordings for cpi_hot_2y_up, none on claims_up_2y_down's entry", () => {
    expect(BOARD_NOTE).not.toBe(FROZEN_NOTE);
    expect(stored(versionOf("cpi_hot_2y_up").history?.note, "cpi_hot_2y_up history.note")).toBe(FROZEN_NOTE);
    expect(entryOf("claims_up_2y_down")).not.toHaveProperty("note");
  });

  it("the board's note wins; the frozen stored wording is not printed", () => {
    const c = claimOf("cpi_hot_2y_up");
    expect(noteOf(c)).toBe(BOARD_NOTE);
    const html = detail(c);
    expect(versionNote(html)).toEqual([BOARD_NOTE]);
    expect(html).not.toContain(FROZEN_NOTE);
    // The note stands in for the generic surprise caveat, as the stored one did.
    expect(html).not.toContain('data-testid="surprise-caveat"');
  });

  it("an entry with no note: the stored note, once", () => {
    const c = claimOf("claims_up_2y_down");
    expect(noteOf(c)).toBe(CLAIMS_NOTE);
    expect(versionNote(detail(c))).toEqual([CLAIMS_NOTE]);
  });

  it("a board note that is null, empty, blank or not text falls back to the stored note", () => {
    const c = claimOf("cpi_hot_2y_up");
    for (const note of [null, "", "   ", 3, { text: "x" }]) {
      expect(noteOf({ ...c, entry: { ...c.entry!, note } as unknown as Claim["entry"] })).toBe(FROZEN_NOTE);
    }
    // No entry at all (tonight's board is missing): the stored note.
    expect(noteOf({ ...c, entry: null })).toBe(FROZEN_NOTE);
  });

  it("no stored row note: the frozen history's; none anywhere: no note at all", () => {
    const c = claimOf("claims_up_2y_down");
    const v = c.v;
    expect(noteOf({ ...c, v: { ...v, note: null } })).toBe(CLAIMS_NOTE);
    const none: Claim = { ...c, v: { ...v, note: null, history: v.history ? { ...v.history, note: null } : v.history } };
    expect(noteOf(none)).toBeNull();
    expect(detail(none)).not.toContain('data-testid="version-note"');
  });
});

describe("library notes: a watched principle's row", () => {
  const libVersions = lib.library_versions as unknown as LibraryVersion[];
  const libBoard = (lib.library_board[0] as unknown as BoardRow<LibraryBoard>).board;
  const watched = claimsByTheme(libVersions, libBoard).flatMap((g) => g.claims).find((c) => c.v.id === "stock_bond_corr")!;
  const e = watched.entry as WatchEntry;
  const bare: Claim = { ...watched, entry: { ...e, reading: { ...e.reading!, note: null } } as WatchEntry };
  const noteText = (c: Claim) => renderToStaticMarkup(<WatchRow claim={c} watchText={null} />).match(/data-testid="watch-note">([^<]*)</)?.[1];

  it("with no reading note, the board's note before the stored one", () => {
    const withBoard: Claim = { ...bare, entry: { ...(bare.entry as WatchEntry), note: "Board wording." }, v: { ...bare.v, note: "Stored wording." } };
    expect(noteText(withBoard)).toBe("Board wording.");
    const storedOnly: Claim = { ...bare, v: { ...bare.v, note: "Stored wording." } };
    expect(noteText(storedOnly)).toBe("Stored wording.");
  });
});
