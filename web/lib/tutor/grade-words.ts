/**
 * Every word the graded quiz shows (planner 17:52Z, 17:57Z and 18:00Z 12-09), in one table, pinned by a unit test.
 * No tallies and no total: each mark is shown on its own, with its stored reason.
 */
import type { MarkKey } from "./grade";

/** The marks in the order the page shows them (grade.ts MARK_KEYS, which the browser can't import; a test keeps them equal). */
export const MARK_ORDER: readonly MarkKey[] = ["mechanism", "direction", "evidence", "alternative", "calibration"];

export const MARK_NAMES: Readonly<Record<MarkKey, string>> = {
  mechanism: "How it worked",
  direction: "Which way",
  evidence: "Evidence",
  alternative: "Other explanations",
  calibration: "Confidence",
};

/** The word for a score of 0, 1 or 2. Confidence has its own words. */
export const SCORE_WORDS: Readonly<Record<MarkKey, readonly [string, string, string]>> = {
  mechanism: ["Missed", "Partly", "Got it"],
  direction: ["Missed", "Partly", "Got it"],
  evidence: ["Missed", "Partly", "Got it"],
  alternative: ["Missed", "Partly", "Got it"],
  calibration: ["Too far off", "Roughly right", "Well judged"],
};

export const GRADE_WORDS = {
  /** A null mark on a reasoning-only item, by what the quiz was about. */
  notGradedDay: "Not graded for this quiz: the app has no stored cause for this day.",
  notGradedView: "Not graded for this quiz: the app holds no verdict on your view.",
  answered: (confidence: number) => `You said you were ${confidence} out of 100 sure.`,
  /** Before the link to the day page, in the full and the reasoning-only case alike. */
  dayRecord: "What the app recorded for this day:",
  grading: "Grading your answer…",
  keep: "Keep this lesson",
  kept: "Kept. The tutor can recall it.",
  notKeepable: "Not kept: it contains a figure the app can't check.",
  cantKeep: "This lesson can't be kept.",
  retireView: "Retire this view",
  /** After a view's grade, while it is active: nothing to press to keep it (planner 19:43Z 12-09, e). */
  viewKept: "You keep this view unless you retire it. The tutor will ask you about it again in about a month.",
  /** An open quiz the answer route refused before storing anything: Skip still works. */
  recordChanged: "The app's record for this day changed, so this answer can't be graded.",
  recordChangedView: "This quiz can't be graded against what the app has stored. Skip it to carry on.",
  /** An answered quiz that can no longer be graded: no Grade it, no Skip, no Archive. */
  recordChangedAnswered:
    "The app's record for this day changed after you answered, so this answer can't be graded. Your answer is kept, and this conversation stays in your list.",
  recordChangedAnsweredView:
    "This answer can't be graded against what the app has stored. Your answer is kept, and this conversation stays in your list.",
  /** Where Archive is withheld because the quiz is answered and not yet graded. */
  gradeBeforeArchive: "Grade this quiz before archiving the conversation.",
  /** An answer stored but not graded (a cap, a failed request): the button to try again. */
  gradeIt: "Grade it",
  heading: "Your grade",
  lessonHeading: "The lesson",
  retiredView: "Retired. The tutor won't use this view again.",
  /** A graded view whose memory was deleted by hand: the conversation stays, with nothing to press. */
  goneView: "This view is no longer in your memory.",
  // Why there's no grade yet (planner 18:00Z: an unknown refusal is the generic line).
  cantGrade: "The tutor can't grade this right now. Try again later.",
  badGrade: "The grade didn't come back in a form the app can store. Try again.",
  declined: "The tutor declined to grade this answer.",
  notSaved: "The grade couldn't be saved. Try again.",
  tooLarge: "This answer is too long to grade.",
} as const;

/** The word for one mark's score: null when the mark wasn't graded for this quiz. */
export function scoreWord(key: MarkKey, score: number | null): string | null {
  return score === null ? null : (SCORE_WORDS[key][score] ?? null);
}
