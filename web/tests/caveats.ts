/**
 * Every glossary entry with a `caveat` (how far its figure can be trusted), and the views that must show it without a
 * popover being opened: the planner's rule that such a caveat is never popover-only. The glossary unit test checks
 * that this table names exactly the entries that have one; tests/e2e/caveats.spec.ts checks each view.
 *
 * - `views`: shown unconditionally on these views, as the fixtures stand.
 * - `stored`: on these views a stored note (the board's or the version's) already says it, so the caveat is printed
 *   only where that note is missing, never beside it. The e2e checks the note is shown and the caveat is not; the unit
 *   tests (tests/unit/caveats.test.tsx) check the caveat takes the note's place when the note is missing.
 */
export type CaveatView = {
  /** A path on the fixtures server, or a full URL for one of the sample servers. */
  url: string;
  /** The region the caveat sits in. */
  scope: string;
  /** Open the card by its tile, as a reader would, before looking. */
  card?: string;
};

export type StoredView = CaveatView & { note: string };

export const CAVEATS: Readonly<Record<string, { views: readonly CaveatView[]; stored?: readonly StoredView[] }>> = {
  "no-detectable-link": { views: [{ url: "/industries#sens-title", scope: "sensitivities" }] },
  "tended-to": { views: [{ url: "/industries#sens-title", scope: "sensitivities" }] },
  r2: {
    views: [
      { url: "/industries#sens-title", scope: "sensitivities" },
      { url: "http://localhost:3115/industries?view=rel&window=60&driver=oil#driver-title", scope: "by-driver" },
    ],
  },
  ranges: {
    views: [{ url: "/principles", scope: "library-reading" }],
    stored: [{ url: "/principles?claim=cpi_hot_2y_up", scope: "claim-detail", note: "interval-note" }],
  },
  "p-value": { views: [], stored: [{ url: "/principles?claim=cpi_hot_2y_up", scope: "claim-detail", note: "multiple-testing" }] },
  surprise: { views: [], stored: [{ url: "/principles?claim=cpi_hot_2y_up", scope: "claim-detail", note: "version-note" }] },
  flag: { views: [{ url: "/days/2023-12-19", scope: "detail-panel", card: "#card-own-way-smh a.tile__link" }] },
};
