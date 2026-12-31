import type { Reader } from "./auth";

/**
 * What a reader types or picks and the page only remembers: never sent, never stored, gone with a reload. Signing out
 * does not reload the page, so whatever remembers such a thing hands its own emptying in here, and all of it is emptied
 * by a Sign out button (components/SignOutButton.tsx) and again when the sign-in form is drawn, which also takes a
 * session that ended by itself: the next reader on the same tab finds none of it. A tab that stood open while the reader
 * changed in another is emptied, and loaded anew, once any page is drawn there for the new one (drawnFor, below).
 */
const emptyings = new Set<() => void>();

/** Called once, by the file that remembers, beside what it remembers. */
export function remembered(empty: () => void): void {
  emptyings.add(empty);
}

export function emptyPageMemory(): void {
  for (const empty of emptyings) empty();
}

/** Nobody is signed in: the sign-in form, and the synthetic copy. */
export const NOBODY = "nobody";

/** A reader as this memory tells them apart. A guest's address is never on a page (lib/auth.ts), so all guests are one. */
export const whose = (r: Reader | null): string => (r?.kind === "user" ? (r.email ?? "guest") : NOBODY);

let reader = NOBODY;

/**
 * Whom the page is drawn for. Not the reader before, on a page never loaded since: they signed out, or their session
 * ended, elsewhere. The header still names them and the browser keeps the pages drawn for them, for Back, so emptying is
 * not enough: the page is loaded anew. It can't go round: a load starts with no reader known. A sign-in or a sign-out
 * in this tab needs no load, because the server's answer to it has every page drawn again.
 */
export function drawnFor(who: string): void {
  const other = reader !== NOBODY && reader !== who;
  reader = who;
  if (!other) return;
  emptyPageMemory();
  window.location.reload();
}

/** A Sign out button was pressed in this tab. */
export function signedOut(): void {
  emptyPageMemory();
  reader = NOBODY;
}
