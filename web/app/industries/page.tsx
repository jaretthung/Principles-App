import type { ReactNode } from "react";
import type { Metadata } from "next";
import Link from "next/link";
import { forReader } from "@/components/ForReader";
import { configOrError } from "@/lib/config";
import { listBriefs } from "@/lib/briefs";
import { boardCards } from "@/lib/board-cards";
import { BRIEF_DAYS, readIndustries } from "@/lib/boards-read";
import { delta, longDate, num } from "@/lib/format";
import { fundRowId, hrefFor } from "@/lib/entities";
import {
  DRIVERS, GROUP_TEXT, LOW_R2, OVERLAP_TEXT, RETURN_HEAD, SCORED_KEYS, OTHER_LENGTH_TEXT, UNRANKED_TEXT, WINDOWS, basisText, betaText,
  closesWords, columnHistory, driverGroups, driverTodayText, driverTypicalText, fieldText, greyRule, grouped, hasCloses, hasDriverView,
  hasScores, isScored, levelsWords, listedMissing, missingText, pctileText, targetText,
  pricePath, queryHref, r2Percent, rarityAt, rarityWords, readQuery, retText, returnKeys, sensState, sessionDay, sensWords, sessionsRange, shownAgainst, shownColumn, shownQuery, unitParts, unitWords, unusualCell,
  unusualNotes, unusualWords, windowN, windowText, withUnit, signAttr, UNIT_DIGITS, BETA_DIGITS, PER_TYPICAL_DIGITS, type Driver, type DriverRow, type Fund, type Ratio, type GreyRule, type IndustryBoard, type Query, type SensState,
  type ReturnKey,
} from "@/lib/industries";
import { LinkPending } from "@/components/LinkPending";
import { ScrollBox } from "@/components/ScrollBox";
import { WideFold } from "@/components/WideFold";
import { sentenceStart } from "@/lib/library";
import { spansOf } from "@/lib/spans";
import { Term } from "@/components/Term";
import { caveatOf } from "@/lib/glossary";

export function generateMetadata(): Metadata {
  return { title: "error" in configOrError() ? "Not set up" : "Industries and commodities" };
}

type Props = { searchParams: Promise<{ view?: string; sort?: string; window?: string; driver?: string; fund?: string; from?: string; column?: string; against?: string }> };

// A non-breaking hyphen: a narrow column must not split "10-" from "year".
const DRIVER_HEAD: Record<string, string> = { y10: "10\u2011year yield", oil: "Oil", dollar: "Dollar", credit: "Credit" };
/** The column head for each driver, by driver id, opening its glossary entry; oil needs none. */
const DRIVER_COL: Record<string, React.ReactNode> = {
  y10: <Term id="treasury-yield">{DRIVER_HEAD.y10}</Term>,
  oil: DRIVER_HEAD.oil,
  dollar: <Term id="dollar-index">{DRIVER_HEAD.dollar}</Term>,
  credit: <Term id="credit-row">{DRIVER_HEAD.credit}</Term>,
};

/** A toggle made of links: it works without script and keeps its place in the URL. */
function Toggle({ label, options, wide }: { label: string; options: { href: string; text: string; on: boolean }[]; wide?: boolean }) {
  return (
    <nav className={wide ? "toggle toggle--four" : "toggle"} aria-label={label}>
      {options.map((o) => (
        <Link key={o.href} href={o.href} scroll={false} className="toggle__opt" aria-current={o.on ? "true" : undefined}>{o.text}<LinkPending /></Link>
      ))}
    </nav>
  );
}

/**
 * A table with too little room for all its columns, which is large text on a phone, shows one beside the names, and
 * these links say which and pick another. Where the columns fit (.onecol in globals.css says how much room that is) all
 * of them are there and the links are not. A column not shown is marked data-off by the table's cells.
 */
function OneColumn({ label, shown, columns, children }: {
  label: string; shown: string; columns: { key: string; text: string; href: string }[]; children: ReactNode;
}) {
  const i = columns.findIndex((c) => c.key === shown);
  return (
    <div className="onecol">
      <nav className="onecol__switch" aria-label={label} data-testid="column-switch">
        <p>Showing {columns[i]!.text}, column {i + 1} of {columns.length}.</p>
        {/* Always in the same order, so the link just used stays where it is, with the focus on it. */}
        <ul>
          {columns.map((c) => (
            <li key={c.key}><Link href={c.href} scroll={false} aria-current={c.key === shown ? "true" : undefined}>{c.text}<LinkPending /></Link></li>
          ))}
        </ul>
      </nav>
      {children}
    </div>
  );
}

