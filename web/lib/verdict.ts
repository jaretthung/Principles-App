/** The words that frame a day against chance. Kept together so the panel, list and cards agree. */
import type { Verdict } from "./types";

export const VERDICT: Record<Verdict, { label: string; meaning: string; cardsTitle: string }> = {
  quiet: {
    label: "Quiet",
    meaning: "Within what chance alone produces. The cards below are this day’s rarest moves, not evidence that something happened.",
    cardsTitle: "This day’s rarest moves, within chance",
  },
  busy: {
    label: "Busy",
    meaning: "More flags than chance would produce, but not many more. Read the cards as leads.",
    cardsTitle: "The day’s flags, rarest first",
  },
  unusual: {
    label: "Unusual",
    meaning: "Far more flags than chance produces.",
    cardsTitle: "The day’s flags, rarest first",
  },
};

/** A day whose brief code wrote in the model's place: under its date, and in the list of days. */
export const WRITTEN_BY_CODE = "Brief written by code, without the model";
/** Any other day with a written brief, in the same two places when code wrote it by design. */
export const WRITTEN_CHECKED = "Written brief, checked against the numbers";

export const STATUS_TEXT: Record<string, string> = {
  stats_only: "Statistics only, no explanation yet",
  drafted: "Explanation drafted, not yet checked",
  validated: "Explanation checked against the numbers",
  rejected: "Explanation held back: it failed the number check",
};

/** "about 5", or "fewer than 1" for a tiny baseline. */
export function aboutExpected(expected: number): string {
  if (expected < 0.5) return "fewer than 1";
  return `about ${Math.round(expected).toLocaleString("en-US")}`;
}

/** The fold that holds every test: its own line, and the words that send a reader to it. */
export const seeAllTests = (tests: number) => `See all ${tests.toLocaleString("en-US")} tests, and the count by check`;
