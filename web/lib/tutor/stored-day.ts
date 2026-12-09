import "server-only";
import { briefEventIds } from "../briefs";

/**
 * Whether the app stores a brief for this date, written or not: the one rule for which day a conversation may be
 * about, used by the tutor page's ?day= and by the turn route's day (planner and reviewer, 12-09). Throws when the
 * read fails, so each caller decides what a failed read means.
 */
export async function isStoredDay(date: string): Promise<boolean> {
  return (await briefEventIds(date)).exists;
}
