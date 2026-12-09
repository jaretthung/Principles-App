/**
 * Whether a graded lesson may be offered as a note to keep, until the shared figure detector is wired (planner
 * 17:52Z 12-09; joined to it after Thursday and before the PR). A kept note must hold for any day, so a lesson with a
 * figure in it is never keepable: no digit, no "%", no percent or basis point, and no number word. "One" is left off
 * the list (planner 18:04Z 12-09): it is an ordinary pronoun, and a figure using it still needs a unit word the list
 * catches ("one percent", "one basis point"). Over-blocking is
 * the safe side: a lesson that isn't keepable is still shown, only not offered to keep.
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
  return lesson !== null && lesson.trim() !== "" && !FIGURE.test(lesson.normalize("NFKC"));
}
