import { Fragment, type ReactNode } from "react";
import type { CalendarEvent, DataPack } from "@/lib/types";
import { NewsCitation, ProvisionalMark, citationOf, newsGap, notCoveredText, provisionalText } from "./NewsCoverage";
import {
  asExtremeCell, asExtremeNote, bpOfFraction, commonHistory, corr, mediumDate, monthDay, num, pct, z,
} from "@/lib/format";
import { asMatched, CHECK_HELP, FEATURES, falseAlarmRate, labelParts } from "@/lib/context";
import { CHECK_LABELS } from "@/lib/describe";
import { FundLink } from "@/components/FundLink";
import { RangeRows } from "./RangeRows";
import { ScrollBox } from "@/components/ScrollBox";
import { section, type Section } from "./Ctx";
import { instrumentInfo } from "@/lib/names";
import { curveSourceText, heldBackNameMap, lateClosesText, recoveredText, substitutedText } from "@/lib/provenance";
import { Glance } from "./Glance";
import { RELEASE_NAMES } from "@/lib/principles";
import { Term } from "@/components/Term";
import { capFirst, heldToday, releasedText } from "@/lib/events";
import { whenText } from "@/lib/past-cases";
import { reactedWhen, reactionTables, sharedWords, type ReactedEvent } from "@/lib/reactions";
import { glanceRow, spansOf } from "@/lib/spans";

/**
 * Background for the cards: ten sections, the day at a glance first, each
 * with a one-line hint so a reader can skip what they do not need. Nothing
 * here is a flag. Sections with nothing to show still appear, with a plain
 * empty state, so the page has the same shape every day.
 */
/** The sections whose fund names link to the industries board: only these need the board's tickers. */
export const FUND_LINK_SECTIONS: ReadonlySet<string> = new Set(["glance", "sectors"]);

/** `funds`: the tickers on the industries board, whose names link to their rows there (FUND_LINK_SECTIONS only). */
export function referenceSections(pack: DataPack, date: string, funds: ReadonlySet<string> = new Set()): Section[] {
  return [
    Glance({ rows: pack.glance, macro: pack.macro_glance, date, funds, rowOf: (id) => glanceRow(pack, id) }),
    Sectors({ pack, date, funds }),
    Drivers({ pack }),
    Movers({ pack }),
    MovedTogether({ pack }),
    Events({ pack }),
    SimilarConditions({ pack }),
    Edges({ pack }),
    NextSession({ pack }),
    ChecksRun({ pack }),
  ];
}

function Empty({ children }: { children: ReactNode }) {
  return <p className="ctx__empty">{children}</p>;
}

function Scroll({ label, children }: { label: string; children: ReactNode }) {
  return (
    <ScrollBox label={label} fit>
      {children}
    </ScrollBox>
  );
}

/* ---------- 1. Sectors ---------- */

