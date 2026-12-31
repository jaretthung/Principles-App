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

/** One market after the reader's answer: three facts beside each other, then what lies between the first two. */
export interface ShownMarket {
  instrument: string;
  label: string;
  you: string;
  usually: string;
  /** The day's move ("−17.37%"), or why there is none to show. */
  day: string;
  swings: string | null;
  notes: string[];
}

export interface Shown {
  markets: ShownMarket[];
  /** The reader's own words, sent back to them; empty when they wrote none. */
  reason: string;
  /** The day's own side of it: which markets went the usual way and which did not, under what they are read against. */
  groupsHead: string;
  groups: { words: string; markets: string[] }[];
  /** The usual steps in general, as stored, and what they are written for. */
  rule: string;
  steps: string[];
  /** Said when this result is not the case the steps are written for. */
  turned: string | null;
  caveat: string;
  pending: string | null;
  shared: string | null;
}

export type PracticeState =
  | { status: "idle" }
  | { status: "refused"; message: string; picks: Record<string, string>; reason: string }
  | { status: "shown"; shown: Shown; other: SameRelease | null };
