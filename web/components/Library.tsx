import { hrefFor } from "@/lib/entities";
import Link from "next/link";
import { LinkPending } from "@/components/LinkPending";
import type { ReactNode } from "react";
import { mediumDate, num, printedSign } from "@/lib/format";
import { capFirst } from "@/lib/events";
import {
  SIDES_RELEASE, claimText, firing, isForward, panelView, readingLine, revisedText, sentenceStart, sidesDiffer, sparkPath,
  triggerResult, moveText, moveDigits, noteOf,
  type Claim, type ForwardEntry, type LibraryBoard, type Outcome, type RegimeBucket, type WatchEntry,
} from "@/lib/library";
import {
  LINKS_UNAVAILABLE, NO_CASES_TEXT, QUANTILE_NOTE, baseSentence, cardGroups, cardsCount, casesOf, claimTracks, countSentence,
  evidenceOf, expectSide, historyOf, pReason, regimeLine, releaseGroups, sinceOf, type CardGroup, type Links, type ReleaseGroup,
  type TrackLine,
} from "@/lib/principles";
import { Term } from "@/components/Term";
import { OnceGate } from "@/components/WhyGate";
import { PrinciplesPractice } from "@/components/Practice";
import { caveatOf } from "@/lib/glossary";

export const claimHref = (id: string) => hrefFor({ kind: "principle", id });

const ClaimLink = ({ claim }: { claim: Claim }) => (
  <Link href={claimHref(claim.v.id)} scroll={false} data-panel-link="">{claimText(claim.v)}<LinkPending /></Link>
);

/* ---------------------------------------------------------------- the track */

/**
 * The marks of one line on the shared 0–100% axis: the 95% range thin, the 50% range thick, the base rate as a tick
 * taller than the dot (so it shows when the two coincide), and the hit rate as a dot: filled for the history, hollow
 * for since added. Every position is a stored value × 100, the same axis on every row.
 */
export function Marks({ line, hollow = false }: { line: Pick<TrackLine, "dot" | "tick" | "ci50" | "ci95">; hollow?: boolean }) {
  const span = (x: [number, number]) => ({ left: `${x[0]}%`, width: `${x[1] - x[0]}%` });
  return (
    <span className="track__marks" aria-hidden="true" data-testid="track-marks">
      {line.ci95 && <span className="track__ci95" style={span(line.ci95)} data-mark="ci95" />}
      {line.ci50 && <span className="track__ci50" style={span(line.ci50)} data-mark="ci50" />}
      {line.tick !== null && <span className="track__tick" style={{ left: `${line.tick}%` }} data-mark="tick" />}
      {line.dot !== null && (
        <span className={`track__dot${hollow ? " track__dot--hollow" : ""}`} style={{ left: `${line.dot}%` }} data-mark="dot" />
      )}
    </span>
  );
}

function TrackRow({ line, which, testid }: { line: TrackLine; which: "history" | "since"; testid: string }) {
  return (
    <div className="track__line" data-testid={testid} data-state={line.state}>
      <p className="track__words" aria-hidden="true">
        <span className="track__label">{which === "history" ? "History" : "Since added"}</span>{" "}
        <span className="track__text">{line.text}</span>
      </p>
      <Marks line={line} hollow={which === "since"} />
      <span className="visually-hidden" data-testid={`${testid}-said`}>{line.said}</span>
    </div>
  );
}

/** The key for every track, said once above the tables. */
export function TrackKey({ ranges }: { ranges: boolean }) {
  return (
    <p className="track-key" data-testid="track-key">
      <span className="track-key__item"><span className="track__dot track__dot--key" aria-hidden="true" /> history</span>
      <span className="track-key__item"><span className="track__dot track__dot--hollow track__dot--key" aria-hidden="true" /> since added</span>
      <span className="track-key__item"><span className="track__tick track__tick--key" aria-hidden="true" /> base rate</span>
      {ranges && (
        <span className="track-key__item">
          <span className="track__ci-key" aria-hidden="true"><span /><span /></span> 50% and 95% ranges
        </span>
      )}
      <span className="track-key__item">on 0–100%</span>
    </p>
  );
}

/* ---------------------------------------------------------------- the index */

/** Where the rubric that explains the evidence labels sits on the page (after the tables). */
export const LABELS_ID = "what-the-labels-mean";

/**
 * The row's small line: the board's evidence label, and "Fired today" / "Revised 2 times" when true. The first label
 * on the page links to the rubric that says what the labels mean.
 */
function RowNotes({ claim, asof, labelsLink = false }: { claim: Claim; asof: string | null; labelsLink?: boolean }) {
  const notes = [evidenceOf(claim), firing(claim.entry, asof).fired ? "Fired today" : null, revisedText(claim.entry?.superseded_count)]
    .filter((x): x is string => !!x);
  if (notes.length === 0) return null;
  return (
    <p className="claim-cell__notes" data-testid="claim-notes">
      {notes.join("; ")}
      {labelsLink && <> <a href={`#${LABELS_ID}`} className="claim-cell__what" data-testid="labels-link">(what the labels mean)</a></>}
    </p>
  );
}

