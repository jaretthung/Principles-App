/**
 * Which principles each of the day's releases tested (library/2 `release_links`, analyst/schema/library_and_sectors.md):
 * {claim, key, fired, reason}, keyed by the release's event_key. `claim` is the library entry's id; the words shown
 * are that entry's version's statement, never the id. A board is kept for the latest day only.
 *
 *  - []                         looked, and the day's releases tested no principle: nothing is drawn;
 *  - null with release_links_error  could not look: one quiet line, "not available tonight", never the error;
 *  - a board for a later day     the day shown is older: one sentence saying the links are kept for the latest day.
 */
import type { BoardRow, LibraryBoard, LibraryVersion } from "./library";
export { SIDES_RELEASE } from "./library";
import { capFirst } from "./events";

export interface ReleaseLink { claim: string; key: string; fired: boolean; reason: string | null; sides_differ?: boolean | null }

export interface PrincipleLine {
  claim: string;
  /** The statement as the library words it. */
  statement: string;
  fired: boolean;
  /** "Fired (may not count as a new case)" in the board's words, or "Not fired: <the analyst's reason>". */
  result: string;
  /** Today's figure and the stored history fall on different sides of the principle's threshold (only when the board says so). */
  sides: boolean;
}

export type ReleaseLinksView =
  /** `sizeText`: the board's today_size_text, only when a line says today's figure decided; printed once in each such release's gate. */
  | { state: "links"; byKey: Map<string, PrincipleLine[]>; sizeText: string | null }
  | { state: "error" }
  | { state: "older" }
  | { state: "none" };

export const LINKS_ERROR_TEXT = "Principles tested: not available tonight.";
export const LINKS_OLDER_TEXT = "Which principles a release tested is kept for the latest day only (see Principles).";

export const isLink = (l: unknown): l is ReleaseLink => !!l && typeof l === "object"
  && typeof (l as ReleaseLink).claim === "string" && typeof (l as ReleaseLink).key === "string" && typeof (l as ReleaseLink).fired === "boolean";

/** The entry's statement: the version on tonight's board, else the claim's current version, else a missing claim's own. */
function statementOf(claim: string, board: LibraryBoard & { missing?: { id: string; statement?: string | null }[] | null }, versions: LibraryVersion[]): string | null {
  const entry = board.entries.find((e) => e.id === claim) as { version?: number } | undefined;
  const v = (entry && typeof entry.version === "number" ? versions.find((x) => x.id === claim && x.version === entry.version) : undefined)
    ?? versions.find((x) => x.id === claim && x.superseded_by == null);
  const s = v?.statement ?? board.missing?.find((m) => m.id === claim)?.statement ?? null;
  return s ? s.replace(/^Claim:\s*/i, "").trim() : null;
}

/** One link in words: the board's own "fired" wording (as /principles prints it), or "not fired" with the reason. */
export function linkResult(l: ReleaseLink, triggeredNote: string | null | undefined): string {
  if (l.fired) return capFirst((triggeredNote ?? "").trim() || "fired");
  return l.reason?.trim() ? `Not fired: ${l.reason.trim().replace(/\.$/, "")}` : "Not fired";
}

/**
 * The view for `date`, from tonight's board (or null when there is none, or it could not be read) and the library's
 * versions. `readFailed` with the day being the latest says "not available tonight", as a board's own error does.
 */
export function releaseLinksView(
  date: string, row: BoardRow<LibraryBoard> | null, versions: LibraryVersion[], readFailed = false, latest = false,
): ReleaseLinksView {
  if (!row) return readFailed && latest ? { state: "error" } : { state: "none" };
  if (row.date !== date) return date < row.date ? { state: "older" } : { state: "none" };
  const board = row.board as LibraryBoard & { release_links?: unknown; release_links_error?: unknown };
  // library/1 boards have no links at all: nothing to say.
  if (!("release_links" in board)) return { state: "none" };
  if (!Array.isArray(board.release_links)) return { state: "error" };
  // One bad row costs this list, never the board: "not available tonight", said in the server log.
  if (!board.release_links.every(isLink)) {
    console.warn(`[release_links] ${date}: a row without a claim, key or fired flag; shown as not available`);
    return { state: "error" };
  }
  const byKey = new Map<string, PrincipleLine[]>();
  for (const l of board.release_links as ReleaseLink[]) {
    const statement = statementOf(l.claim, board, versions);
    // A claim the library can't word is left out, said only in the server log: a raw id is never shown.
    if (!statement) { console.warn(`[release_links] ${date}: no statement for ${l.claim}; left out`); continue; }
    const list = byKey.get(l.key) ?? [];
    list.push({ claim: l.claim, statement, fired: l.fired, result: linkResult(l, board.triggered_note), sides: l.sides_differ === true });
    byKey.set(l.key, list);
  }
  const sides = [...byKey.values()].some((lines) => lines.some((x) => x.sides));
  const text = typeof board.today_size_text === "string" ? board.today_size_text.trim() : "";
  return { state: "links", byKey, sizeText: sides && text ? text : null };
}

/** "2 principles tested by this release": the count, as a fact, while practice mode holds the lines back. */
export const testedCount = (n: number) => `${n} ${n === 1 ? "principle" : "principles"} tested by this release.`;
