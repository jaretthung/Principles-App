/**
 * What a row of the day list shows beyond the counts: the S&P 500's move
 * (SPY's row of the day's glance). Pure, so the fixtures, the live read and
 * the tests share it.
 */
import type { GlanceRow } from "./types";

/** SPY's row of the glance, picked by ticker (never by position); null when the pack has none or no finite move. */
export function spyOf(glance: unknown): GlanceRow | null {
  if (!Array.isArray(glance)) return null;
  const row = glance.find((g): g is GlanceRow => !!g && typeof g === "object" && (g as GlanceRow).ticker === "SPY");
  return row && typeof row.return === "number" && Number.isFinite(row.return) ? row : null;
}
