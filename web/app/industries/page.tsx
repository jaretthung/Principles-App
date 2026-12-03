import type { Metadata } from "next";
import Link from "next/link";
import { configOrError } from "@/lib/config";
import { listBriefs } from "@/lib/briefs";
import { readIndustries } from "@/lib/boards-read";
import { longDate, num } from "@/lib/format";
import {
  DRIVERS, GROUP_TEXT, LOW_R2, RETURN_HEAD, RETURN_KEYS, WINDOWS, basisText, betaText, fieldText, greyRule, grouped,
  listedMissing, missingText, pctileText, queryHref, r2Percent, readQuery, sensState, sensWords, unitParts, unitWords, windowN, windowText,
  withUnit, type Fund, type GreyRule, type IndustryBoard, type Query,
} from "@/lib/industries";
import { ScrollBox } from "@/components/ScrollBox";
import { sentenceStart } from "@/lib/library";

export function generateMetadata(): Metadata {
  return { title: "error" in configOrError() ? "Not set up" : "Industries and commodities" };
}

type Props = { searchParams: Promise<{ view?: string; sort?: string; window?: string }> };

// A non-breaking hyphen: a narrow column must not split "10-" from "year".
const DRIVER_HEAD: Record<string, string> = { y10: "10\u2011year yield", oil: "Oil", dollar: "Dollar", credit: "Credit" };

/** A toggle made of links: it works without script and keeps its place in the URL. */
function Toggle({ label, options }: { label: string; options: { href: string; text: string; on: boolean }[] }) {
  return (
    <nav className="toggle" aria-label={label}>
      {options.map((o) => (
        <Link key={o.href} href={o.href} scroll={false} className="toggle__opt" aria-current={o.on ? "true" : undefined}>{o.text}</Link>
      ))}
    </nav>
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
            <p className="ratio__chg">{withUnit(r.chg_20d, board.units.chg_20d)} <span className="ratio__unit">over 20 sessions</span></p>
            {typeof r.pctile_1y === "number" ? (
              <div className="ratio__bar" aria-hidden="true"><span style={{ left: `${r.pctile_1y}%` }} /></div>
            ) : null}
            <p className="ratio__pct">{pctileText(r)}</p>
            <p className="ratio__level">Level {num(r.level, 4)}, {board.units.level ?? "as of this snapshot"}</p>
          </li>
        ))}
      </ul>
    </section>
  );
}

function SortHead({ k, q, unit }: { k: (typeof RETURN_KEYS)[number]; q: Query; unit: string }) {
  const on = q.sort === k;
  return (
    <th scope="col" className="n" aria-sort={on ? "descending" : undefined}>
      <Link href={queryHref(q, { sort: on ? null : k }, "#returns-title")} scroll={false} className="sort">
        {/* A no-break space keeps "1 day" whole in a narrow column; "Year to date" may wrap. */}
        {RETURN_HEAD[k].replace(/^(\d+) /, "$1\u00a0")}{on && <span aria-hidden="true"> ↓</span>}
        <span className="visually-hidden">{on ? ", sorted largest first; select to undo" : ", select to sort largest first"}</span>
      </Link>
      {/* On a phone the unit moves from each cell to its own line here, as the sensitivities' units sit under their
          heads; a screen reader still hears it in each cell. One unit per column: the board gives one unit per view. */}
      {unit && <span className="funds__unit funds__unit--narrow" aria-hidden="true">{unit}</span>}
    </th>
  );
}

function NameCell({ f }: { f: Fund }) {
  return (
    <th scope="row" className="fund">
      <span className="fund__label">{f.label}</span> <span className="fund__ticker">{f.ticker}</span>
      {f.basis_stale && <> <span className="chip chip--provisional" data-testid="basis-stale">Old price basis</span></>}
    </th>
  );
}

