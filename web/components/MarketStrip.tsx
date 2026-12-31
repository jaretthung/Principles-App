import Link from "next/link";
import { Z_DRAWN, stripLinkName, stripNote, type StripRow } from "@/lib/market-strip";
import { Term } from "@/components/Term";

/** Where a z of `v` sits across the track, in %. */
const at = (v: number) => 50 + (v / Z_DRAWN) * 50;

/**
 * One row's track: the shared axis (centre line, faint lines at ±1 and ±2 usual daily swings) and the mark.
 * The lines run the row's full height, and rows touch, so every row of a block shares them. Percent x with a
 * nested svg per mark keeps the dot round at any width (as the S&P bar does). Drawing only: aria-hidden.
 */
function Track({ row }: { row: StripRow }) {
  return (
    <svg className="mstrip__svg" aria-hidden="true" focusable="false">
      {[-2, -1, 1, 2].map((v) => (
        <line key={v} x1={`${at(v)}%`} x2={`${at(v)}%`} y1="0" y2="100%" className="mstrip__grid" />
      ))}
      <line x1="50%" x2="50%" y1="0" y2="100%" className="mstrip__centre" />
      {row.x !== null && (
        <svg x={`${row.x}%`} y="50%" width="1" height="1" overflow="visible" data-testid="strip-mark">
          {/* Past the scale: the dot sits at the end and a break follows it, so the shape says it, not the colour. */}
          {row.beyond !== 0 && (
            <g className="mstrip__break" transform={row.beyond < 0 ? "scale(-1 1)" : undefined} data-testid="strip-beyond">
              <line x1="8" y1="5" x2="11" y2="-5" />
              <line x1="12" y1="5" x2="15" y2="-5" />
            </g>
          )}
          <circle r={row.stale ? 4 : 5} className="mstrip__dot" />
        </svg>
      )}
    </svg>
  );
}

/**
 * "Markets on Nov 24": twelve fixed markets on one shared axis of how unusual the day's change was. Comparing the
 * marks by position on one axis is the point, so the axis is aligned across every row of a block. Facts only:
 * never held back in practice mode, and the same without JavaScript (it is server-rendered SVG). `links`: a row id
 * to the page its row opens (a driver's view on /industries); a row with one is a link as a whole (its name the link,
 * stretched over the row), any other row is not.
 */
export function MarketStrip({ rows, links, title }: {
  rows: StripRow[]; links?: ReadonlyMap<string, string>;
  /** The heading: the day page's "Markets on Nov 24", or the morning briefing's stored label for the close it shows. */
  title: string;
}) {
  const note = stripNote(rows);
  // The label's count, from the code that makes it: past days whose distance from the middle past day is this day's or
  // more, ties counted (percentile_rank, side "abs", analyst/src/mca/stats/robust.py:76). Its history is longer than the
  // year the dots are measured against and is printed in it, so its sentence takes the place of the words on the year.
  const labelled = rows.some((r) => r.badge);
  return (
    <section className="mstrip" aria-labelledby="mstrip-title" data-testid="market-strip">
      <h2 id="mstrip-title" className="mstrip__title">{title}</h2>
      <p className="mstrip__legend" data-testid="strip-legend">
        {labelled ? "The centre line" : "How unusual each change was against the past year: the centre line"} is a typical day, the faint lines one and
        two <Term id="usual-daily-swing">usual daily swings</Term>, a break past the end more than three. Blue dots rose, orange dots fell, by more than
        one usual daily swing.{labelled && " A grey label counts the past days at least as far from usual."}
      </p>
      <ol className="mstrip__rows" style={{ "--rows": Math.ceil(rows.length / 2) } as React.CSSProperties}>
        {rows.map((r) => (
          <li key={r.id} className="mstrip__row" data-id={r.id} data-tone={r.tone} data-stale={r.stale ? "" : undefined}
            data-missing={r.missing ? "" : undefined} data-linked={links?.get(r.id) ? "" : undefined} data-testid="strip-row">
            {links?.get(r.id) ? (
              <Link href={links.get(r.id)!} className="mstrip__name mstrip__link" data-testid="strip-link">
                <span className="visually-hidden">{stripLinkName(r)}</span>
                <span aria-hidden="true">{r.short}</span>
              </Link>
            ) : (
              <>
                <span className="visually-hidden">{r.sentence}</span>
                <span className="mstrip__name" aria-hidden="true">{r.short}</span>
              </>
            )}
            {r.missing ? (
              <span className="mstrip__missing" aria-hidden="true" data-testid="strip-missing">{r.missing}</span>
            ) : (
              <>
                {(r.level || r.from) && (
                  <span className="mstrip__level" aria-hidden="true" data-testid="strip-level">
                    {r.level && <span className="mstrip__lv">{r.level}</span>}
                    {r.from && <span className="mstrip__from" data-testid="strip-from">{r.level ? " " : ""}from {r.from}</span>}
                  </span>
                )}
                <span className="mstrip__change num" aria-hidden="true" data-testid="strip-change">{r.change}</span>
                <span className="mstrip__track"><Track row={r} /></span>
                <span className="mstrip__badge" aria-hidden="true">
                  {/* "≈" for "about" to keep the column narrow; the row's sentence says it in full. The counts always
                      show; where the column is narrow (two blocks, wide screens) the rate is the part that goes. */}
                  {r.badge && (
                    <span className="badge" data-testid="strip-rarity">
                      {r.badge.rate && <span className="mstrip__rate" data-testid="strip-rate">{r.badge.rate}{" · "}</span>}
                      <span data-testid="strip-counts">{r.badge.counts}</span>
                    </span>
                  )}
                </span>
                {/* Under the row's own figures: a change over two sessions is not the day's alone. */}
                {r.spans && (
                  <span className="mstrip__spans" aria-hidden="true" data-testid="strip-spans">
                    {[r.spans.change, r.spans.size].filter(Boolean).map((s) => <span key={s}>{s}</span>)}
                  </span>
                )}
              </>
            )}
          </li>
        ))}
      </ol>
      {/* What the three least plain names stand for, in words a reader keeps without opening a term (the planner's
          wording). Each sentence goes with its row only. */}
      {note && (
        <p className="mstrip__note" data-testid="strip-note">
          {[
            note.yields && <span key="y" data-testid="strip-note-yields">Yields are <Term id="treasury-yield">Treasury yields</Term>.</span>,
            note.dollar && <span key="d" data-testid="strip-note-dollar">Dollar is the fund <Term id="dollar-index">UUP</Term>.</span>,
            note.credit && (
              <span key="c" data-testid="strip-note-credit">
                <Term id="credit-row">Credit</Term> is HYG’s return minus IEF’s.
              </span>
            ),
          ].filter(Boolean).flatMap((x, i) => (i ? [" ", x] : [x]))}
        </p>
      )}
    </section>
  );
}