/** A ratio's past year of levels: a line on its own scale, and its first and last stored levels in words. */
function RatioYear({ r, board }: { r: Ratio; board: IndustryBoard }) {
  const words = levelsWords(r, board);
  if (!words) return null;
  const { d, last } = pricePath(r.levels_1y!, 160, 28);
  return (
    <div className="ratio__year" data-testid="ratio-year">
      <svg className="spark" width="166" height="34" viewBox="-3 -3 166 34" aria-hidden="true" focusable="false">
        <path d={d} />
        {last && <circle cx={last.x} cy={last.y} r="2.5" />}
      </svg>
      <p className="ratio__year-words"><span className="visually-hidden">The ratio over the past year: </span>{words}</p>
    </div>
  );
}

function Ratios({ board }: { board: IndustryBoard }) {
  return (
    <section aria-labelledby="ratios-title" data-testid="ratios">
      <h2 id="ratios-title">Signal ratios</h2>
      <p className="quiet-line">One fund’s price over another’s: which side the market has favoured.</p>
      <ul className="ratios">
        {board.ratios.map((r) => (
          <li key={r.id} className="ratio" data-testid="ratio" data-ratio={r.id}>
            <p className="ratio__label">{r.label}</p>
            <p className="ratio__chg">{withUnit(r.chg_20d, board.units.chg_20d)} <span className="ratio__unit">over 20 <Term id="session">sessions</Term></span></p>
            {typeof r.pctile_1y === "number" ? (
              <div className="ratio__bar" aria-hidden="true"><span style={{ left: `${r.pctile_1y}%` }} /></div>
            ) : null}
            <p className="ratio__pct">{pctileText(r)}</p>
            <p className="ratio__level">Level {num(r.level, 4)}, {board.units.level ?? "as of this snapshot"}</p>
            <RatioYear r={r} board={board} />
            {(r.read_as || r.also_moves_with) && (
              <details className="ratio__read" data-testid="ratio-read">
                <summary>How this is commonly read</summary>
                {board.read_as_note && <p className="ratio__note">{board.read_as_note}</p>}
                {r.read_as && <p>{r.read_as}</p>}
                {r.also_moves_with && <p>{r.also_moves_with}</p>}
              </details>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}

/** A return column's head; in the "How unusual" view it says what the main figure is, and sorts only where the counts rank. */
function SortHead({ k, q, unit, sortable, off }: { k: ReturnKey; q: Query; unit: string; sortable: boolean; off?: "" }) {
  const on = q.sort === k;
  const unusual = q.view === "unusual";
  // A no-break space keeps "1 day" whole in a narrow column; "Year to date" may wrap.
  const name = RETURN_HEAD[k].replace(/^(\d+) /, "$1\u00a0");
  const what = unusual ? "days as extreme" : null;
  return (
    // Counts run fewest first (most unusual first): ascending; returns run largest first: descending.
    <th scope="col" className="n" data-off={off} aria-sort={on ? (unusual ? "ascending" : "descending") : undefined}>
      {sortable ? (
        <Link href={queryHref(q, { sort: on ? null : k, column: k }, "#returns-title")} scroll={false} className="sort">
          {name}{on && <span aria-hidden="true"> ↓</span>}
          <span className="visually-hidden">
            {what ? `, ${what}` : ""}
            {on ? ", sorted " : ", select to sort "}{unusual ? "most unusual first" : "largest first"}{on ? "; select to undo" : ""}
          </span>
          <LinkPending />
        </Link>
      ) : (
        <>{name}{what && <span className="visually-hidden">, {what}</span>}</>
      )}
      {/* In the "How unusual" view, what the main figure is, under the head; the screen reader hears it with the name. */}
      {what && <span className="funds__unit" aria-hidden="true">{what}</span>}
      {/* On a phone the unit moves from each cell to its own line here, as the sensitivities' units sit under their
          heads; a screen reader still hears it in each cell. One unit per column: the board gives one unit per view. */}
      {!unusual && unit && <span className="funds__unit funds__unit--narrow" aria-hidden="true">{unit}</span>}
    </th>
  );
}

/**
 * A fund's name; on the row a link asked for, the board's date under it, so the reader knows which day it is from,
 * and, when the link sat on another day, that this is not that day.
 */
/** `card`: the card this fund leads on the board's day. The link's name starts with the words seen, then says which. */
function NameCell({ f, target, card }: { f: Fund; target?: string; card?: { date: string; id: string } }) {
  return (
    <th scope="row" role="rowheader" className="fund">
      <span className="fund__label">{f.label}</span> <span className="fund__ticker">{f.ticker}</span>
      {f.basis_stale && <> <span className="chip chip--provisional" data-testid="basis-stale"><Term id="old-price-basis">Old price basis</Term></span></>}
      {target && <span className="fund__target" data-testid="fund-target">{target}</span>}
      {card && (
        <Link className="fund__card" href={hrefFor({ kind: "card", ...card })} prefetch={false} data-testid="fund-card">
          Card for this day<span className="visually-hidden"> ({f.ticker}, {longDate(card.date)})</span><LinkPending />
        </Link>
      )}
    </th>
  );
}

const SPARK_W = 96, SPARK_H = 24;

/** The fund's closes over the board's 60 sessions, on its own scale, in one ink; read aloud as two stored closes. */
function SparkCell({ f, board }: { f: Fund; board: IndustryBoard }) {
  const words = closesWords(f, board);
  const { d, last } = words ? pricePath(f.closes_60!, SPARK_W, SPARK_H) : { d: "", last: null };
  return (
    <td className="funds__spark" data-testid="fund-spark" data-stale={f.basis_stale ? "" : undefined}>
      {d && last ? (
        <svg className="spark" viewBox={`-3 -3 ${SPARK_W + 6} ${SPARK_H + 6}`} width={SPARK_W + 6} height={SPARK_H + 6} aria-hidden="true" focusable="false">
          <path d={d} />
          <circle cx={last.x} cy={last.y} r="2.5" />
        </svg>
      ) : (
        <span className="sens__few" aria-hidden="true">not available</span>
      )}
      <span className="visually-hidden">
        {words ? `${words}${f.basis_stale ? " On an old price basis." : ""}` : "Closes over the past sessions: not available."}
      </span>
    </td>
  );
}

/** One return cell: the stored return, or in the "How unusual" view the stored count with the return under it. */
function ReturnCell({ f, k, q, unit, n, marks = false, off }: {
  f: Fund; k: ReturnKey; q: Query; unit: string; n: number | undefined; marks?: boolean; off?: "";
}) {
  if (q.view !== "unusual") {
    const x = (q.view === "rel" ? f.rel_spy : f.ret)[k];
    const [fig, u] = unitParts(x, unit);
    return (
      <td className="n" data-off={off} data-sign={signAttr(x, UNIT_DIGITS)}>
        {fig}{u && <span className="funds__u">{u}</span>}
      </td>
    );
  }
  const s = isScored(k) ? f.score?.[k] : null;
  const ret = withUnit(f.ret[k], unit);
  const at = marks ? rarityAt(s, (why) => console.warn(`[industries] ${f.ticker} ${k}: ${why}, no mark`)) : null;
  return (
    <td className="n unusual" data-off={off} data-state={f.basis_stale ? "stale" : s ? undefined : "na"} data-testid="unusual-cell">
      <span aria-hidden="true">
        {unusualCell(s, n)}
        <span className="unusual__ret">{ret}</span>
        {/* In the cell's bottom padding: no row is taller for it. */}
        {at !== null && <span className="rarity" data-testid="rarity" data-at={at}><span className="rarity__at" style={{ left: `${at * 100}%` }} /></span>}
      </span>
      <span className="visually-hidden">
        {`${ret}; ${unusualWords(s)}${at !== null ? `; ${rarityWords(at)}` : ""}${f.basis_stale ? "; on an old price basis" : ""}`}
      </span>
    </td>
  );
}

function Returns({ board, q, date, cards }: { board: IndustryBoard; q: Query; date: string; cards: ReadonlyMap<string, string> }) {
  const groups = grouped(board.funds, q);
  const unusual = q.view === "unusual";
  // The rarity mark needs its legend: only on a board that says what a percentile is.
  const marks = unusual && typeof board.score_text === "string" && board.score_text.trim() !== "";
  const unit = q.view === "rel" ? board.units.rel_spy : board.units.ret;
  const scores = hasScores(board);
  const spark = hasCloses(board);
  const range = spark ? sessionsRange(board) : null;
  const hist = new Map(SCORED_KEYS.map((k) => [k, columnHistory(board.funds, k)] as const));
  const sortable = (k: ReturnKey) => !unusual || (isScored(k) && hist.get(k)!.rankable);
  const unranked = unusual && SCORED_KEYS.some((k) => !hist.get(k)!.rankable);
  // Sorted on a column where some count is over a history of another length: that fund is listed last, and why.
  const otherLength = unusual && q.sort !== null && isScored(q.sort) && hist.get(q.sort)!.uneven;
  // Year to date has no score: the "How unusual" view leaves its column out and says so once.
  const keys = returnKeys(q.view);
  const shown = shownColumn(q);
  const off = (k: ReturnKey) => (k === shown ? undefined : "");
  const cols = 1 + keys.length + (spark ? 1 : 0);
  const notes = board.funds.flatMap((f) => [
    ...(basisText(f) ? [`${f.label} (${f.ticker}): ${basisText(f)}`] : []),
    ...(f.missing ?? []).map((m) => `${f.label} (${f.ticker}), ${fieldText(m.field)}: ${m.reason}.`),
  ]);
  return (
    <section aria-labelledby="returns-title" data-testid="returns">
      <h2 id="returns-title" tabIndex={-1}>Returns</h2>
      <Toggle label="Returns shown" options={[
        { href: queryHref(q, { view: "abs" }, "#returns-title"), text: "Own return", on: q.view === "abs" },
        { href: queryHref(q, { view: "rel" }, "#returns-title"), text: "Against the S&P 500", on: q.view === "rel" },
        ...(scores ? [{ href: queryHref(q, { view: "unusual" }, "#returns-title"), text: "How unusual", on: unusual }] : []),
      ]} />
      <p className="quiet-line">
        {unusual
          ? <>For each fund’s move over 1, 5 and 20 days: its <Term id="days-as-extreme">days as extreme</Term>, counting moves up or down. Its return is under each count. Year to date is not scored.</>
          : q.view === "rel"
            ? <>Each fund’s return <Term id="vs-spx">against the S&amp;P 500</Term>, in {unitWords(board.units.rel_spy)}.</>
            : `Each fund’s return, in ${unitWords(board.units.ret)}.`}
        {q.sort ? ` Sorted by ${RETURN_HEAD[q.sort].toLowerCase()}, ${unusual ? "most unusual" : "largest"} first, within each group.` : ""}
      </p>
      <OneColumn label="Column of Returns shown" shown={shown}
        columns={keys.map((k) => ({ key: k, text: RETURN_HEAD[k], href: queryHref(q, { column: k }, "#returns-title") }))}>
      <ScrollBox labelledBy="returns-title">
        <table className="funds" data-testid="returns-table" data-view={q.view}>
          <thead>
            <tr>
              <th scope="col">Fund</th>
              {keys.map((k) => <SortHead key={k} k={k} q={q} unit={unit?.trim() ?? ""} sortable={sortable(k)} off={off(k)} />)}
              {spark && (
                <th scope="col" className="funds__spark" data-testid="spark-head">
                  Closes, past {num(board.sessions_60!.length, 0)} sessions
                  {range && <span className="funds__unit">{range}</span>}
                </th>
              )}
            </tr>
          </thead>
          {groups.length === 0 && <tbody />}
          {groups.map((g) => (
            <tbody key={g.group}>
              <tr className="funds__group"><th scope="colgroup" colSpan={cols}>{GROUP_TEXT[g.group] ?? g.group}</th></tr>
              {g.funds.map((f) => (
                <tr key={f.ticker} id={fundRowId(f.ticker)} data-ticker={f.ticker} data-target={q.fund === f.ticker ? "" : undefined}>
                  <NameCell f={f} target={q.fund === f.ticker ? targetText(date, q.from) : undefined}
                    card={cards.has(f.ticker) ? { date, id: cards.get(f.ticker)! } : undefined} />
                  {keys.map((k) => (
                    <ReturnCell key={k} f={f} k={k} q={q} unit={unusual ? board.units.ret ?? "" : unit ?? ""} n={isScored(k) ? hist.get(k)!.n : undefined} marks={marks} off={off(k)} />
                  ))}
                  {spark && <SparkCell f={f} board={board} />}
                </tr>
              ))}
            </tbody>
          ))}
        </table>
      </ScrollBox>
      </OneColumn>
      {unusual && (
        <>
          {marks && (
            <div className="footnote rarity-key" data-testid="rarity-key">
              <p>
                <span className="rarity-key__line" aria-hidden="true">0<span className="rarity"><span className="rarity__at" style={{ left: "50%" }} /></span>100</span>
                Under each count, a line from 0 to 100 with a mark at its <Term id="percentile">percentile</Term>.
              </p>
              <p data-testid="score-text">{board.score_text}</p>
            </div>
          )}
          {unusualNotes(hist).map((t) => <p key={t} className="footnote" data-testid="unusual-note">{t}</p>)}
          {/* score_text, shown with the marks, already says this: one saying of one thing per view. */}
          {!marks && <p className="footnote" data-testid="overlap-note">{OVERLAP_TEXT}</p>}
          {unranked && <p className="footnote" data-testid="unranked-note">{UNRANKED_TEXT}</p>}
          {otherLength && <p className="footnote" data-testid="other-length-note">{OTHER_LENGTH_TEXT}</p>}
        </>
      )}
      {spark && (
        <div className="funds__spark-box">
          <p className="footnote funds__spark-note" data-testid="spark-note">Each line is on its own scale: read its shape, not its height against another row’s.</p>
        </div>
      )}
      {notes.map((n) => <p key={n} className="quiet-line" data-testid="fund-note">{n}</p>)}
    </section>
  );
}

/** How the figures are marked, said once above the table: by the board's own rule, never the page's. */
function SensKey({ rule, n }: { rule: GreyRule; n: number | null }) {
  // How far the figures can be trusted is said on the key lines themselves, not only in the terms' popovers: each in
  // its glossary entry's own words (lib/glossary.ts `caveat`), so there is still one wording.
  const fitted = <>Each figure is the fund’s average daily move for one unit of the driver (its <Term id="beta">beta</Term>), fitted on that driver alone{n !== null ? ` over ${num(n, 0)} sessions` : ""}. {caveatOf("tended-to")}</>;
  const below = <>Below it, its <Term id="r2">r²</Term>, and its <Term id="n">n</Term> where that differs from the window’s. {caveatOf("r2")}</>;
  if (rule.kind === "legacy") {
    return (
      <p className="quiet-line" data-testid="sens-rule">
        {fitted} {below} Figures under {num(LOW_R2, 2)} are faint.
      </p>
    );
  }
  if (rule.kind === "unknown") {
    return (
      <>
        <p className="quiet-line">{fitted} {below}</p>
        <p className="quiet-line" data-testid="sens-rule">How these figures are marked is not available for this board.</p>
      </>
    );
  }
  // industries/2's r² threshold is not a test against noise, so its words claim nothing about noise or standing out.
  const r2 = rule.kind === "r2" ? r2Percent(rule.below) : null;
  return (
    <>
      <p className="quiet-line">{fitted} {below}</p>
      <p className="quiet-line" data-testid="sens-rule">
        {r2 !== null
          ? <>Grey figures are those whose fit lines up with under {r2}% of the variation in the fund’s daily moves over this <Term id="window">window</Term>.</>
          : <>Grey figures show <Term id="no-detectable-link">no detectable link</Term> over this <Term id="window">window</Term>. {caveatOf("no-detectable-link")} Treat a single coloured cell as a lead, not a finding.</>}
      </p>
      <details className="sens__how" data-testid="sens-how">
        <summary>How this is decided</summary>
        <p>
          {r2 === null
            ? "A figure is grey when it lies within two standard errors of zero. Each figure is fitted against one driver alone, and the calculation treats each day as independent. It is a reading aid, not a test."
            : `A figure is grey when its fit lines up with under ${r2}% of the variation in the fund’s daily moves (r²).`}
        </p>
      </details>
      <ul className="sens__legend" data-testid="sens-legend">
        <li><span className="sens__swatch" data-sign="1" aria-hidden="true" />Blue: the fund has <Term id="tended-to">tended to rise</Term> when the driver rises.</li>
        <li><span className="sens__swatch" data-sign="-1" aria-hidden="true" />Orange: it has tended to fall.</li>
        <li><span className="sens__swatch" data-state="grey" aria-hidden="true" />
          {r2 !== null ? "Grey: under the board’s r² threshold." : "Grey: too weak to tell apart from noise over this window."}</li>
      </ul>
    </>
  );
}

function Sensitivities({ board, q }: { board: IndustryBoard; q: Query }) {
  const rule = greyRule(board);
  const n = windowN(board, q.window);
  // Every cell's state first, so a board with figures missing and no reason is logged once per render, not per cell.
  const missing: string[] = [];
  const states = new Map(board.funds.flatMap((f) => DRIVERS.map((d) => [
    `${f.ticker} ${d}`, sensState(f.sens?.[q.window]?.[d], rule, (why) => missing.push(`${f.ticker} ${d}: ${why}`)),
  ] as const)));
  if (missing.length > 0) {
    console.warn(`[industries] ${q.window}: ${missing.length} sensitivit${missing.length === 1 ? "y" : "ies"} not available, no reason given (${missing.join("; ")})`);
  }
  const grid = <SensGrid board={board} q={q} rule={rule} n={n} states={states} />;
  return (
    <section aria-labelledby="sens-title" data-testid="sensitivities">
      <h2 id="sens-title" tabIndex={-1}>{sensTitle(board)}</h2>
      {/* Always shown, in every window and at every width: these are never causes. */}
      <p className="sens__label" data-testid="sens-label">{sentenceStart(board.label) ?? ""}.</p>
      <Toggle label="Window" options={WINDOWS.map((w) => ({
        href: queryHref(q, { window: w }, "#sens-title"), text: windowText(board, w), on: q.window === w,
      }))} />
      {hasDriverView(board) ? (
        // On a phone, By driver already reads the same figures one driver at a time; this grid is one tap away.
        <WideFold id="sens-fold" anchor="sens-title" summary="Show the table for every fund" testId="sens-fold">{grid}</WideFold>
      ) : grid}
    </section>
  );
}

function SensGrid({ board, q, rule, n, states }: {
  board: IndustryBoard; q: Query; rule: GreyRule; n: number | null; states: Map<string, SensState>;
}) {
  const groups = grouped(board.funds, { ...q, sort: null });
  const shown = shownAgainst(q);
  const off = (d: Driver) => (d === shown ? undefined : "");
  return (
    <>
      <SensKey rule={rule} n={n} />
      <OneColumn label="Column of the table shown" shown={shown}
        columns={DRIVERS.map((d) => ({ key: d, text: DRIVER_HEAD[d]!, href: queryHref(q, { against: d }, "#sens-title") }))}>
      <ScrollBox labelledBy="sens-title">
        <table className="funds funds--sens" data-testid="sens-table" data-window={q.window} data-rule={rule.kind}>
          <thead>
            <tr>
              <th scope="col">Fund</th>
              {DRIVERS.map((d) => (
                <th key={d} scope="col" className="n" data-off={off(d)}>
                  {DRIVER_COL[d] ?? DRIVER_HEAD[d]}
                  <span className="funds__unit">{board.units[d]}</span>
                </th>
              ))}
            </tr>
          </thead>
          {groups.length === 0 && <tbody />}
          {groups.map((g) => (
            <tbody key={g.group}>
              <tr className="funds__group"><th scope="colgroup" colSpan={5}>{GROUP_TEXT[g.group] ?? g.group}</th></tr>
              {g.funds.map((f) => (
                <tr key={f.ticker} data-ticker={f.ticker}>
                  <NameCell f={f} />
                  {DRIVERS.map((d) => {
                    const s = f.sens?.[q.window]?.[d];
                    const state = states.get(`${f.ticker} ${d}`)!;
                    const own = state !== "few" && state !== "na" && s && n !== null && s.n !== n;
                    return (
                      <td key={d} className="n sens" data-state={state}
                        data-sign={state === "clear" ? signAttr(s?.beta, BETA_DIGITS) : undefined} data-off={off(d)}>
                        <span aria-hidden="true">
                          {state === "few" ? <span className="sens__few">too few (n = {num(s?.n, 0)})</span>
                            : state === "na" ? <span className="sens__few">not available</span> : (
                              <>{betaText(s!.beta)}<span className="sens__r2"><span>r² {num(s!.r2, 2)}{own ? "," : ""}</span>{own && <> <span>n = {num(s!.n, 0)}</span></>}</span></>
                            )}
                        </span>
                        <span className="visually-hidden">{sensWords(s, board.units[d] ?? "", state, rule)}</span>
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          ))}
        </table>
      </ScrollBox>
      </OneColumn>
    </>
  );
}

const DRIVER_GROUP_HEAD = {
  rise: "Tended to rise with it",
  fall: "Tended to fall with it",
  none: "No detectable link over this window",
} as const;

/** One fund for one driver: its figure per typical move, the fitted figure and r² under it, its own day beside it. */
function DriverFundRow({ r, board, d, n, rule }: { r: DriverRow; board: IndustryBoard; d: Driver; n: number | null; rule: GreyRule }) {
  const s = r.sens;
  const shown = r.state !== "few" && r.state !== "na" && s;
  const own = shown && n !== null && s.n !== n;
  const pt = s?.per_typical;
  // At its stored three places: a small figure keeps its size ("+0.070%").
  const ptText = typeof pt === "number" && Number.isFinite(pt) ? `${delta(pt, PER_TYPICAL_DIGITS)}%` : "n/a";
  const day = r.fund.ret?.d1;
  return (
    <tr data-ticker={r.fund.ticker} role="row">
      <NameCell f={r.fund} />
      <td className="n sens" role="cell" data-label="Per typical move" data-state={r.state}
        data-sign={r.state === "clear" ? signAttr(pt, PER_TYPICAL_DIGITS) : undefined}>
        <span aria-hidden="true">
          {r.state === "few" ? <span className="sens__few">too few (n = {num(s?.n, 0)})</span>
            : r.state === "na" ? <span className="sens__few">not available</span> : (
              <><span className="sens__fig">{ptText}</span><span className="sens__r2">{betaText(s!.beta)}, r² {num(s!.r2, 2)}{own ? `, n = ${num(s!.n, 0)}` : ""}</span></>
            )}
        </span>
        <span className="visually-hidden">
          {shown ? `${ptText} on a typical day’s move. ` : ""}{sensWords(s, board.units[d] ?? "", r.state, rule)}
        </span>
      </td>
      <td className="n driver__day" role="cell" data-label={`Fund’s day, ${sessionDay(board.asof)}`} data-testid="driver-day">{retText(day, "abs", board.units)}</td>
    </tr>
  );
}

/**
 * The driver view's table: one body per group, each under its heading, "None over this window" when empty. In large
 * text a phone has no room for its columns, and every fund becomes a block (components/RowsTable.tsx).
 */
function DriverTable({ label, board, d, n, rule, groups }: {
  label: string; board: IndustryBoard; d: Driver; n: number | null; rule: GreyRule; groups: [keyof typeof DRIVER_GROUP_HEAD, DriverRow[]][];
}) {
  return (
    <ScrollBox labelledBy={label} rows="17.9rem" fit>
      <table className="funds funds--sens funds--driver" role="table" aria-labelledby={label} data-testid="driver-table">
        <thead role="rowgroup">
          <tr role="row">
            <th scope="col" role="columnheader">Fund</th>
            <th scope="col" role="columnheader" className="n">Per typical move<span className="funds__unit">%</span></th>
            <th scope="col" role="columnheader" className="n">Fund’s day<span className="funds__unit">{sessionDay(board.asof)}, {board.units.ret ?? "%"}</span></th>
          </tr>
        </thead>
        {groups.map(([g, rows]) => (
          <tbody key={g} role="rowgroup" data-group={g}>
            <tr className="funds__group" role="row"><th scope="rowgroup" role="rowheader" colSpan={3}>{DRIVER_GROUP_HEAD[g]}</th></tr>
            {rows.length === 0 ? (
              <tr role="row"><td role="cell" colSpan={3} className="quiet-line" data-testid="driver-empty">None over this window.</td></tr>
            ) : rows.map((r) => <DriverFundRow key={r.fund.ticker} r={r} board={board} d={d} n={n} rule={rule} />)}
          </tbody>
        ))}
      </table>
    </ScrollBox>
  );
}

/**
 * The funds for one driver (industries/4 only): the driver's latest change and its typical move, then every fund
 * in three groups by the board's flag and the sign of its figure per typical move. Measured co-movement, not cause.
 */
function ByDriver({ board, q, date }: { board: IndustryBoard; q: Query; date: string }) {
  const d = q.driver;
  const m = board.driver_moves?.[d];
  const spans = spansOf(m);
  const rule = greyRule(board);
  const n = windowN(board, q.window);
  const odd: string[] = [];
  const groups = driverGroups(board, d, q.window, (why) => odd.push(why));
  if (odd.length > 0) console.warn(`[industries] by driver ${d} ${q.window}: ${odd.join("; ")}`);
  // Too few sessions for the window, for the driver or for every fund: no groups at all, only the head line saying so.
  const rows = [...groups.rise, ...groups.fall, ...groups.none];
  const typicalFew = !!m?.typical?.[q.window]?.too_few;
  const tooFew = typicalFew || rows.every((r) => r.state === "few");
  return (
    <section aria-labelledby="driver-title" data-testid="by-driver" data-driver={d} data-window={q.window}>
      <h2 id="driver-title" tabIndex={-1}>By driver</h2>
      {/* Reached from a day's Markets today row: the board's date, and whether that is not the day the reader came
          from (the fund row's words; equality only). */}
      {q.from && !q.fund && <p className="quiet-line" data-testid="driver-target">{targetText(date, q.from)}.</p>}
      <p className="sens__label">{sentenceStart(board.label) ?? ""}.</p>
      <div className="driver__pickers">
        <Toggle label="Driver" wide options={DRIVERS.map((x) => ({
          href: queryHref(q, { driver: x }, "#driver-title"), text: DRIVER_HEAD[x] ?? x, on: d === x,
        }))} />
        <Toggle label="Window, by driver" options={WINDOWS.map((w) => ({
          href: queryHref(q, { window: w }, "#driver-title"), text: windowText(board, w), on: q.window === w,
        }))} />
      </div>
      <div className="driver__head" data-testid="driver-head">
        <p className="driver__name">{m?.label ?? DRIVER_HEAD[d]}</p>
        <p data-testid="driver-today">{driverTodayText(board, d)}</p>
        {spans?.change && <p className="quiet-line" data-testid="driver-spans">{spans.change}</p>}
        <p data-testid="driver-typical">{driverTypicalText(board, d, q.window)}</p>
        {spans?.size && <p className="quiet-line" data-testid="driver-spans-size">{spans.size}</p>}
      </div>
      {/* Why no funds are listed: the typical move's own count is in the head line; every fund short is said here,
          since the tables' "too few (n = …)" go with them. */}
      {tooFew && (
        <p className="quiet-line driver__key" data-testid="driver-too-few" data-cause={typicalFew ? "typical" : "funds"}>
          {typicalFew ? "Funds’ figures for this driver need more sessions in this window." : <>Every fund has <Term id="too-few">too few</Term> sessions over this window.</>}
        </p>
      )}
      {!tooFew && <p className="quiet-line driver__key" data-testid="driver-key">
        Each fund’s figure is how much it has tended to move on a day the driver rose by a <Term id="typical-move">typical move</Term>. Under it, the
        fitted figure{board.units[d] ? ` in ${board.units[d]}` : " (unit not given)"} and its <Term id="r2">r²</Term>. {caveatOf("r2")}
      </p>}
      {board.typical_text && (
        <details className="sens__how" data-testid="driver-how">
          <summary>How this is figured</summary>
          <p>{board.typical_text}</p>
        </details>
      )}
      {!tooFew && (
        <>
          <DriverTable label="driver-title" board={board} d={d} n={n} rule={rule} groups={[["rise", groups.rise], ["fall", groups.fall]]} />
          {/* Keyed by driver and window: another driver's list is another list, so it starts closed. The count is only
              the hidden list's length, never a share. */}
          <details key={`${d} ${q.window}`} className="driver__none" data-testid="driver-none">
            <summary id="driver-none-title">{DRIVER_GROUP_HEAD.none}: {groups.none.length} fund{groups.none.length === 1 ? "" : "s"}</summary>
            <DriverTable label="driver-none-title" board={board} d={d} n={n} rule={rule} groups={[["none", groups.none]]} />
          </details>
        </>
      )}
    </section>
  );
}

const sensTitle = (b: IndustryBoard) => (hasDriverView(b) ? "All four drivers at once" : "What each fund has moved with");

/** The page's sections, in order, as plain links to their headings: not sticky, one or two lines on a phone. */
function SectionNav({ board }: { board: IndustryBoard }) {
  const links = [
    ["#ratios-title", "Signal ratios"],
    ["#returns-title", "Returns"],
    ...(hasDriverView(board) ? [["#driver-title", "By driver"]] : []),
    ["#sens-title", sensTitle(board)],
  ];
  return (
    <nav className="page-sections" aria-label="On this page" data-testid="page-sections">
      <ul>{links.map(([href, text]) => <li key={href}><a href={href}>{text}</a></li>)}</ul>
    </nav>
  );
}

/** Returns, measured co-movement and signal ratios for every sector, industry and commodity fund. */
async function IndustriesPage({ searchParams }: Props) {
  const asked = readQuery(await searchParams);
  // The board's cards are read once its date is known, beside the day list, and before anything is drawn: the links
  // are in the page's first HTML, so no row grows after it shows.
  const [[read, cards], briefs] = await Promise.all([
    readIndustries().then(async (r) => [r, r.state === "ok" ? await boardCards(r.value.date) : new Map<string, string>()] as const),
    listBriefs(),
  ]);
  const latest = briefs[0]?.date ?? null;
  const askedFund = asked.fund;
  return (
    <div className="industries wide">
      <h1>Industries and commodities</h1>
      {read.state === "no-days" ? (
        <p className="quiet-line" data-testid="industries-no-days">No days are stored yet.</p>
      ) : read.state === "no-match" ? (
        <p className="quiet-line" data-testid="industries-no-match">There is no up-to-date board for any of the last {BRIEF_DAYS} days.</p>
      ) : read.state !== "ok" ? (
        <p className="quiet-line" data-testid="industries-unavailable">Tonight’s board isn’t available.</p>
      ) : (
        <>
          <SectionNav board={read.value.board} />
          <div className="library__meta">
            <p data-testid="industries-asof">
              After the close on{" "}
              {briefs.some((b) => b.date === read.value.date)
                ? <Link href={hrefFor({ kind: "day", date: read.value.date })} data-testid="asof-day">{longDate(read.value.date)}</Link>
                : longDate(read.value.date)}.
            </p>
            {askedFund && !read.value.board.funds.some((f) => f.ticker === askedFund) && (
              <p className="quiet-line" data-testid="fund-missing">
                {askedFund} is not on the industries board for {longDate(read.value.date)}.
              </p>
            )}
            {latest && latest > read.value.date && (
              <p className="notice notice--compact" data-testid="industries-stale">
                This board is from {longDate(read.value.date)}; the latest brief is {longDate(latest)}.
              </p>
            )}
          </div>
          <Ratios board={read.value.board} />
          <Returns board={read.value.board} q={shownQuery(asked, read.value.board)} date={read.value.date} cards={cards} />
          {hasDriverView(read.value.board) && <ByDriver board={read.value.board} q={shownQuery(asked, read.value.board)} date={read.value.date} />}
          <Sensitivities board={read.value.board} q={shownQuery(asked, read.value.board)} />
          {listedMissing(read.value.board).map((m) => (
            <p key={"ticker" in m ? m.ticker : m.ratio} className="quiet-line" data-testid="industries-missing">{missingText(m)}</p>
          ))}
        </>
      )}
    </div>
  );
}

export default forReader(IndustriesPage);