function Returns({ board, q }: { board: IndustryBoard; q: Query }) {
  const groups = grouped(board.funds, q);
  const unit = q.view === "rel" ? board.units.rel_spy : board.units.ret;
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
      ]} />
      <p className="quiet-line">
        {q.view === "rel"
          ? `Each fund’s return minus SPY’s, in ${unitWords(board.units.rel_spy)}.`
          : `Each fund’s return, in ${unitWords(board.units.ret)}.`}
        {q.sort ? ` Sorted by ${RETURN_HEAD[q.sort].toLowerCase()}, largest first, within each group.` : ""}
      </p>
      <ScrollBox labelledBy="returns-title">
        <table className="funds" data-testid="returns-table" data-view={q.view}>
          <thead>
            <tr><th scope="col">Fund</th>{RETURN_KEYS.map((k) => <SortHead key={k} k={k} q={q} unit={unit?.trim() ?? ""} />)}</tr>
          </thead>
          {groups.map((g) => (
            <tbody key={g.group}>
              <tr className="funds__group"><th scope="colgroup" colSpan={5}>{GROUP_TEXT[g.group] ?? g.group}</th></tr>
              {g.funds.map((f) => (
                <tr key={f.ticker} data-ticker={f.ticker}>
                  <NameCell f={f} />
                  {RETURN_KEYS.map((k) => {
                    const x = (q.view === "rel" ? f.rel_spy : f.ret)[k];
                    const [fig, u] = unitParts(x, unit);
                    return (
                      <td key={k} className="n" data-sign={typeof x === "number" ? Math.sign(x) : undefined}>
                        {fig}{u && <span className="funds__u">{u}</span>}
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          ))}
        </table>
      </ScrollBox>
      {notes.map((n) => <p key={n} className="quiet-line" data-testid="fund-note">{n}</p>)}
    </section>
  );
}

/** How the figures are marked, said once above the table: by the board's own rule, never the page's. */
function SensKey({ rule, n }: { rule: GreyRule; n: number | null }) {
  const fitted = `Each figure is the fund’s average daily move for one unit of the driver, fitted on that driver alone${n !== null ? ` over ${num(n, 0)} sessions` : ""}.`;
  if (rule.kind === "legacy") {
    return (
      <p className="quiet-line" data-testid="sens-rule">
        {fitted} Below it, r²: the share of the fund’s daily moves it accounts for. Figures under {num(LOW_R2, 2)} are faint.
      </p>
    );
  }
  if (rule.kind === "unknown") {
    return (
      <>
        <p className="quiet-line">{fitted} Below it, r²: the share of the fund’s daily moves it accounts for.</p>
        <p className="quiet-line" data-testid="sens-rule">How these figures are marked is not available for this board.</p>
      </>
    );
  }
  // industries/2's r² threshold is not a test against noise, so its words claim nothing about noise or standing out.
  const r2 = rule.kind === "r2" ? r2Percent(rule.below) : null;
  return (
    <>
      <p className="quiet-line">{fitted} Below it, r²: the share of the fund’s daily moves it accounts for.</p>
      <p className="quiet-line" data-testid="sens-rule">
        {r2 !== null
          ? `Grey figures are those where the driver explains under ${r2}% of the fund’s daily moves over this window.`
          : "Grey figures are too weak to tell apart from noise over this window: on its own, this driver shows no detectable link with the fund. Coloured figures stand out. With this many figures on one page, a few will stand out by chance, so treat a single coloured cell as a lead, not a finding."}
      </p>
      <details className="sens__how" data-testid="sens-how">
        <summary>How this is decided</summary>
        <p>
          {r2 === null
            ? "A figure is grey when it lies within two standard errors of zero. Each figure is fitted against one driver alone, and the calculation treats each day as independent. It is a reading aid, not a test."
            : `A figure is grey when the driver explains under ${r2}% of the fund’s daily moves (r²).`}
        </p>
      </details>
      <ul className="sens__legend" data-testid="sens-legend">
        <li><span className="sens__swatch" data-sign="1" aria-hidden="true" />Blue: the fund has tended to rise when the driver rises.</li>
        <li><span className="sens__swatch" data-sign="-1" aria-hidden="true" />Orange: it has tended to fall.</li>
        <li><span className="sens__swatch" data-state="grey" aria-hidden="true" />
          {r2 !== null ? "Grey: under the board’s r² threshold." : "Grey: too weak to tell apart from noise over this window."}</li>
      </ul>
    </>
  );
}

function Sensitivities({ board, q }: { board: IndustryBoard; q: Query }) {
  const groups = grouped(board.funds, { ...q, sort: null });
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
  return (
    <section aria-labelledby="sens-title" data-testid="sensitivities">
      <h2 id="sens-title" tabIndex={-1}>What each fund has moved with</h2>
      {/* Always shown, in every window and at every width: these are never causes. */}
      <p className="sens__label" data-testid="sens-label">{sentenceStart(board.label) ?? ""}.</p>
      <Toggle label="Window" options={WINDOWS.map((w) => ({
        href: queryHref(q, { window: w }, "#sens-title"), text: windowText(board, w), on: q.window === w,
      }))} />
      <SensKey rule={rule} n={n} />
      <ScrollBox labelledBy="sens-title">
        <table className="funds funds--sens" data-testid="sens-table" data-window={q.window} data-rule={rule.kind}>
          <thead>
            <tr>
              <th scope="col">Fund</th>
              {DRIVERS.map((d) => (
                <th key={d} scope="col" className="n">{DRIVER_HEAD[d]}<span className="funds__unit">{board.units[d]}</span></th>
              ))}
            </tr>
          </thead>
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
                        data-sign={state === "clear" && typeof s?.beta === "number" ? Math.sign(s.beta) : undefined}>
                        <span aria-hidden="true">
                          {state === "few" ? <span className="sens__few">too few (n = {num(s?.n, 0)})</span>
                            : state === "na" ? <span className="sens__few">not available</span> : (
                              <>{betaText(s!.beta)}<span className="sens__r2">r² {num(s!.r2, 2)}{own ? `, n = ${num(s!.n, 0)}` : ""}</span></>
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
    </section>
  );
}

/** Returns, measured co-movement and signal ratios for every sector, industry and commodity fund. */
export default async function IndustriesPage({ searchParams }: Props) {
  const q = readQuery(await searchParams);
  const [read, briefs] = await Promise.all([readIndustries(), listBriefs()]);
  const latest = briefs[0]?.date ?? null;
  return (
    <div className="industries wide">
      <h1>Industries and commodities</h1>
      {read.state !== "ok" ? (
        <p className="quiet-line" data-testid="industries-unavailable">Tonight’s board isn’t available.</p>
      ) : (
        <>
          <div className="library__meta">
            <p data-testid="industries-asof">After the close on {longDate(read.value.date)}.</p>
            {latest && latest > read.value.date && (
              <p className="notice notice--compact" data-testid="industries-stale">
                This board is from {longDate(read.value.date)}; the latest brief is {longDate(latest)}.
              </p>
            )}
          </div>
          <Ratios board={read.value.board} />
          <Returns board={read.value.board} q={q} />
          <Sensitivities board={read.value.board} q={q} />
          {listedMissing(read.value.board).map((m) => (
            <p key={"ticker" in m ? m.ticker : m.ratio} className="quiet-line" data-testid="industries-missing">{missingText(m)}</p>
          ))}
        </>
      )}
    </div>
  );
}