/**
 * One theme as a table: the claim, then its track (history and since added on one axis). Roles are explicit so the
 * table stays a table for assistive tech when a phone lays its cells out as blocks. In practice mode the track and its
 * column heading are held back (.claims-table__record in globals.css), so only the principles and their notes are read.
 */
export function ThemeTable({ id, label, claims, asof, labelsLink = false }: {
  id: string; label: string; claims: Claim[]; asof: string | null; labelsLink?: boolean;
}) {
  // The link to what the labels mean sits beside the first label on the page.
  const first = labelsLink ? claims.find((c) => evidenceOf(c))?.v.id : undefined;
  return (
    <section className="library__theme" aria-labelledby={`theme-${id}`} data-testid="library-theme">
      <h2 id={`theme-${id}`}>{label}</h2>
      <table className="claims-table" role="table" aria-labelledby={`theme-${id}`}>
        <thead role="rowgroup">
          <tr role="row">
            <th scope="col" role="columnheader" className="claims-table__claim">Principle</th>
            <th scope="col" role="columnheader" className="claims-table__record">How often it held, against its base rate</th>
          </tr>
        </thead>
        <tbody role="rowgroup">
          {claims.map((c) => {
            const t = claimTracks(c, asof !== null);
            return (
              <tr key={c.v.id} role="row" id={`claim-${c.v.id}`} data-testid="claim-row" data-claim={c.v.id}>
                <th scope="row" role="rowheader" className="claim-cell">
                  <span className="claim-cell__title"><ClaimLink claim={c} /></span>
                  <RowNotes claim={c} asof={asof} labelsLink={c.v.id === first} />
                </th>
                <td role="cell" className="claim-track claims-table__record">
                  <TrackRow line={t.history} which="history" testid="track-history" />
                  <TrackRow line={t.since} which="since" testid="track-since" />
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </section>
  );
}

/* ---------------------------------------------------------------- today */

/** The board's today-size rule, verbatim: once in a view, and only where a line says today's figure decided. */
function SizeText({ board, show }: { board: LibraryBoard | null; show: boolean }) {
  const t = typeof board?.today_size_text === "string" ? board.today_size_text.trim() : "";
  return show && t ? <p className="quiet-line" data-testid="today-size-text">{t}</p> : null;
}
const anySides = (groups: ReleaseGroup[]) => groups.some((g) => g.lines.some((l) => l.sides));

const Unavailable = ({ testid }: { testid: string }) => <p className="quiet-line" data-testid={testid}>{LINKS_UNAVAILABLE}</p>;

function ReleaseList({ groups, testid }: { groups: ReleaseGroup[]; testid: string }) {
  return (
    <ul className="today__groups">
      {groups.map((g) => (
        <li key={g.key} data-testid={testid} data-key={g.key}>
          <span className="today__name">{g.name}</span>: tests {num(g.lines.length, 0)} {g.lines.length === 1 ? "principle" : "principles"}.
          <ul>
            {g.lines.map((l) => (
              <li key={l.claim.v.id} data-claim={l.claim.v.id} data-fired={l.fired || undefined}>
                <ClaimLink claim={l.claim} /> <span className="today__result">{l.result}.</span>
                {l.sides && <> <Term id="sides">Sides differ</Term>: <span className="today__result" data-testid="sides-differ">{SIDES_RELEASE}</span></>}
              </li>
            ))}
          </ul>
        </li>
      ))}
    </ul>
  );
}

/**
 * The cards tied to a principle. In practice mode a card's lines stay hidden until that card's explanation is open
 * (a call, or "Show"), on the day page, in this browser: the same key the day page writes. Without JavaScript nothing
 * can be revealed, so nothing is hidden.
 */
function CardList({ groups, date, dayHref, testid }: { groups: CardGroup[]; date: string; dayHref: string | null; testid: string }) {
  return (
    <>
      <p className="today__count" data-testid={`${testid}-count`}>
        {cardsCount(groups.length)} Each shows here once you have called or shown that card on{" "}
        {dayHref ? <Link href={dayHref}>the day page</Link> : "the day page"}.
      </p>
      <ul className="today__groups">
        {groups.map((g) => (
          <li key={g.card} data-testid={testid} data-why-card="" data-why-date={date} data-why-key={g.card}>
            <span className="today__name">{g.name}</span>:
            <ul>
              {g.lines.map((l, i) => (
                <li key={`${l.claim.v.id}-${i}`} data-claim={l.claim.v.id}>
                  <ClaimLink claim={l.claim} /> <span className="today__result">{sentenceStart(l.text)}</span>
                </li>
              ))}
            </ul>
          </li>
        ))}
      </ul>
    </>
  );
}

function Row({ term, testid, children }: { term: string; testid: string; children: ReactNode }) {
  return (
    <div className="today__row" data-testid={testid}>
      <dt>{term}</dt>
      <dd>{children}</dd>
    </div>
  );
}

/**
 * The board's close in one place: what fired, what is due or waiting, which windows are open, which principles the
 * day's releases tested, and which cards are tied to one. A kind with nothing to say draws nothing; a list the board
 * could not build says "Not available tonight." In practice mode a due principle's result waits (data-why-answer): the
 * line says only that it was due.
 */
export function TodayBlock({ claims, board, briefDates }: { claims: Claim[]; board: LibraryBoard; briefDates: ReadonlySet<string> }) {
  // Each claim once, under the first kind it belongs to (fired, due, waiting, window open), its other states in words.
  type Kind = "fired" | "due" | "waiting" | "open";
  const rows = claims.flatMap((c) => {
    const f = firing(c.entry, board.asof);
    const due = !!f.scored || (f.due && f.pending.length === 0);
    const kind: Kind | null = f.fired ? "fired" : due ? "due" : f.pending.length > 0 ? "waiting" : f.open.length > 0 ? "open" : null;
    if (!kind) return [];
    // Only an outcome waits in practice mode; still waiting for a figure, or not scored, says nothing of how it did.
    const said = due ? (f.scored ? triggerResult(f.scored, c.v.units) : "No result stored.") : null;
    const result = due && typeof f.scored?.hit === "boolean" ? said : null;
    const words = [
      result ? null : said,
      ...f.pending.map((t) => triggerResult(t, c.v.units)),
      f.open.length > 0 ? `Next closes ${mediumDate(f.open.map((t) => t.closes ?? t.date).sort()[0]!)}.` : null,
    ].filter((x): x is string => !!x);
    return [{ c, kind, result, words: words.join(" ") }];
  });
  const of = (k: Kind) => rows.filter((r) => r.kind === k);
  const kinds: [Kind, string][] = [
    ["fired", sentenceStart(board.triggered_note) ?? "Fired"], ["due", "Due at this close"], ["waiting", "Waiting for data"], ["open", "Windows open"],
  ];
  const releases: Links<ReleaseGroup> = releaseGroups(board, claims);
  const cards: Links<CardGroup> = cardGroups(board, claims);
  const any = rows.length > 0
    || releases.state === "error" || (releases.state === "list" && releases.items.length > 0)
    || cards.state === "error" || (cards.state === "list" && cards.items.length > 0);
  const dayHref = briefDates.has(board.asof) ? hrefFor({ kind: "day", date: board.asof }) : null;
  return (
    <section className="today" aria-labelledby="today-title" data-testid="today">
      <h2 id="today-title">At the close on {mediumDate(board.asof)}</h2>
      {!any ? (
        <p className="quiet-line">No principle’s condition held at this close, and none is waiting to be scored.</p>
      ) : (
        <dl className="today__list">
          {kinds.map(([k, term]) => of(k).length > 0 && (
            <Row key={k} term={term} testid={`today-${k}`}>
              <ul>
                {of(k).map(({ c, result, words }) => (
                  <li key={c.v.id} data-claim={c.v.id}>
                    <ClaimLink claim={c} />
                    {result && <> <span className="today__result" data-why-answer="">{result}</span></>}
                    {/* Under another heading the line has to say itself that it was due. */}
                    {result && k !== "due" && <span className="today__result practice-only">Due at this close.</span>}
                    {words && <> <span className="today__result">{words}</span></>}
                  </li>
                ))}
              </ul>
            </Row>
          ))}
          {releases.state === "error" && <Row term="Releases" testid="today-releases"><Unavailable testid="today-releases-error" /></Row>}
          {releases.state === "list" && releases.items.length > 0 && (
            <Row term="Releases" testid="today-releases">
              <ReleaseList groups={releases.items} testid="today-release" />
              <SizeText board={board} show={anySides(releases.items)} />
            </Row>
          )}
          {cards.state === "error" && <Row term="Cards" testid="today-cards"><Unavailable testid="today-cards-error" /></Row>}
          {cards.state === "list" && cards.items.length > 0 && (
            <Row term="Cards" testid="today-cards"><CardList groups={cards.items} date={board.asof} dayHref={dayHref} testid="today-card" /></Row>
          )}
        </dl>
      )}
    </section>
  );
}

/* ---------------------------------------------------------------- watched */

/** A reading's unit as the board gives it ("%" on the number, any other after a space); none given, none printed. */
const unitAfter = (u: string | null | undefined) => {
  const t = typeof u === "string" ? u.trim() : "";
  return t === "%" ? "%" : t ? ` ${t}` : "";
};

/** A tracker's or a slow claim's current reading: no hit rate, ever. */
export function WatchRow({ claim, watchText }: { claim: Claim; watchText: string | null }) {
  const { v } = claim;
  const e = claim.entry as WatchEntry | null;
  const r = e?.reading;
  const hist = r?.history_1y ?? [];
  const spark = sparkPath(hist, 240, 48);
  const vals = hist.map((h) => h.value).filter((x): x is number => typeof x === "number");
  return (
    <li className="claim claim--watch" id={`claim-${v.id}`} data-testid="watch-row" data-claim={v.id} data-kind={v.kind}>
      <h3 className="claim__title">{claimText(v)}</h3>
      {e?.error ? (
        <p className="strip__text">Not computed tonight: {e.error}</p>
      ) : !r ? (
        <p className="quiet-line">{e ? "No reading tonight." : "Tonight’s board isn’t available."}</p>
      ) : (
        <div className="watch">
          <div className="watch__now">
            <p>
              <span className="watch__value">{typeof r.value === "number" ? num(r.value, 2) : "n/a"}{unitAfter(r.units)}</span>{" "}
              <span className="watch__what">{e?.target_label ?? v.target_label}</span>
              {r.asof && <>, as of {mediumDate(r.asof)}</>}
              {r.stale && <> <span className="chip chip--provisional" data-testid="watch-stale">Not updated</span></>}
              {r.reason && <span className="watch__reason"> ({r.reason})</span>}
            </p>
            {r.with && (
              <p className="quiet-line">
                Beside it: {typeof r.with.value === "number" ? num(r.with.value, 2) : "n/a"}{unitAfter(r.with.units)} <code>{r.with.series}</code>
                {r.with.asof && <>, as of {mediumDate(r.with.asof)}</>}
                {r.with.stale && <> <span className="chip chip--provisional">Not updated</span></>}.
              </p>
            )}
            {typeof r.days_inverted_last_250 === "number" && (
              <p className="quiet-line">Inverted on {num(r.days_inverted_last_250, 0)} of the past 250 trading days.</p>
            )}
            {/* library/2: the rubric's own words for a watched entry; an older board, the reading's note. */}
            <p className="watch__note" data-testid="watch-note">{watchText ?? r.note ?? noteOf(claim) ?? "Watched, not scored: there is no hit rate for this principle."}</p>
          </div>
          {spark.d && (
            <svg className="watch__spark" viewBox="0 0 240 48" role="img"
              aria-label={`The past year: from ${num(vals[0], 2)} to ${num(vals[vals.length - 1], 2)}, between ${num(Math.min(...vals), 2)} and ${num(Math.max(...vals), 2)}.`}>
              {spark.zeroY !== null && <line x1="0" x2="240" y1={spark.zeroY} y2={spark.zeroY} className="watch__zero" />}
              <path d={spark.d} className="watch__line" />
            </svg>
          )}
        </div>
      )}
      {(v.chain?.steps ?? []).length > 0 && (
        <details className="claim__chain">
          <summary>Why it should work</summary>
          <ChainSteps claim={claim} />
        </details>
      )}
    </li>
  );
}

/* ---------------------------------------------------------------- detail */

/**
 * "If <chain_if>:", then each step in order, joined by a drawn connector. A step that names an instrument and a sign
 * says which way it goes ("up" / "down"): a label for the stored sign, nothing more.
 */
export function ChainSteps({ claim }: { claim: Claim }) {
  const c = claim.v.chain;
  const steps = c?.steps ?? [];
  return (
    <div className="chain-steps" data-testid="chain">
      {c?.chain_if && <p className="chain-steps__if">If {c.chain_if}:</p>}
      <ol className="chain-steps__list">
        {steps.map((s, i) => (
          <li key={i} className="chain-steps__step">
            <span>{s.text}</span>
            {s.instrument && (s.sign === 1 || s.sign === -1) && (
              <span className="chain-steps__sign" data-sign={s.sign}>{s.instrument} {s.sign === 1 ? "up" : "down"}</span>
            )}
          </li>
        ))}
      </ol>
    </div>
  );
}

const W = 480, H = 220, L = 52, R = 8, T = 18, B = 28;
const time = (d: string) => Date.parse(`${d.slice(0, 10)}T00:00:00Z`);

/**
 * Each case's move over time, in the claim's units, around a zero line, with the expected side named on its half. A
 * case went the expected way when it sits on that side (the stored `hit`; the colour, blue for up moves and orange
 * for down, only repeats it). History cases are filled, since-added hollow, split by a rule at the day it was added.
 * A history over 150 cases is drawn from its stored quantiles as a distribution, since-added cases still over time.
 */
export function CasesChart({ claim, asof }: { claim: Claim; asof: string | null }) {
  const cs = casesOf(claim);
  const side = expectSide(claim);
  const units = claim.v.units;
  const h = cs.history.outcomes ?? [], s = cs.since.outcomes;
  const q = cs.history.quantiles;
  const pts: { o: Outcome; since: boolean }[] = [
    ...h.filter((o) => typeof o.move === "number").map((o) => ({ o, since: false })),
    ...s.filter((o) => typeof o.move === "number").map((o) => ({ o, since: true })),
  ];
  const moves = [...pts.map((p) => p.o.move as number), ...(q ? q.values : []), 0];
  const lo = Math.min(...moves), hi = Math.max(...moves);
  const pad = (hi - lo || 1) * 0.08;
  const y0 = lo - pad, y1 = hi + pad;
  const y = (v: number) => T + (1 - (v - y0) / (y1 - y0)) * (H - T - B);
  // With quantiles the history is a distribution in its own band at the left; time runs over the rest.
  const band = q ? 80 : 0;
  const added = claim.v.added;
  const dates = [...pts.map((p) => p.o.date), ...(q ? [added] : []), ...(asof ? [asof] : [])].map(time).filter(Number.isFinite);
  const t0 = Math.min(...dates), t1 = Math.max(...dates);
  const x = (d: string) => L + band + ((time(d) - t0) / ((t1 - t0) || 1)) * (W - L - R - band);
  const zero = y(0);
  const expTop = side?.sign === 1;
  const year = (t: number) => new Date(t).getUTCFullYear();
  const label = `Each case’s move${side ? `; expected ${side.words}` : ""}. `
    + `${q ? `History (${num(cs.history.n, 0)} cases) as a distribution; ` : `${num(h.length, 0)} history cases, filled; `}`
    + `${num(s.length, 0)} since added, hollow. The cases are listed in the table below.`;
  return (
    <figure className="cases" data-testid="cases-chart" data-quantiles={q ? "" : undefined}>
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={label} className="cases__svg">
        {side && (
          <>
            <rect x={L} width={W - L - R} y={expTop ? T : zero} height={expTop ? zero - T : H - B - zero} className="cases__expected" />
            <text x={W - R - 4} y={expTop ? T + 14 : H - B - 6} textAnchor="end" className="cases__side" data-testid="cases-side">
              expected: {side.words}
            </text>
          </>
        )}
        <line x1={L} x2={W - R} y1={zero} y2={zero} className="cases__zero" />
        <text x={L - 6} y={zero + 4} textAnchor="end" className="cases__axis">0</text>
        {/* The largest and smallest moves, labelled where they sit (the plot is padded beyond them); none on zero. */}
        {Math.abs(y(hi) - zero) >= 12 && (
          <text x={L - 6} y={y(hi) + 4} textAnchor="end" className="cases__axis" data-testid="cases-max">{moveText(hi, units)}</text>
        )}
        {Math.abs(y(lo) - zero) >= 12 && (
          <text x={L - 6} y={y(lo) + 4} textAnchor="end" className="cases__axis" data-testid="cases-min">{moveText(lo, units)}</text>
        )}
        {Number.isFinite(t0) && <text x={L + band} y={H - 8} className="cases__axis">{year(t0)}</text>}
        {Number.isFinite(t1) && <text x={W - R} y={H - 8} textAnchor="end" className="cases__axis">{year(t1)}</text>}
        {!q && Number.isFinite(time(added)) && time(added) > t0 && time(added) < t1 && (
          <g data-testid="cases-added">
            <line x1={x(added)} x2={x(added)} y1={T} y2={H - B} className="cases__added" />
            <text x={x(added) + 4} y={H - B - 6} className="cases__axis">Added {mediumDate(added)}</text>
          </g>
        )}
        {q && (
          <g data-testid="cases-quantiles" className="cases__dist">
            {(() => {
              const v = q.values, at = (p: number) => v[q.at.indexOf(p)];
              const cx = L + band / 2;
              const [p5, p25, p50, p75, p95] = [at(5), at(25), at(50), at(75), at(95)];
              return (
                <>
                  {typeof p5 === "number" && typeof p95 === "number" && <line x1={cx} x2={cx} y1={y(p95)} y2={y(p5)} className="cases__q90" />}
                  {typeof p25 === "number" && typeof p75 === "number" && <line x1={cx} x2={cx} y1={y(p75)} y2={y(p25)} className="cases__q50" />}
                  {typeof p50 === "number" && <line x1={cx - 9} x2={cx + 9} y1={y(p50)} y2={y(p50)} className="cases__qmed" />}
                  <circle cx={cx} cy={y(v[0]!)} r="3" className="cases__qend" />
                  <circle cx={cx} cy={y(v[v.length - 1]!)} r="3" className="cases__qend" />
                  <text x={cx} y={H - 8} textAnchor="middle" className="cases__axis">History</text>
                </>
              );
            })()}
            <line x1={L + band} x2={L + band} y1={T} y2={H - B} className="cases__added" />
          </g>
        )}
        {pts.map(({ o, since }, i) => {
          const m = o.move as number;
          // Its mark follows the move as the table beside the chart prints it: one that prints as zero is the flat mark.
          const sign = printedSign(m, moveDigits(units));
          return (
            <circle key={i} cx={x(o.date)} cy={y(m)} r="4"
              className={`cases__pt cases__pt--${sign > 0 ? "up" : sign < 0 ? "down" : "flat"}${since ? " cases__pt--since" : ""}`}
              data-since={since || undefined} data-hit={o.hit === true ? "" : undefined} />
          );
        })}
      </svg>
      {q && <figcaption className="quiet-line" data-testid="cases-quantile-note">{QUANTILE_NOTE}</figcaption>}
    </figure>
  );
}

/** Which cases the table shows. `yes` and `no` are the stored `hit`; a case that is not scored is only under "All". */
const CASES_SHOWN = [
  { value: "all", label: "All", none: null },
  { value: "yes", label: "Went the expected way", none: "No scored case listed here went the expected way." },
  { value: "no", label: "Did not", none: "No scored case listed here went any other way." },
] as const;
const hitKey = (o: Outcome) => (o.hit === true ? "yes" : o.hit === false ? "no" : "none");

/**
 * Each stored case, newest first. The choice above the table is radios and CSS (.cases__table in globals.css), like
 * the past cases' own: no script, no reload, nothing to wait for.
 */
function CasesTable({ claim, briefDates }: { claim: Claim; briefDates: ReadonlySet<string> }) {
  const cs = casesOf(claim);
  const rows = [
    ...cs.since.outcomes.map((o) => ({ o, sample: "Since added" })),
    ...(cs.history.outcomes ?? []).map((o) => ({ o, sample: "History" })),
  ].sort((a, b) => (a.o.date < b.o.date ? 1 : a.o.date > b.o.date ? -1 : 0));
  if (rows.length === 0) return null;
  const has = new Set<string>(["all", ...rows.map((r) => hitKey(r.o))]);
  return (
    <details className="cases__table" data-testid="cases-table">
      <summary>The cases as a table</summary>
      {cs.history.quantiles && <p className="quiet-line">The history’s cases are not stored one by one; these are the cases since added.</p>}
      <fieldset className="choice cases__show" data-testid="cases-show">
        <legend>Show</legend>
        {CASES_SHOWN.map((c) => (
          <label key={c.value} className="choice__item">
            <input type="radio" name="cases-show" value={c.value} defaultChecked={c.value === "all"} data-empty={has.has(c.value) ? undefined : ""} />
            {c.label}
          </label>
        ))}
      </fieldset>
      {CASES_SHOWN.map((c) => c.none && !has.has(c.value) && (
        <p key={c.value} className="cases__none" data-none={c.value} data-testid="cases-show-none">{c.none}</p>
      ))}
      <table>
        <thead>
          <tr><th scope="col">Date</th><th scope="col">Sample</th><th scope="col" className="n">Move</th><th scope="col">Went the expected way</th></tr>
        </thead>
        <tbody>
          {rows.map(({ o, sample }) => (
            <tr key={`${sample}-${o.date}`} data-held={hitKey(o)}>
              <th scope="row">{briefDates.has(o.date) ? <Link href={hrefFor({ kind: "day", date: o.date })}>{mediumDate(o.date)}</Link> : mediumDate(o.date)}</th>
              <td>{sample}</td>
              <td className="n">{moveText(o.move, claim.v.units)}</td>
              <td>{o.hit === true ? "yes" : o.hit === false ? "no" : "not scored"}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </details>
  );
}

/** One regime block: the history's rows, then since added's, each on the shared axis; never mixed. */
function RegimeBlock({ name, history, since, today }: { name: string; history: RegimeBucket[]; since: RegimeBucket[]; today: string | null }) {
  const group = (title: string, rows: RegimeBucket[], hollow: boolean) => rows.length > 0 && (
    <tbody role="rowgroup">
      <tr role="row"><th scope="colgroup" colSpan={2} role="columnheader" className="regimes__group">{title}</th></tr>
      {rows.map((b) => {
        const l = regimeLine(b);
        return (
          <tr key={b.id} role="row" data-today={b.id === today || undefined} data-testid="regime-row">
            <th scope="row" role="rowheader">{b.detail ?? b.label}{b.id === today && <span className="regimes__today"> (today)</span>}</th>
            <td role="cell" className="claim-track">
              <div className="track__line">
                <p className="track__words"><span className="track__text">{l.text}</span></p>
                {l.dot !== null && <Marks line={{ dot: l.dot, tick: null, ci50: l.ci50, ci95: l.ci95 }} hollow={hollow} />}
              </div>
            </td>
          </tr>
        );
      })}
    </tbody>
  );
  return (
    <table className="claims-table regimes" role="table">
      <caption className="regimes__name">{capFirst(name.replace(/_/g, " "))}</caption>
      <thead role="rowgroup" className="visually-hidden">
        <tr role="row"><th scope="col" role="columnheader">Condition at the trigger</th><th scope="col" role="columnheader">How often it held</th></tr>
      </thead>
      {group("History (in-sample)", history, false)}
      {group("Since added (out of sample)", since, true)}
    </table>
  );
}

/**
 * The claim in full: what it says, why, how often it held, its cases, when it fails, by conditions, where it fired.
 * In practice mode it opens with what it says; why it should work, how often it held and when it fails each wait behind
 * their own Show. Everything else that tells the record (data-why-with="record") opens with "How often it held".
 */
export function ClaimDetail({ claim, board, asof, briefDates, showP }: {
  claim: Claim; board: LibraryBoard | null; asof: string | null; briefDates: ReadonlySet<string>; showP: boolean;
}) {
  const { v } = claim;
  const e = isForward(claim.entry ?? undefined) ? (claim.entry as ForwardEntry) : null;
  const hist = historyOf(claim), since = sinceOf(claim);
  const t = claimTracks(claim, asof !== null);
  const hb = hist?.by_regime ?? {}, sb = since?.by_regime ?? {};
  const blocks = [...new Set([...Object.keys(hb), ...Object.keys(sb)])];
  const cs = casesOf(claim);
  const side = expectSide(claim);
  // The median, the middle half and p are on the version's own row (and since added's panel), as stored.
  const hv = panelView(v.history, v.units), sv = since ? panelView(since, v.units) : null;
  const spread = hv.kind === "scored" ? hv.spread : null;
  const pHist = showP && hv.kind === "scored" ? hv.p : null;
  const pSince = showP && sv?.kind === "scored" ? sv.p : null;
  const myReleases = board ? releaseGroups(board, [claim]) : ({ state: "none" } as const);
  const myCards = board ? cardGroups(board, [claim]) : ({ state: "none" } as const);
  const readings = e?.today_reading ?? [];
  // How far a figure can be trusted is said on this view, never only in a popover: by the board's or the version's
  // stored note where one is printed here, else by the glossary entry's caveat. Never both.
  const versionNote = noteOf(claim);
  const rangesDrawn = !!(hist?.ci95 || since?.ci95);
  const surpriseShown = readings.some((r) => r.series.startsWith("surprise:"));
  // Where a p-value would be, the board's reason there is none (a panel with a rate only).
  const pReasons = [pReason("history", hist), pReason("since", since)].filter((x): x is string => !!x);
  const drawn = (cs.history.outcomes ?? []).some((o) => typeof o.move === "number") || cs.history.quantiles !== null
    || cs.since.outcomes.some((o) => typeof o.move === "number");
  return (
    <article className="claim-detail" aria-labelledby="panel-title" data-testid="claim-detail" data-claim={v.id}>
      {/* a. What it says. */}
      <h2 id="panel-title" tabIndex={-1}>{claimText(v)}</h2>
      <RowNotes claim={claim} asof={asof} />
      <dl className="claim__terms" data-testid="claim-terms" data-part="a">
        <div><dt>Measures</dt><dd>{v.target_label}</dd></div>
        {v.spec_text && <div><dt>Tested as</dt><dd>{v.spec_text}</dd></div>}
      </dl>
      <PrinciplesPractice at="principle" />

      {/* b. Why it should work. */}
      {(v.chain?.steps ?? []).length > 0 && (
        <section aria-labelledby="claim-chain" data-testid="detail-chain" data-part="b">
          <h3 id="claim-chain" tabIndex={-1}>Why it should work</h3>
          <OnceGate part="chain" what="why it should work" focusId="claim-chain"><ChainSteps claim={claim} /></OnceGate>
        </section>
      )}

      {/* c. How often it held. */}
      <section aria-labelledby="claim-held" data-testid="detail-held" data-part="c">
        <h3 id="claim-held" tabIndex={-1}>How often it held</h3>
        <OnceGate part="record" what="how often it held" focusId="claim-held">
          {(countSentence(hist) || baseSentence(hist)) && (
            <p data-testid="count-sentence">{[countSentence(hist), baseSentence(hist)].filter(Boolean).join(" ")}</p>
          )}
          {spread && <p className="quiet-line" data-testid="detail-spread">{spread}</p>}
          <div className="claim-track claim-track--wide">
            <TrackRow line={t.history} which="history" testid="track-history" />
            <TrackRow line={t.since} which="since" testid="track-since" />
          </div>
          {/* Each sample's own unscored dates, under its own label: never one list. */}
          {([["history", hist], ["since", since]] as const).map(([k, p]) => (p?.unscored ?? []).length > 0 && (
            <p key={k} className="quiet-line" data-testid={`unscored-${k}`}>
              {k === "history" ? "History" : "Since added"}, not scored: {p!.unscored!.map((u) => `${mediumDate(u.date)} (${u.reason})`).join("; ")}.
            </p>
          ))}
          {board?.interval_note
            ? <p className="quiet-line" data-testid="interval-note">{board.interval_note}</p>
            : rangesDrawn && <p className="quiet-line" data-testid="interval-caveat">{caveatOf("ranges")}</p>}
          {board?.base_rate_note && <p className="quiet-line" data-testid="base-rate-note">{board.base_rate_note}</p>}
          {/* p is never shown bare: beside the board's note on testing many principles, else the entry's caveat. */}
          {(pHist || pSince) && (
            <p className="quiet-line" data-testid="multiple-testing">
              {board?.multiple_testing_note || caveatOf("p-value")}{" "}
              <Term id="p-value">p-values</Term>:{" "}
              <span className="detail__p" data-testid="p-value">
                {pHist && <>History: {pHist}</>}{pHist && pSince ? " " : ""}{pSince && <>Since added: {pSince}</>}
              </span>
            </p>
          )}
          {pReasons.length > 0 && <p className="quiet-line" data-testid="p-reason">{pReasons.join(" ")}</p>}
        </OnceGate>
      </section>

      {/* d. The cases. */}
      <section aria-labelledby="claim-cases" data-testid="detail-cases" data-part="d" data-why-with="record">
        <h3 id="claim-cases">The cases</h3>
        {cs.none ? (
          <p className="quiet-line" data-testid="cases-none">{cs.none === NO_CASES_TEXT ? cs.none : `Not drawn: ${cs.none}.`}</p>
        ) : !drawn ? (
          <p className="quiet-line" data-testid="cases-none">No cases yet.</p>
        ) : (
          <>
            {!side && <p className="quiet-line">The expected side isn’t stored for this principle, so it isn’t marked.</p>}
            <CasesChart claim={claim} asof={asof} />
            <CasesTable claim={claim} briefDates={briefDates} />
          </>
        )}
      </section>

      {/* e. When it fails: right under the cases that failed. */}
      {v.fails_when && (
        <section aria-labelledby="claim-fails" data-testid="detail-fails" data-part="e">
          <h3 id="claim-fails" tabIndex={-1}>When it fails</h3>
          <OnceGate part="fails" what="when it fails" focusId="claim-fails"><p data-testid="fails-when">{v.fails_when}</p></OnceGate>
        </section>
      )}

      {/* f. By market conditions. */}
      {blocks.length > 0 && (
        <section aria-labelledby="claim-regimes" data-testid="claim-regimes" data-part="f" data-why-with="record">
          <h3 id="claim-regimes">By market conditions</h3>
          <p className="quiet-line">How often it held in each condition, by sample. Under 20 cases no rate is shown.</p>
          {blocks.map((b) => (
            <RegimeBlock key={b} name={b} history={hb[b] ?? []} since={sb[b] ?? []} today={e?.regime_today?.[b]?.id ?? null} />
          ))}
        </section>
      )}

      {/* g. Where it fired. */}
      <section aria-labelledby="claim-where" data-testid="detail-where" data-part="g" data-why-with="record">
        <h3 id="claim-where">Where it fired</h3>
        {readings.map((r) => (
          <p key={r.series} data-testid="claim-reading" data-sides-differ={sidesDiffer(r) || undefined}>{readingLine(r)}</p>
        ))}
        {surpriseShown && !versionNote && <p className="quiet-line" data-testid="surprise-caveat">{caveatOf("surprise")}</p>}
        {e && (e.last5 ?? []).length > 0 ? (
          <table data-testid="claim-last5">
            <caption className="visually-hidden">The last five times it fired</caption>
            <thead>
              <tr><th scope="col">Fired</th><th scope="col">Sample</th><th scope="col">Result</th></tr>
            </thead>
            <tbody>
              {e.last5!.map((tr) => (
                <tr key={`${tr.date}-${tr.panel}`} data-state={tr.state}>
                  <th scope="row">
                    {briefDates.has(tr.date) ? <Link href={hrefFor({ kind: "day", date: tr.date })} data-testid="last5-day">{mediumDate(tr.date)}</Link> : mediumDate(tr.date)}
                  </th>
                  <td>{tr.panel === "history" ? "History (in-sample)" : "Since added"}</td>
                  <td>{triggerResult(tr, v.units)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : (
          <p className="quiet-line">It has not fired in the stored record.</p>
        )}
        {myReleases.state === "list" && myReleases.items.length > 0 && (
          <div data-testid="detail-releases"><ReleaseList groups={myReleases.items} testid="detail-release" /></div>
        )}
        {/* The panel is a view of its own (a modal over the index): the rule is said once here as well. */}
        <SizeText board={board} show={readings.some(sidesDiffer) || (myReleases.state === "list" && anySides(myReleases.items))} />
        {myReleases.state === "error" && <p className="quiet-line" data-testid="detail-releases-error">Releases: {LINKS_UNAVAILABLE.toLowerCase()}</p>}
        {myCards.state === "list" && myCards.items.length > 0 && board && (
          <div data-testid="detail-cards">
            <CardList groups={myCards.items} date={board.asof} dayHref={briefDates.has(board.asof) ? hrefFor({ kind: "day", date: board.asof }) : null} testid="detail-card" />
          </div>
        )}
        {myCards.state === "error" && <p className="quiet-line" data-testid="detail-cards-error">Cards: {LINKS_UNAVAILABLE.toLowerCase()}</p>}
      </section>

      {versionNote && <p className="quiet-line" data-why-with="record" data-testid="version-note">{versionNote}</p>}

      {claim.older.length > 0 && (
        <section aria-labelledby="claim-older" data-testid="claim-older" data-why-with="record">
          <h3 id="claim-older">Earlier versions</h3>
          <ul>
            {claim.older.map((o) => (
              <li key={o.version}>
                Version {num(o.version, 0)}, added {mediumDate(o.added)}: {claimText(o)}{" "}
                <span className="quiet-line">{panelView(o.history, o.units, o.history_error).text}</span>
              </li>
            ))}
          </ul>
        </section>
      )}
    </article>
  );
}
