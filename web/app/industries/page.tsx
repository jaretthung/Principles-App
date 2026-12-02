import type { Metadata } from "next";
import Link from "next/link";
import { configOrError } from "@/lib/config";
import { listBriefs } from "@/lib/briefs";
import { readIndustries } from "@/lib/boards-read";
import { longDate, num } from "@/lib/format";
import {
  DRIVERS, GROUP_TEXT, LOW_R2, RETURN_HEAD, RETURN_KEYS, WINDOWS, WINDOW_TEXT, basisText, betaText, fieldText, grouped,
  missingText, pctileText, queryHref, readQuery, retText, sensWords, unitWords, withUnit, type Fund, type IndustryBoard, type Query,
} from "@/lib/industries";
import { ScrollBox } from "@/components/ScrollBox";
import { sentenceStart } from "@/lib/library";

export function generateMetadata(): Metadata {
  return { title: "error" in configOrError() ? "Not set up" : "Industries and commodities" };
}

type Props = { searchParams: Promise<{ view?: string; sort?: string; window?: string }> };

const DRIVER_HEAD: Record<string, string> = { y10: "10-year yield", oil: "Oil", dollar: "Dollar", credit: "Credit" };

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

function SortHead({ k, q }: { k: (typeof RETURN_KEYS)[number]; q: Query }) {
  const on = q.sort === k;
  return (
    <th scope="col" className="n" aria-sort={on ? "descending" : undefined}>
      <Link href={queryHref(q, { sort: on ? null : k }, "#returns-title")} scroll={false} className="sort">
        {RETURN_HEAD[k]}{on && <span aria-hidden="true"> ↓</span>}
        <span className="visually-hidden">{on ? ", sorted largest first; select to undo" : ", select to sort largest first"}</span>
      </Link>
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
            <tr><th scope="col">Fund</th>{RETURN_KEYS.map((k) => <SortHead key={k} k={k} q={q} />)}</tr>
          </thead>
          {groups.map((g) => (
            <tbody key={g.group}>
              <tr className="funds__group"><th scope="colgroup" colSpan={5}>{GROUP_TEXT[g.group] ?? g.group}</th></tr>
              {g.funds.map((f) => (
                <tr key={f.ticker} data-ticker={f.ticker}>
                  <NameCell f={f} />
                  {RETURN_KEYS.map((k) => {
                    const x = (q.view === "rel" ? f.rel_spy : f.ret)[k];
                    return <td key={k} className="n" data-sign={typeof x === "number" ? Math.sign(x) : undefined}>{retText(x, q.view, board.units)}</td>;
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

function Sensitivities({ board, q }: { board: IndustryBoard; q: Query }) {
  const groups = grouped(board.funds, { ...q, sort: null });
  return (
    <section aria-labelledby="sens-title" data-testid="sensitivities">
      <h2 id="sens-title" tabIndex={-1}>What each fund has moved with</h2>
      {/* Always shown, in every window and at every width: these are never causes. */}
      <p className="sens__label" data-testid="sens-label">{sentenceStart(board.label) ?? ""}.</p>
      <Toggle label="Window" options={WINDOWS.map((w) => ({
        href: queryHref(q, { window: w }, "#sens-title"), text: WINDOW_TEXT[w], on: q.window === w,
      }))} />
      <p className="quiet-line">
        Each figure is the fund’s average daily move for one unit of the driver, fitted on that driver alone. Below it,
        r²: the share of the fund’s daily moves it accounts for. Figures under {num(LOW_R2, 2)} are faint.
      </p>
      <ScrollBox labelledBy="sens-title">
        <table className="funds funds--sens" data-testid="sens-table" data-window={q.window}>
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
                    const few = !s || s.too_few || typeof s.beta !== "number";
                    return (
                      <td key={d} className="n sens" data-faint={!few && typeof s!.r2 === "number" && s!.r2 < LOW_R2 || undefined}
                        data-too-few={few || undefined}>
                        <span aria-hidden="true">
                          {few ? <span className="sens__few">too few (n = {num(s?.n, 0)})</span> : (
                            <>{betaText(s!.beta)}<span className="sens__r2">r² {num(s!.r2, 2)}</span></>
                          )}
                        </span>
                        <span className="visually-hidden">{sensWords(s, board.units[d] ?? "")}</span>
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
    <div className="industries">
      <p className="crumb"><Link href="/days">All trading days</Link></p>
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
          {(read.value.board.missing ?? []).map((m) => (
            <p key={"ticker" in m ? m.ticker : m.ratio} className="quiet-line" data-testid="industries-missing">{missingText(m)}</p>
          ))}
        </>
      )}
    </div>
  );
}
