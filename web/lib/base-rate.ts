import type { Outcomes, SimilarTrigger } from "./types";
import { HORIZONS } from "./calls";
import { num, pct } from "./format";
// Below this many days counted a horizon gets no figure: the same bar the card's own evidence draws.
import { SMALL_N } from "@/components/RangeRows";

/** One horizon's base rate, as the form shows it under the horizon it answers. */
export interface BaseRateLine { horizon: number; text: string }

/** What the call form shows by its horizon: the instrument the lines are about, and one line per horizon it can. */
export interface BaseRate { instrument: string; lines: BaseRateLine[] }

const days = (h: number) => `${num(h, 0)} trading ${h === 1 ? "day" : "days"}`;

const finite = (x: number | null | undefined): x is number => typeof x === "number" && Number.isFinite(x);

/**
 * How often the days counted were higher after one horizon, beside all days: the one sentence, in the card's short form
 * and by the call, so the two cannot differ. From the stored share_up and n: a count of few, a percent of many.
 */
export function higherLine(h: number, o: Outcomes[string]): string {
  const { analogs: a, ordinary: all } = o;
  if (!(a.n >= SMALL_N)) return `After ${days(h)}: too few cases.`;
  if (!finite(a.share_up)) return `After ${days(h)}: no figure.`;
  const share = (v: number) => pct(v, { digits: 0, sign: false });
  const cases = a.n < 100 ? `${num(Math.round(a.share_up * a.n), 0)} of ${num(a.n, 0)}` : `${share(a.share_up)} of ${num(a.n, 0)}`;
  return `After ${days(h)}, higher in ${cases} cases like this; over all days, ${finite(all.share_up) ? `${share(all.share_up)} of the time` : "no figure"}.`;
}

/**
 * The base rate beside a call: how often days like this one were higher after the horizon the reader picks, and how
 * often all days were (higherLine). Only where it answers the call's question:
 * - a call that can be on the instrument the matching days are about (the card's), up or down: not one against a benchmark, where
 *   how often it rose is not how often it beat;
 * - days that match today's flag, not ones shown for context;
 * - where some horizon has at least SMALL_N days counted; one that has fewer then says so.
 */
export function baseRateOf(
  trigger: SimilarTrigger | null | undefined,
  instrument: string | null | undefined,
  opts: { context: boolean; relativeOnly?: boolean; instruments: readonly string[] },
): BaseRate | null {
  if (!trigger || !instrument || opts.context || opts.relativeOnly || !opts.instruments.includes(instrument)) return null;
  const stored = HORIZONS.flatMap((h) => {
    const o = trigger.outcomes?.[String(h)];
    return o ? [{ h, o }] : [];
  });
  if (!stored.some(({ o }) => o.analogs.n >= SMALL_N)) return null;
  return { instrument, lines: stored.map(({ h, o }) => ({ horizon: h, text: higherLine(h, o) })) };
}
