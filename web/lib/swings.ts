import { num } from "./format";

/**
 * A move's size against the instrument's own usual daily swing, in words: the one form everywhere, "10.9 times its
 * usual daily swing". The sign is never in it: the percent beside it carries the direction, or the verb. Never "a normal
 * day": the swing is not one, about half of all days are under 0.7 of it.
 */
export const ITS_SWING = "its usual daily swing";
/** For a move of several days that is set against one day's swing all the same: past cases, 5 and 20 days on. */
export const ONE_DAY_SWING = "one day’s usual swing";
/** Beside those: without it an ordinary 20 days reads as a rare move. */
export const ADDS_UP_TEXT = "Moves add up over time: over 20 trading days, about 3 times one day’s usual swing is ordinary.";

const shown = (size: number) => num(Math.abs(size), 1);

/** "10.9"; one that prints as 0.0 is "under 0.1", never none. */
export const sizeText = (size: number) => (shown(size) === "0.0" ? "under 0.1" : shown(size));

/** "10.9 times its usual daily swing"; "under 0.1 times" where it prints as 0.0. */
export function timesText(size: number, of: string = ITS_SWING): string {
  return `${sizeText(size)} times ${of}`;
}

/** Where the pack stores the size alone, two decimals of it: "fell by 3.8 times its usual daily swing". */
export function movedTimesText(size: number, of?: string): string {
  return `${shown(size) === "0.0" ? "moved" : size < 0 ? "fell" : "rose"} by ${timesText(size, of)}`;
}
