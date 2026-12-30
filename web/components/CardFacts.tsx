import type { Card } from "@/lib/types";
import { delta, mediumDate, monthDay, num, pct, pctSign } from "@/lib/format";
import { timesText } from "@/lib/swings";
import { Term } from "./Term";
import { lately, otherMarkets, type Fact, type FactsPack, type Lately } from "@/lib/card-facts";

/** What a usual daily swing is: once on a card, under the first figures that use it. */
const SwingIs = ({ whose }: { whose: string }) => (
  <>{whose} <Term id="usual-daily-swing">usual daily swing</Term> is worked out from its own past year; about half of its days are under 0.7.</>
);
const about = (v: number) => pct(v, { digits: 1 });

/** The move beside the market's and its sector's, on the day (lib/card-facts.ts, beside). */
export function Beside({ rows }: { rows: Fact[] }) {
  return (
    <>
      <dl className="facts facts--move" data-testid="facts-beside">
        {rows.map((r) => (
          <div key={r.key} data-own={r.key === "own" ? "" : undefined}>
            <dt>{r.key === "own" ? r.ticker : r.name}{r.key !== "own" && r.ticker && r.ticker !== r.name && <span className="facts__tag"> {r.ticker}</span>}</dt>
            <dd>{pct(r.value)}{r.z !== null && <span className="facts__usual">{timesText(r.z)}</span>}</dd>
          </div>
        ))}
      </dl>
      {rows.some((r) => r.z !== null) && <p className="footnote"><SwingIs whose="Each one’s" /></p>}
    </>
  );
}

const W = 1000;
function Line({ line, name, id }: { line: Lately["line"]; name: string; id: string }) {
  const vs = line.map((p) => p.value);
  const lo0 = Math.min(0, ...vs), hi0 = Math.max(0, ...vs), pad = (hi0 - lo0 || 0.01) * 0.08;
  const lo = lo0 - pad, hi = hi0 + pad;
  const step = [0.01, 0.02, 0.05, 0.1, 0.2, 0.5, 1].find((s) => (hi - lo) / s <= 4.5) ?? 2;
  const ticks: number[] = [];
  for (let t = Math.ceil(lo / step); t * step <= hi; t++) ticks.push(t * step);
  const x = (i: number) => (i / (line.length - 1)) * W, y = (v: number) => ((hi - v) / (hi - lo)) * W;
  const last = line.length - 1, end = line[last]!, first = line[0]!;
  const top = line.reduce((a, b) => (b.value > a.value ? b : a)), low = line.reduce((a, b) => (b.value < a.value ? b : a));
  return (
    <figure className="pc-history facts-line" data-testid="facts-line">
      <figcaption id={id}>The last 3 months, each day’s close against {mediumDate(first.date)}</figcaption>
      <div className="pc-chart__plot facts-line__plot">
        <div className="pc-chart__y" aria-hidden="true">
          {ticks.map((t) => <span key={t} style={{ top: `${(y(t) / 10).toFixed(2)}%` }}>{pct(t, { digits: 0, sign: Math.abs(t) > 1e-9 })}</span>)}
        </div>
        <svg viewBox={`0 0 ${W} ${W}`} preserveAspectRatio="none" className="pc-chart__svg" role="img" aria-labelledby={`${id} ${id}-text`}>
          {ticks.map((t) => <line key={t} className={Math.abs(t) < 1e-9 ? "pc-zero" : "pc-grid"} x1={0} x2={W} y1={y(t)} y2={y(t)} />)}
          <path className="facts-line__path" d={line.map((p, i) => `${i ? "L" : "M"}${x(i).toFixed(1)},${y(p.value).toFixed(1)}`).join("")} />
          <path className="pc-hnow" d={`M${W},${y(end.value).toFixed(1)}l0,0`} />
        </svg>
        <div className="pc-chart__x" aria-hidden="true">
          <span style={{ left: "0%" }}>{monthDay(first.date)}</span>
          <span style={{ left: "100%" }}>{monthDay(end.date)}</span>
        </div>
      </div>
      <p id={`${id}-text`} className="visually-hidden">
        {name} ended at about {about(end.value)}. Its highest close was {about(top.value)} on {mediumDate(top.date)}, its lowest {about(low.value)} on {mediumDate(low.date)}.
      </p>
    </figure>
  );
}

/** Where the move leaves it: longer windows from the card's own closes, and the last three months as a line. */
export function LatelyFacts({ card, date, name, id }: { card: Card; date: string; name: string; id: string }) {
  const l = lately(card, date);
  if (!l || l.windows.length === 0) return null;
  // A distance that prints as 0.0% is level with it: the closes are too coarse to say more.
  const away = (v: number, side: string) => (pctSign(v, 1) === 0 ? "level with" : `${pct(Math.abs(v), { digits: 1, sign: false })} ${side}`);
  const high = l.fromHigh !== null && l.highOn && `${away(l.fromHigh, "below")} its highest`, low = l.fromLow !== null && l.lowOn && `${away(l.fromLow, "above")} its lowest`;
  return (
    <section className="card__numbers" aria-labelledby={`${id}-lately`} data-testid="facts-lately">
      <h3 id={`${id}-lately`}>Up to this day</h3>
      <p className="footnote">These are approximate, with dividends counted: each payment lowers the closes before it, so figures elsewhere can differ.</p>
      <dl className="facts facts--small">
        {l.windows.map((w) => <div key={w.key}><dt>{w.name}</dt><dd>{about(w.value)}</dd></div>)}
      </dl>
      {l.line.length > 1 && <Line line={l.line} name={name} id={`${id}-line`} />}
      {high && low && (
        <p className="footnote">
          {/* Said here again: counting dividends lowers older closes, so the price itself can have been higher on another day. */}
          With dividends counted,{" "}
          {l.highOn === date ? `this day’s close is its highest of the past year, about ${low} (${mediumDate(l.lowOn!)}).`
            : l.lowOn === date ? `this day’s close is its lowest of the past year, about ${high} (${mediumDate(l.highOn!)}).`
            : `about ${high} close of the past year (${mediumDate(l.highOn!)}) and ${low} (${mediumDate(l.lowOn!)}).`}
        </p>
      )}
    </section>
  );
}

/** The same few markets on every card: how many stocks rose, what else moved, and how far for each. `told`: the card has said what a usual daily swing is. */
export function OtherMarkets({ pack, id, breadth, told }: { pack: FactsPack; id: string; breadth: string | null; told: boolean }) {
  const rows = otherMarkets(pack);
  if (rows.length === 0) return null;
  return (
    <section className="card__numbers" aria-labelledby={`${id}-others`} data-testid="facts-others">
      <h3 id={`${id}-others`}>Other markets that day</h3>
      {breadth && <p className="card__is" data-testid="facts-breadth">{breadth}</p>}
      <dl className="facts facts--small">
        {rows.map((r) => (
          <div key={r.id}>
            <dt>{r.name}{r.id !== "VIX" && <span className="facts__tag"> {r.id}</span>}</dt>
            <dd>{r.unit === "pct" ? pct(r.change) : `${delta(r.change, 2)} points`}
              {r.z !== null && <span className="facts__usual">{timesText(r.z)}</span>}</dd>
          </div>
        ))}
      </dl>
      <p className="footnote">
        They moved on the same day. That alone doesn’t show that one moved the other.
        {!told && rows.some((r) => r.z !== null) && <> <SwingIs whose="Each market’s" /></>}
      </p>
    </section>
  );
}
