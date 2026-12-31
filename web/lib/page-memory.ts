/**
 * What a reader types or picks and the page only remembers: never sent, never stored, gone with a reload. Signing out
 * does not reload the page, so whatever remembers such a thing hands its own emptying in here, and all of it is emptied
 * by a Sign out button (components/SignOutButton.tsx) and again when the sign-in form is drawn, which also takes a
 * session that ended by itself: the next reader on the same tab finds none of it.
 */
const emptyings = new Set<() => void>();

/** Called once, by the file that remembers, beside what it remembers. */
export function remembered(empty: () => void): void {
  emptyings.add(empty);
}

export function emptyPageMemory(): void {
  for (const empty of emptyings) empty();
}
