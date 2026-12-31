/**
 * What the practice page and its server share: the four picks, and the shape of the answer. The browser gets this file,
 * so it holds no event's answer and nothing that works one out (that is lib/step-practice.ts, on the server only).
 */

import type { SameRelease } from "./same-release-shape";

/** A pick's value is the stored word for a step's usual direction, so the two are compared as they are. */
export const PICKS = [
  ["up", "Up"],
  ["down", "Down"],
  ["little change", "Little change"],
  ["no fixed direction", "Could go either way"],
] as const;
export type StepPick = (typeof PICKS)[number][0];

/** The longest reason the form takes; the server cuts anything longer. */
export const REASON_LIMIT = 500;
/** The form's field for one market's pick. */
export const pickField = (instrument: string) => `pick:${instrument}`;

/** A market the page asks about: nothing here says which way it usually goes. */
export interface AskedMarket { instrument: string; label: string; kind: "price" | "yield" }

/** One market after the reader's answer: three facts beside each other, how it went that day, and why it usually does. */
export interface ShownMarket {
  instrument: string;
  label: string;
  you: string;
  usually: string;
  /** The day's move ("−17.37%"), or why there is none to show. */
  day: string;
  /** How the market went against the usual, and by how much: of the market, never of the reader's answer. */
  how: string | null;
  /** The stored step that says why, word for word; null where the page cannot know which case this result is. */
  why: string | null;
}

export interface Shown {
  markets: ShownMarket[];
  /** The reader's own words, sent back to them; empty when they wrote none. */
  reason: string;
  /** The case the stored steps are written for, with the steps that name no market. */
  rule: string;
  /** Said when this result is not that case. */
  turned: string | null;
  /** What the result is read against; null when nothing. */
  basis: string | null;
  /** A row says a size in usual daily swings, so the page says what one is. */
  sized: boolean;
  /** The markets not asked because their price is held back, by name, and every step about a market that has no row. */
  held: string | null;
  notAsked: string[];
  /** All the steps in one list, where the page cannot know which case this result is; else empty. */
  steps: string[];
  caveat: string;
  pending: string | null;
  shared: string | null;
}

export type PracticeState =
  | { status: "idle" }
  | { status: "refused"; message: string; picks: Record<string, string>; reason: string }
  | { status: "shown"; shown: Shown; other: SameRelease | null };
