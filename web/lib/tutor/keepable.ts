import { numberTokens, NumberTokenError } from "@/lib/number-tokens";

/**
 * Whether a graded lesson may be offered as a note to keep. A kept note must hold for any day, so a lesson with a
 * figure in it is never keepable. Two checks, and a lesson must pass both (planner 14:51Z 12-10):
 * - the shared figure detector (lib/number-tokens.ts, the analyst's numbers.py) finds no number token in it; and
 * - the list below finds nothing: no digit, no "%", no percent or basis point, and no number word.
 * The list stays because the detector reads less than it: a bare year ("in 2026"), a clock time ("8:30"), a digit
 * after a letter ("Q3") and a lone "%" give no token. The detector adds digits of any script ("\u0663" is three).
 * Where the detector refuses a text outright (NumberTokenError), the lesson is not keepable. "One" is left off the
 * list (planner 18:04Z 12-09): it is an ordinary pronoun, and a figure using it still needs a unit word the list
 * catches ("one percent", "one basis point"). Over-blocking is the safe side: a lesson that isn't keepable is still
 * shown, only not offered to keep.
 */
const NUMBER_WORDS = [
  "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten",
  "eleven", "twelve", "thirteen", "fourteen", "fifteen", "sixteen", "seventeen", "eighteen", "nineteen", "twenty",
  "thirty", "forty", "fifty", "sixty", "seventy", "eighty", "ninety",
  "hundreds?", "thousands?", "millions?", "billions?", "trillions?",
  "half", "halves", "halved", "halving", "quarters?",
  "double[sd]?", "doubling", "triple[sd]?", "tripling", "twice",
  "percent", "per\\s*cent", "percentage", "basis\\s+points?", "bps?",
];
const FIGURE = new RegExp(`[0-9%]|\\b(?:${NUMBER_WORDS.join("|")})\\b`, "i");

export function lessonKeepable(lesson: string | null): boolean {
  if (lesson === null || lesson.trim() === "" || FIGURE.test(lesson.normalize("NFKC"))) return false;
  try {
    return numberTokens(lesson).length === 0;
  } catch (e) {
    if (e instanceof NumberTokenError) return false;
    throw e;
  }
}
