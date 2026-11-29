/**
 * The Phase 2 slot on each card. v1 only ever produces `not_written`, but the
 * card renders every state, so Phase 2 fills the slot without a layout change.
 */
import type { BriefStatus } from "./types";

export type Timing = "news_preceded" | "concurrent" | "after" | "unknown";

export const TIMING_TEXT: Record<Timing, string> = {
  news_preceded: "News came first",
  concurrent: "News at the same time",
  after: "News came after the move",
  unknown: "Timing unknown",
};

export interface Source {
  title: string;
  url: string;
  publisher?: string;
  published_at?: string;
}

export type Explanation =
  | { state: "not_written" }
  | { state: "explained"; text: string; timing: Timing; sources: Source[] }
  | { state: "no_clear_cause"; note?: string; timing: Timing; sources: Source[] }
  | { state: "held_back"; reason?: string };

/** Until Phase 2 defines where explanations live, every card in a stats-only brief has none. */
export function explanationFor(_cardId: string, _status: BriefStatus): Explanation {
  return { state: "not_written" };
}
