/**
 * Linear scales for the evidence charts. Every mark is linear and starts from
 * a printed zero line, so lengths compare honestly; the numbers are printed
 * beside each mark as well.
 */

type Maybe = number | null | undefined;
const finite = (x: Maybe): x is number => typeof x === "number" && Number.isFinite(x);

export type Domain = readonly [number, number];

/**
 * The smallest domain holding every value and zero, padded by 5% of its span.
 * With `symmetric`, zero sits in the middle (for parts of one return that can
 * point either way).
 */
export function domainOf(values: Maybe[], opts: { symmetric?: boolean } = {}): Domain {
  const xs = values.filter(finite);
  let lo = Math.min(0, ...xs);
  let hi = Math.max(0, ...xs);
  if (opts.symmetric) {
    const m = Math.max(Math.abs(lo), Math.abs(hi));
    lo = -m;
    hi = m;
  }
  if (hi - lo === 0) return [-1, 1];
  const pad = (hi - lo) * 0.05;
  return [lo - pad, hi + pad];
}

/** Position of `v` in the domain, as a percentage of the width (0–100), clamped. */
export function at(v: number, [lo, hi]: Domain): number {
  const p = ((v - lo) / (hi - lo)) * 100;
  return Math.min(100, Math.max(0, p));
}

/** Left edge and width (both %) of the span between a and b. */
export function span(a: number, b: number, d: Domain): { left: number; width: number } {
  const x = at(Math.min(a, b), d);
  const y = at(Math.max(a, b), d);
  return { left: x, width: y - x };
}
