import type { GlanceRow } from "@/lib/types";
import { pct, pctSign, rarity } from "@/lib/format";
import { rarityBadge } from "@/lib/summary";

/**
 * Drawing only: half the bar's track stands for a 3% move, the same on every
 * row. A bigger move fills its half and ends in a break mark; the printed
 * figure is always the true move.
 */
export const BAR_SCALE = 0.03;
const H = 12;

/**
 * The S&P 500's move on the day (SPY), its figure beside a signed bar from a
 * centre line, and the shared "how unusual" badge when the move was rare
 * (about 1 in N days, or the rarest on record). A pack without SPY shows a
 * dash, never a zero.
 */
export function SpyMove({ spy }: { spy: GlanceRow | null }) {
  if (!spy || typeof spy.return !== "number" || !Number.isFinite(spy.return)) return <span className="spy spy--none" data-testid="spy-move">–<span className="visually-hidden">S&amp;P 500 move not available</span></span>;
  const r = spy.return;
  // The bar's side and colour follow the move as printed beside it: one that prints as 0.00% draws no bar and no colour.
  const dir = pctSign(r);
  const beyond = Math.abs(r) > BAR_SCALE;
  // Lengths in % of the track, so the track can be as wide as its column allows.
  const len = dir === 0 ? 0 : Math.min(Math.abs(r) / BAR_SCALE, 1) * 50;
  const x = dir < 0 ? 50 - len : 50;
  const rare = rarity({ percentile: spy.percentile, n_history: spy.n_history ?? 0, n_as_extreme: spy.n_as_extreme, history_since: spy.history_since });
  const badge = rare.kind === "record" || rare.oneIn ? rarityBadge(rare, spy.n_history) : null;
  const about = badge ? /^About (.*) days$/.exec(badge) : null;
  return (
    <span className="spy" data-testid="spy-move" data-dir={dir < 0 ? "down" : dir > 0 ? "up" : "flat"} data-beyond={beyond ? "" : undefined}>
      <span className="spy__line">
        <span className="spy__value">{pct(r)}</span>
        <svg className="spy__bar" height={H} aria-hidden="true" focusable="false">
          {len > 0 && <rect x={`${x}%`} y="2" width={`${len}%`} height={H - 4} className="spy__fill" />}
          <line x1="50%" x2="50%" y1="0" y2={H} className="spy__axis" />
          {/* Past the scale: a break across the bar's far end, so the shape says it, not the colour. */}
          {beyond && (
            <svg x={r < 0 ? "0%" : "100%"} y="0" width="1" height={H} overflow="visible" data-testid="spy-beyond">
              <g className="spy__break" transform={r < 0 ? "scale(-1 1)" : undefined}>
                <line x1="-11" y1={H} x2="-7" y2="0" />
                <line x1="-6" y1={H} x2="-2" y2="0" />
              </g>
            </svg>
          )}
        </svg>
      </span>
      {/* One line under the figure. The rate is an estimate, so it keeps its hedge everywhere: on a phone "≈"
          stands in for "About" on screen, and the word stays in the text a screen reader reads. */}
      {badge && (
        <span className="badge spy__badge" data-kind={rare.kind} data-testid="spy-rarity">
          {about ? (
            <>
              <span className="spy__about">About </span>
              <span className="spy__approx" aria-hidden="true">≈{"\u00a0"}</span>
              {/* On a narrow phone the badge may take a second line, but never inside "1 in 4,200". */}
              <span className="spy__count">{about[1]}</span> days
            </>
          ) : (
            badge
          )}
        </span>
      )}
    </span>
  );
}
