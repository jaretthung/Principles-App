import type { SimilarTrigger } from "./types";
import { HORIZONS } from "./calls";
import { num, roseOn } from "./format";
// Below this many matching days a horizon gets no line: the same bar the card's own evidence draws.
import { SMALL_N } from "@/components/RangeRows";

/** One horizon's base rate, as the form shows it under the horizon it answers. */
export interface BaseRateLine { horizon: number; text: string }

/** What the call form shows by its horizon: the instrument the lines are about, and one line per horizon it can. */
export interface BaseRate { instrument: string; lines: BaseRateLine[] }

const days = (h: number) => `${num(h, 0)} trading ${h === 1 ? "day" : "days"}`;

/**
 * The base rate beside a call: how often days like this one rose after the horizon the reader picks, and how often
 * all days did, in the words the card's own evidence uses (roseOn, from the stored share_up and n; nothing is worked
 * out here). Only where it answers the call's question:
 * - a call that can be on the instrument the matching days are about (the card's), up or down: not one against a benchmark, where
 *   how often it rose is not how often it beat;
 * - days that match today's flag, not ones shown for context;
 * - a horizon with at least SMALL_N matching days; none at all when no horizon has.
 */
export function baseRateOf(
  trigger: SimilarTrigger | null | undefined,
  instrument: string | null | undefined,
  opts: { context: boolean; relativeOnly?: boolean; instruments: readonly string[] },
): BaseRate | null {
  if (!trigger || !instrument || opts.context || opts.relativeOnly || !opts.instruments.includes(instrument)) return null;
  const lines = HORIZONS.flatMap((h) => {
    const o = trigger.outcomes?.[String(h)];
    if (!o || !(o.analogs.n >= SMALL_N)) return [];
    return [{
      horizon: h,
      text: `After ${days(h)}, days like this ${roseOn(o.analogs.share_up, o.analogs.n)}; all days ${roseOn(o.ordinary.share_up, o.ordinary.n)}.`,
    }];
  });
  return lines.length > 0 ? { instrument, lines } : null;
}