function Sectors({ pack, date, funds }: { pack: DataPack; date: string; funds: ReadonlySet<string> }): Section {
  const rows = pack.sector_table ?? [];
  const sorted = [...rows].sort((a, b) => (b.return ?? -Infinity) - (a.return ?? -Infinity));
  const best = sorted[0];
  const worst = sorted[sorted.length - 1];
  const h = commonHistory(rows);
  const hint = best && worst && best !== worst
    ? `Best: ${best.sector}, ${pct(best.return)}. Worst: ${worst.sector}, ${pct(worst.return)}.`
    : "None in the data";
  return section("sectors", "Sectors", hint, (
    <>
      {rows.length === 0 ? <Empty>No sector funds in the data for this day.</Empty> : (
        <>
          <Scroll label="Sectors">
            <table>
              <caption className="visually-hidden">Sector funds, best to worst</caption>
              <thead>
                <tr>
                  <th scope="col">Sector</th>
                  <th scope="col" className="n">Return</th>
                  <th scope="col" className="n wide-only"><Term id="vs-spx">vs S&amp;P 500</Term></th>
                  <th scope="col" className="n wide-only">Robust z</th>
                  <th scope="col" className="n">Days as extreme</th>
                </tr>
              </thead>
              <tbody>
                {sorted.map((r) => (
                  <tr key={r.ticker}>
                    <th scope="row"><FundLink ticker={r.ticker} funds={funds} from={date}>{r.sector} <span className="ticker">{r.ticker}</span></FundLink></th>
                    <td className="n">{pct(r.return)}</td>
                    <td className="n wide-only">{pct(r.vs_spy)}</td>
                    <td className="n wide-only">{z(r.z)}</td>
                    <td className="n">{asExtremeCell(r, h.n)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </Scroll>
          <p className="footnote">{asExtremeNote(h.n, h.since)}</p>
        </>
      )}
    </>
  ));
}

/** A ticker with its name under it (lib/names.ts). */
function Named({ ticker, pack }: { ticker: string; pack: DataPack }) {
  const name = instrumentInfo(ticker, pack)?.name;
  return <>{ticker}{name && <span className="stock-name" data-testid="stock-name"> {name}</span>}</>;
}

/* ---------- 2. Index drivers ---------- */

function Drivers({ pack }: { pack: DataPack }): Section {
  const rows = pack.index_drivers ?? [];
  const top = rows[0];
  return section("drivers", "What moved the S&P 500", top ? `Largest: ${top.ticker}, ${bpOfFraction(top.contribution)}` : "None in the data", (
    <>
      {rows.length === 0 ? <Empty>No index weights in the data for this day.</Empty> : (
        <>
          <p>The stocks with the largest contributions to the index’s move, either way. A contribution is the stock’s weight in the index times its return.</p>
          <Scroll label="What moved the S&P 500">
            <table className="drivers">
              <caption className="visually-hidden">Largest contributions to the S&amp;P 500’s move</caption>
              <thead>
                <tr>
                  <th scope="col">Stock</th>
                  <th scope="col" className="wide-only">Sector</th>
                  <th scope="col" className="n">Weight</th>
                  <th scope="col" className="n">Return</th>
                  <th scope="col" className="n">Contribution</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.ticker}>
                    <th scope="row"><Named ticker={r.ticker} pack={pack} /></th>
                    <td className="wide-only">{r.sector ?? ""}</td>
                    <td className="n">{pct(r.weight, { sign: false })}</td>
                    <td className="n">{pct(r.return)}</td>
                    <td className="n">{bpOfFraction(r.contribution)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </Scroll>
          <p className="footnote">Contributions are in <Term id="basis-point">basis points</Term> of the index.</p>
        </>
      )}
    </>
  ));
}

/* ---------- 3. Movers by rarity ---------- */

function Movers({ pack }: { pack: DataPack }): Section {
  const rows = pack.movers_by_rarity ?? [];
  const top = rows[0];
  const h = commonHistory(rows);
  return section("movers", "Rarest moves in the S&P 500", top ? `Rarest: ${top.ticker}, ${pct(top.return)}` : "None in the data", (
    <>
      {rows.length === 0 ? <Empty>No S&amp;P 500 members in the data for this day.</Empty> : (
        <>
          <p>Ranked by how rare the move was for that stock, not by its size, so a 3% day for a steady stock can outrank a 6% day for a jumpy one.</p>
          <Scroll label="Rarest moves in the S&P 500">
            <table>
              <caption className="visually-hidden">S&amp;P 500 members ranked by how rare their move was</caption>
              <thead>
                <tr>
                  <th scope="col">Stock</th>
                  <th scope="col" className="wide-only">Sector</th>
                  <th scope="col" className="n">Return</th>
                  <th scope="col" className="n wide-only">Robust z</th>
                  <th scope="col" className="n">Days as extreme</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.ticker}>
                    <th scope="row"><Named ticker={r.ticker} pack={pack} /></th>
                    <td className="wide-only">{r.sector ?? ""}</td>
                    <td className="n">{pct(r.return)}</td>
                    <td className="n wide-only">{z(r.z)}</td>
                    <td className="n">{asExtremeCell(r, h.n)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </Scroll>
          <p className="footnote">{asExtremeNote(h.n, h.since)}</p>
        </>
      )}
    </>
  ));
}

/* ---------- 4. What moved together ---------- */

function MovedTogether({ pack }: { pack: DataPack }): Section {
  const cm = pack.comovement ?? {};
  const packs = (cm.packs_60d ?? []).slice(0, 6);
  const changes = cm.changes_week ?? [];
  const leads = (cm.lead_lag_250d ?? []).slice(0, 5);
  const hint = packs.length
    ? `${num(packs.length, 0)} ${packs.length === 1 ? "group" : "groups"} trading as one`
    : changes.length ? "Correlation shifts this week" : "None in the data";
  return section("together", "What moved together", hint, (
    <>
      <p className="ctx__caveat">Moving together is association, not cause.</p>
      <h3 className="ctx__sub">Trading as one over the past 60 days</h3>
      {packs.length === 0 ? <Empty>No groups stood out.</Empty> : (
        <ul className="packs">
          {packs.map((g) => (
            <li key={g.join()}>
              <ul className="chips" aria-label={`A group of ${g.length}`}>
                {g.map((t) => <li key={t}>{t}</li>)}
              </ul>
            </li>
          ))}
        </ul>
      )}
      <h3 className="ctx__sub">Biggest correlation shifts this week</h3>
      {changes.length === 0 ? <Empty>No pairs to compare.</Empty> : (
        <ul className="plain-list">
          {changes.map((r) => (
            <li key={`${r.a}-${r.b}`}>
              {r.a} and {r.b}: 60-day correlation {corr(r.corr_before)} a week earlier, {corr(r.corr_now)} on this day.
            </li>
          ))}
        </ul>
      )}
      <h3 className="ctx__sub">One day leading the next</h3>
      {leads.length === 0 ? (
        <Empty>No pair cleared the bar once the number of pairs tried is allowed for.</Empty>
      ) : (
        <ul className="plain-list">
          {leads.map((r) => (
            <li key={`${r.leader}-${r.follower}`}>
              {r.leader} one day and {r.follower} the next: correlation {corr(r.corr)} over {num(r.n, 0)} days.
            </li>
          ))}
        </ul>
      )}
    </>
  ));
}

/* ---------- 5. Events and reactions ---------- */

const safeUrl = (u?: string | null) => (u && /^https:\/\//.test(u) ? u : null);
const eventName = (e: CalendarEvent) => e.name || e.event_key || "Scheduled event";
/** "08:30 ET", or for a company's results "before the open" / "after the close": the pack's bmo and amc are codes. */
const when = (e: CalendarEvent) => (whenText(e.time_et, e.unit === "EPS") ?? "time not given").replace(/^at /, "");

export function EventItem({ e, withDate }: { e: CalendarEvent; withDate?: boolean }) {
  const url = safeUrl(e.source_url);
  const released = releasedText(e);
  return (
    <li>
      <span className="event__when">
        {withDate && e.date ? <>{mediumDate(e.date)}, {when(e)}</> : capFirst(when(e))}
      </span>{" "}
      <span className="event__name">{eventName(e)}</span>
      {released && <>: {e.unit === "EPS" ? null : "actual "}{released}</>}
      {url && <> (<a href={url} rel="noopener noreferrer">{e.source || "source"}</a>)</>}
    </li>
  );
}

/**
 * The reaction tables' captions: prices after the event, measured, never "how prices reacted to" it, which reads as
 * the cause before the reader has called the day. Each says what kind of event it was (a data release, the Fed's
 * decision, a company's results) by the pack's own name for it (the name the list above prints), else the known name
 * (lib/principles.ts); never the raw key. Two tables on one page never share a caption (it is their accessible name).
 */
export function reactionCaptions(keys: readonly string[], today: readonly CalendarEvent[]): string[] {
  return numbered(keys.map((key) => reactionCaption(key, ownNames(today))));
}

const TICKER_OF = (key: string) => /^EARNINGS:(.+)$/.exec(key)?.[1]?.trim();

/** The pack's own name for each of the day's events, by its key. */
function ownNames(events: readonly CalendarEvent[]): Map<string, string> {
  const named = new Map<string, string>();
  for (const e of events) {
    const n = e.name?.trim();
    if (e.event_key && n && !named.has(e.event_key)) named.set(e.event_key, n);
  }
  return named;
}

function reactionCaption(key: string, named: ReadonlyMap<string, string>): string {
  const own = named.get(key);
  const ticker = TICKER_OF(key);
  if (ticker) return own ? `Prices after ${own}` : `Prices after ${ticker}’s quarterly results`;
  if (key === "FOMC") return `Prices after the ${own ?? RELEASE_NAMES.FOMC}`;
  const name = own ?? RELEASE_NAMES[key];
  return name ? `Prices after the ${name} release` : "Prices after a release";
}

/** Captions that would still be the same are numbered ("Prices after a release (2 of 3)"). */
const numbered = (captions: string[]) => captions.map((c, i) => {
  const same = captions.flatMap((x, j) => (x === c ? [j] : []));
  return same.length < 2 ? c : `${c} (${same.indexOf(i) + 1} of ${same.length})`;
});

/** An event in a shared table: its name, its day and when it came out. Never the raw key. */
function reactedText(e: ReactedEvent): string {
  const ticker = TICKER_OF(e.key);
  const name = e.event?.name?.trim() || (ticker ? `${ticker}’s quarterly results` : RELEASE_NAMES[e.key] ?? "A release");
  return `${name}: ${[e.date && monthDay(e.date), reactedWhen(e)].filter(Boolean).join(", ")}`;
}

function Events({ pack }: { pack: DataPack }): Section {
  const today = pack.events_today ?? [];
  const rx = pack.reactions ?? [];
  // A stock whose price is held back today shows no move here either (lib/events.ts heldToday).
  const held = heldToday(pack);
  const tables = reactionTables(rx, [...today, ...(pack.events_prior ?? [])], held);
  const named = ownNames(today);
  const captions = numbered(tables.map((t) => {
    const e = t.events[0]!;
    if (t.events.length > 1) return sharedWords(t).caption;
    // The day is said where it is not the page's own.
    return `${reactionCaption(e.key, named)}${e.date && e.date !== pack.date.slice(0, 10) ? `, ${monthDay(e.date)}` : ""}`;
  }));
  const hint = today.length || rx.length
    ? `${num(today.length, 0)} ${today.length === 1 ? "release" : "releases"} on this day`
    : "None in the data";
  return section("events", "Events and reactions", hint, (
    <>
      {today.length === 0 ? <Empty>No scheduled releases in the data for this day.</Empty> : (
        <ul className="plain-list events">{today.map((e, i) => <EventItem key={i} e={e} />)}</ul>
      )}
      {tables.map((t, i) => (
        <Fragment key={captions[i]}>
          {t.events.length > 1 && (
            <>
              <h3 className="ctx__sub">{captions[i]}</h3>
              <p data-testid="reaction-shared">{sharedWords(t).sentence}</p>
              <ul className="plain-list" data-testid="reaction-events">{t.events.map((e, k) => <li key={k}>{reactedText(e)}</li>)}</ul>
            </>
          )}
          <Scroll label={captions[i]!}>
            <table>
              {/* Where events share the table its caption stands above their names, as a heading. */}
              <caption className={t.events.length > 1 ? "visually-hidden" : undefined}>{captions[i]}</caption>
              <thead>
                <tr>
                  <th scope="col">Ticker</th>
                  <th scope="col" className="n">After 30 min</th>
                  <th scope="col" className="n">At the close</th>
                  <th scope="col" className="n">Next day</th>
                </tr>
              </thead>
              <tbody>
                {t.rows.map((r) => (
                  <tr key={`${r.ticker}-${r.date ?? ""}`}>
                    <th scope="row"><Named ticker={r.ticker} pack={pack} /></th>
                    {held.has(r.ticker) ? (
                      <td colSpan={3} data-testid="reaction-held">Price held back until confirmed</td>
                    ) : (
                      <>
                        <td className="n">{pct(r.r_30m)}</td>
                        <td className="n">{pct(r.r_close)}</td>
                        <td className="n">{pct(r.r_next_day)}</td>
                      </>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </Scroll>
        </Fragment>
      ))}
    </>
  ));
}

/* ---------- 6. Similar conditions ---------- */

/** The entries a matched measure's label opens (lib/context.ts FEATURES `term`), each id written out for the glossary scan. */
const FEATURE_TERM: Record<string, (words: string) => ReactNode> = {
  "treasury-yield": (w) => <Term id="treasury-yield">{w}</Term>,
  "credit-spread": (w) => <Term id="credit-spread">{w}</Term>,
  "dollar-index": (w) => <Term id="dollar-index">{w}</Term>,
};

/** The measures that are a Markets today row's own change, by the row's id: where it covers over one session, so do they. */
const FEATURE_ROW: Record<string, string> = { vix_chg_1d: "VIX", y10_chg_1d_bp: "DGS10" };
/** A row still on an earlier day's value is another change: the measure holds none of it. */
function featureSpans(pack: DataPack, key: string): string | null {
  const row = FEATURE_ROW[key] ? glanceRow(pack, FEATURE_ROW[key]) : undefined;
  return row && row.stale !== true ? spansOf(row)?.change ?? null : null;
}

function SimilarConditions({ pack }: { pack: DataPack }): Section {
  const an = pack.analogs;
  const days = an?.days ?? [];
  const k = days.length;
  const used = days[0]?.features_used;
  const features = pack.features ?? {};
  const matched = FEATURES.filter((f) => f.key in features);
  return section("analogs", "Past days with similar conditions", k ? `${num(k, 0)} past days` : "None found", (
    <>
      {k === 0 ? <Empty>Not enough history to find similar days.</Empty> : (
        <>
          <p>
            The {num(k, 0)} past days whose market conditions were closest to this day’s, at least 20 trading days
            apart{used ? <>, matched on {num(used, 0)} measures</> : null}. Closest first:
          </p>
          <ol className="date-list date-list--ordered">
            {days.map((d) => <li key={d.date}><time dateTime={d.date.slice(0, 10)}>{mediumDate(d.date)}</time></li>)}
          </ol>
          {an?.outcomes_spy && (
            <>
              <h3 className="ctx__sub">What the S&amp;P 500 (SPY) did next</h3>
              <p className="ctx__caveat">{num(k, 0)} cases is a small sample: the range says more than the median.</p>
              <RangeRows outcomes={an.outcomes_spy} analogsLabel="Similar days" />
            </>
          )}
          {matched.length > 0 && (
            <details className="more">
              <summary>This day’s conditions, as matched</summary>
              <Scroll label="This day’s conditions">
                <table>
                  <caption className="visually-hidden">The measures used to find similar days, with this day’s values</caption>
                  <thead>
                    <tr><th scope="col">Measure</th><th scope="col" className="n">This day</th></tr>
                  </thead>
                  <tbody>
                    {matched.map((f) => {
                      const [before, term, after] = labelParts(f);
                      const { instead, carried } = asMatched(f.key, pack);
                      const spans = instead ? null : featureSpans(pack, f.key);
                      return (
                      <tr key={f.key} data-feature={f.key}>
                        <th scope="row">{before}{term && FEATURE_TERM[term.id]?.(term.words)}{after}
                          {spans && <span className="cell-spans" data-testid="feature-spans">{spans}</span>}
                          {carried && <span className="cell-spans" data-testid="feature-carried">{carried}</span>}</th>
                        {instead ? <td className="cell-words" data-testid="feature-none">{instead}</td> : <td className="n">{f.fmt(features[f.key] ?? null)}</td>}
                      </tr>
                      );
                    })}
                  </tbody>
                </table>
              </Scroll>
            </details>
          )}
        </>
      )}
    </>
  ));
}

/* ---------- 7. At the edges ---------- */

function Edges({ pack }: { pack: DataPack }): Section {
  const rows = pack.edges ?? [];
  const highs = rows.filter((e) => e.edge === "52-week high").map((e) => e.ticker);
  const lows = rows.filter((e) => e.edge === "52-week low").map((e) => e.ticker);
  const bits = [
    highs.length ? `${num(highs.length, 0)} at the year’s highest close` : "",
    lows.length ? `${num(lows.length, 0)} at the year’s lowest close` : "",
  ].filter(Boolean);
  return section("edges", "At the edges", bits.length ? bits.join(", ") : "None on this day", (
    <>
      <p>Closes above every close of the past year, or below every one, with dividends counted. For information, not flags.</p>
      <h3 className="ctx__sub">Highest close of the past year</h3>
      {highs.length ? <ul className="chips" aria-label="Highest close of the past year">{highs.map((t) => <li key={t}>{t}</li>)}</ul> : <Empty>None on this day.</Empty>}
      <h3 className="ctx__sub">Lowest close of the past year</h3>
      {lows.length ? <ul className="chips" aria-label="Lowest close of the past year">{lows.map((t) => <li key={t}>{t}</li>)}</ul> : <Empty>None on this day.</Empty>}
    </>
  ));
}

/* ---------- 8. Next trading day ---------- */

function NextSession({ pack }: { pack: DataPack }): Section {
  const next = pack.events_next ?? [];
  return section("next", "Scheduled for the next trading day", next.length ? `${num(next.length, 0)} scheduled` : "Nothing scheduled", (
    <>
      {next.length === 0 ? <Empty>Nothing scheduled in the data for the next trading day.</Empty> : (
        <ul className="plain-list events">{next.map((e, i) => <EventItem key={i} e={e} withDate />)}</ul>
      )}
    </>
  ));
}

/* ---------- 9. Checks run ---------- */

function ChecksRun({ pack }: { pack: DataPack }): Section {
  const by = Object.entries(pack.chance.by_check);
  const news = newsGap(pack.news);
  // Topics with no measure at all. When the note printed above already says so, it is said once.
  const notCovered = news && /not measured/i.test(news) ? null : notCoveredText(pack.news);
  // Provisional shares, said once: not again when the note printed below already says so.
  const provisional = news && /provisional/i.test(news) ? null : provisionalText(pack.news);
  const hasNewsCheck = "news_spike" in pack.chance.by_check;
  return section("checks", "How the checks work", `${num(by.length, 0)} checks, ${num(pack.chance.tests, 0)} tests on this day`, (
    <>
      <p>
        A test <Term id="flag">flags</Term> only when two measures agree: the <Term id="robust-z">robust z</Term>,
        which compares the move with the past year, and its <Term id="percentile">percentile</Term> among the past ten
        years of days. Economic releases and news coverage have less history, so
        their windows are shorter. Each check is set to flag a known share of tests on an ordinary day, which is
        where the <Term id="chance">chance</Term> baseline comes from. This day’s flags for each check are under “Tests and flags by check” at
        the top of the page.
      </p>
      <dl className="checks">
        {by.map(([key, c]) => {
          const rate = falseAlarmRate(c.expected, c.tests);
          return (
            <div key={key}>
              <dt>{CHECK_LABELS[key] ?? key}{key === "news_spike" && <> <ProvisionalMark news={pack.news} term /></>}</dt>
              <dd>
                {CHECK_HELP[key] ?? ""}{" "}
                {key === "news_spike" && citationOf(pack.news) && <><NewsCitation news={pack.news} />. </>}
                {key === "news_spike" && provisional && <span data-testid="checks-news-provisional">{provisional} </span>}
                <span className="checks__count">
                  {num(c.tests, 0)} {c.tests === 1 ? "test" : "tests"} on this day{rate ? `; flags about ${rate} tests on an ordinary day` : ""}.
                </span>
              </dd>
            </div>
          );
        })}
      </dl>
      {/* The citation goes once in this section: with the news check above, or here when it has no entry today. */}
      {news && (
        <p className="quiet-line" data-testid="checks-news-coverage">
          {news}{!hasNewsCheck && citationOf(pack.news) && <> <NewsCitation news={pack.news} />.</>}
        </p>
      )}
      {!hasNewsCheck && provisional && <p className="quiet-line" data-testid="checks-news-provisional">{provisional}</p>}
      {notCovered && <p className="quiet-line" data-testid="news-not-covered">{notCovered}</p>}
      {/* Where some of the day's inputs came from: provenance only. */}
      {curveSourceText(pack.macro_glance) && <p className="quiet-line" data-testid="checks-curve-source">{curveSourceText(pack.macro_glance)}</p>}
      {recoveredText(pack.completeness, pack.held_back_names as Record<string, unknown> | null | undefined).map((t) => (
        <p key={t} className="quiet-line" data-testid="checks-recovered">{t}</p>
      ))}
      {lateClosesText(pack.completeness).map((t) => (
        <p key={t} className="quiet-line" data-testid="checks-late-close">{t}</p>
      ))}
      {substitutedText(pack.completeness, heldBackNameMap(pack as { held_back_names?: unknown; display?: unknown })).map((t) => (
        <p key={t} className="quiet-line" data-testid="checks-substituted">{t}</p>
      ))}
    </>
  ));
}
