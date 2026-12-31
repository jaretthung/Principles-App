/** What the page is given of a release's other days (lib/same-release.ts, on the server only). */
export interface SameReleaseDay {
  /** The stored day the line opens. */
  date: string;
  href: string;
  /** The figure as printed; null where code reads none. */
  figure: string | null;
  /** "reported Feb 24, 2026", where that is not the day the line opens. */
  out: string | null;
}
export type SameRelease = { state: "ok"; of: "release" | "results"; days: SameReleaseDay[]; more: boolean } | { state: "unread" };
