import type { Outcome, Outcomes } from "@/lib/types";
import { num, pct, pctRange, roseOn } from "@/lib/format";
import { at, domainOf, span, type Domain } from "@/lib/scale";

const finite = (x: unknown): x is number => typeof x === "number" && Number.isFinite(x);

/** Below this many past cases, the range rows carry a plain warning. */
export const SMALL_N = 10;

/** Tick values for a linear axis: about `count` steps of 1, 2 or 5 times a power of ten, always including 0. */
export function ticks([lo, hi]: Domain, count = 6): number[] {
  const raw = (hi - lo) / count;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 5, 10].map((m) => m * mag).find((s) => s >= raw) ?? raw;
  // Integer multiples of the step, so no rounding drift builds up across ticks.
  const digits = Math.max(0, -Math.floor(Math.log10(step)) + 1);
  const out: number[] = [];
  for (let i = Math.ceil(lo / step - 1e-9); i * step <= hi + 1e-12; i++) out.push(i === 0 ? 0 : Number((i * step).toFixed(digits)));
  return out;
}

function Row({ label, o, d, kind }: { label: string; o: Outcome; d: Domain; kind: "analogs" | "ordinary" }) {
  const bar = finite(o.p10) && finite(o.p90) ? span(o.p10, o.p90, d) : null;
  return (
    <div className={`range-row range-row--${kind}`}>
      <span className="range-row__label">{label} ({num(o.n, 0)})</span>
      <span className="track" aria-hidden="true">
        <span className="track__zero" style={{ left: `${at(0, d)}%` }} />
        {bar && <span className="range-row__bar" style={{ left: `${bar.left}%`, width: `${bar.width}%` }} />}
        {finite(o.median) && <span className="range-row__median" style={{ left: `${at(o.median, d)}%` }} />}
      </span>
      <span className="range-row__nums">
        Median {pct(o.median)}; 8 in 10 between {pctRange(o.p10, o.p90)}; {roseOn(o.share_up, o.n)}.
      </span>
    </div>
  );
}

/**
 * What followed a set of past days, by horizon, beside every ordinary day.
 *
 * Each row is the 10th to 90th percentile range with a tick at the median, on
 * one linear scale shared by every row, so a wider bar really is a wider
 * spread. The numbers are printed under each bar and the bars are hidden from
 * screen readers.
 */
export function RangeRows({ outcomes, analogsLabel }: { outcomes: Outcomes; analogsLabel: string }) {
  const horizons = Object.keys(outcomes).sort((a, b) => Number(a) - Number(b));
  const all = horizons.flatMap((h) => {
    const { analogs: a, ordinary: o } = outcomes[h]!;
    return [a.p10, a.p90, a.median, o.p10, o.p90, o.median];
  });
  const d = domainOf(all);
  const tickValues = ticks(d);
  const stepPct = tickValues.length > 1 ? Math.abs(tickValues[1]! - tickValues[0]!) * 100 : 1;
  const tickDigits = stepPct >= 1 ? 0 : Math.ceil(-Math.log10(stepPct));

  return (
    <div className="ranges" data-testid="range-rows">
      {horizons.map((h) => {
        const { analogs, ordinary } = outcomes[h]!;
        const days = Number(h);
        return (
          <div key={h} className="range-group">
            <p className="range-group__title">After {num(days, 0)} trading {days === 1 ? "day" : "days"}</p>
            <Row label={analogsLabel} o={analogs} d={d} kind="analogs" />
            <Row label="All days" o={ordinary} d={d} kind="ordinary" />
          </div>
        );
      })}
      <div className="range-axis" aria-hidden="true">
        <span className="range-row__label" />
        <span className="range-axis__track">
          {tickValues.map((v) => {
            const x = at(v, d);
            // Labels sit centred on their value; only one at the very edge aligns to it, so none spills past the track.
            const shift = x < 6 ? "0" : x > 94 ? "-100%" : "-50%";
            return (
            <span key={v} className="range-axis__tick" style={{ left: `${x}%`, transform: `translateX(${shift})` }}>
              {pct(v, { digits: tickDigits, sign: v !== 0 })}
            </span>
            );
          })}
        </span>
      </div>
    </div>
  );
}

/** The largest number of past cases across horizons (the shortest horizon has the most). */
export function casesOf(outcomes: Outcomes): number {
  return Math.max(0, ...Object.values(outcomes).map((o) => o.analogs.n));
}
