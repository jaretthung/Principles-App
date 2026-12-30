import type { Split } from "@/lib/types";
import { num, pct, pctSign } from "@/lib/format";
import { domainOf, span, at } from "@/lib/scale";
import { Term } from "@/components/Term";

const finite = (x: unknown): x is number => typeof x === "number" && Number.isFinite(x);

/**
 * One stock's move in parts: how much went with the market, how much with its
 * sector, and what is left over. Arithmetic on past links, so its words name no
 * cause: the leftover can be the company, a theme or noise. The stored parts add
 * up to the return exactly (analyst stats/decompose.py); printed, they can miss
 * it by a hundredth. The sentence holds for parts of any sign, zero among them.
 *
 * Each part is a bar from a shared zero line, on one linear scale, with its
 * signed value printed beside it. Blue points up and orange points down, but
 * the sign and the side of the zero line say the same, so colour is never the
 * only cue. The bars are hidden from screen readers; the sentence and the
 * printed values carry everything.
 */
export function SplitBar({
  split, headingId, context = false, flagMeasures, otherMethodAbove = false,
}: {
  split: Split;
  headingId: string;
  /** The card flagged something other than today's move: say so, so the split is not read as explaining it. */
  context?: boolean;
  flagMeasures?: string;
  /** The card's own sentence already gives an "unexplained" figure by another method (went its own way). */
  otherMethodAbove?: boolean;
}) {
  const t = split.ticker;
  const fund = split.sector_fund || null;
  const parts = [
    { key: "market", label: "Market", value: split.market },
    ...(fund ? [{ key: "sector", label: `Sector (${fund})`, value: split.sector }] : []),
    { key: "left", label: "Left over", value: split.leftover },
  ];
  const total = { key: "total", label: "Total", value: split.return };
  const heading = <h3 id={headingId}>{context ? "This day’s move, for context" : "The move in parts"}</h3>;

  // The parts are worked out from each other and add up to the move: without one of them there is no split to show.
  if (![...parts, total].every((p) => finite(p.value))) {
    return (
      <section className="evidence" aria-labelledby={headingId} data-testid="split-missing">
        {heading}
        <p>
          How much of {t}’s {finite(split.return) ? pct(split.return) : "move"} went with the market
          {fund ? <> and its sector ({fund})</> : null}, and how much was left over, is not in this day’s data.
        </p>
      </section>
    );
  }

  const d = domainOf([...parts, total].map((p) => p.value), { symmetric: true });
  const zero = at(0, d);

  return (
    <section className="evidence" aria-labelledby={headingId}>
      {heading}
      {context && (
        <p className="evidence__context" data-testid="split-context">
          {flagMeasures ? <>What was flagged: {flagMeasures}. </> : null}This splits this day’s one-day move, which is
          not what was flagged.
        </p>
      )}
      <p>
        {t}’s {pct(split.return)} adds up from {pct(split.market)} that went with the market
        {fund ? <>, {pct(split.sector)} with its sector ({fund})</> : null} and {pct(split.leftover)} left over
        {otherMethodAbove ? <>, by a slightly different method from the line above</> : null}. This is arithmetic from how {t} moved
        with {fund ? "them" : "it"} over the past 60 days. It doesn’t say why it moved.
      </p>
      <div className="split" data-testid="split-bar">
        {[...parts, total].map((p) => {
          // The bar follows the part as printed beside it: one that prints as 0.00% draws no bar and no colour.
          const sign = pctSign(p.value);
          const s = sign !== 0 ? span(0, p.value as number, d) : null;
          const dir = sign < 0 ? "down" : "up";
          return (
            <div key={p.key} className={`split__row${p.key === "total" ? " split__row--total" : ""}`}>
              <span className="split__label">{p.label}</span>
              <span className="track" aria-hidden="true">
                <span className="track__zero" style={{ left: `${zero}%` }} />
                {s && <span className={`split__bar split__bar--${p.key === "total" ? "total" : dir}`} style={{ left: `${s.left}%`, width: `${s.width}%` }} />}
              </span>
              <span className="split__value num">{pct(p.value)}</span>
            </div>
          );
        })}
      </div>
      <p className="footnote">
        Market: the S&amp;P 500’s move times {t}’s <Term id="beta">beta</Term>{finite(split.beta_market) ? <> of {num(split.beta_market, 2)}</> : null}, fitted on the prior 60
        days.{fund ? <> Sector: {t}’s link to {fund}’s own move, after the market’s share.</> : null} The parts add up
        to the total before rounding.
      </p>
    </section>
  );
}
