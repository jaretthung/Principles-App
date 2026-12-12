import { hrefFor } from "@/lib/entities";
import type { Metadata } from "next";
import Link from "next/link";
import { LinkPending } from "@/components/LinkPending";
import { configOrError } from "@/lib/config";
import { listBriefs } from "@/lib/briefs";
import { monthLabel, num, shortDate, vsChanceShort } from "@/lib/format";
import type { BriefSummary, Verdict } from "@/lib/types";
import { STATUS_TEXT, VERDICT } from "@/lib/verdict";
import { VerdictMark } from "@/components/VerdictMark";
import { ScrollBox } from "@/components/ScrollBox";
import { BAR_SCALE, SpyMove } from "@/components/DayRow";

/** The layout shows a configuration error in place of the page; the title says so too. */
export function generateMetadata(): Metadata {
  return { title: "error" in configOrError() ? "Not set up" : "Trading days" };
}

const FILTERS: { value: Verdict | undefined; label: string }[] = [
  { value: undefined, label: "All days" },
  { value: "unusual", label: VERDICT.unusual.label },
  { value: "busy", label: VERDICT.busy.label },
  { value: "quiet", label: VERDICT.quiet.label },
];

const isVerdict = (v: unknown): v is Verdict => v === "quiet" || v === "busy" || v === "unusual";

function byMonth(rows: BriefSummary[]): [string, BriefSummary[]][] {
  const groups = new Map<string, BriefSummary[]>();
  for (const r of rows) {
    const key = r.date.slice(0, 7);
    groups.set(key, [...(groups.get(key) ?? []), r]);
  }
  return [...groups.entries()];
}

export default async function DaysPage({ searchParams }: { searchParams: Promise<{ verdict?: string }> }) {
  const { verdict: raw } = await searchParams;
  const verdict = isVerdict(raw) ? raw : undefined;
  const rows = await listBriefs(verdict);

  return (
    <div className="days-page wide">
      <div className="day-head">
        <h1>Trading days</h1>
        <p className="chance-sub">
          Each day: how the S&amp;P 500 moved, and the moves that passed both rarity tests against how many chance
          alone would produce.
        </p>
      </div>

      <nav aria-label="Filter by verdict">
        <ul className="filters">
          {FILTERS.map((f) => (
            <li key={f.label}>
              <Link
                href={f.value ? `/days?verdict=${f.value}` : "/days"}
                aria-current={f.value === verdict ? "page" : undefined}
              >
                {f.label}
              </Link>
            </li>
          ))}
        </ul>
      </nav>

      {rows.length === 0 ? (
        <div className="empty">
          {verdict ? (
            <p>No {VERDICT[verdict].label.toLowerCase()} days yet. <Link href="/days">Show all days</Link>.</p>
          ) : (
            <p>No briefs yet. The daily job writes one after each close, at 6:15 pm Eastern.</p>
          )}
        </div>
      ) : (
        <ScrollBox label="Trading days" fit>
          <table className="days">
            <caption className="visually-hidden">
              Trading days, newest first: the S&amp;P 500&rsquo;s move, and flags against the number chance would produce
            </caption>
            <thead>
              <tr>
                <th scope="col">Day</th>
                <th scope="col" className="roomy-only">Verdict</th>
                <th scope="col" className="spy-col">S&amp;P 500 <span className="days__scale">bar to ±{BAR_SCALE * 100}%</span></th>
                <th scope="col" className="n">Flags</th>
                <th scope="col" className="n roomy-only">Chance alone</th>
                <th scope="col" className="n roomy-only">Flags vs chance</th>
              </tr>
            </thead>
            {byMonth(rows).map(([month, days]) => (
              <tbody key={month}>
                <tr>
                  <th scope="rowgroup" colSpan={6}>{monthLabel(`${month}-01`)}</th>
                </tr>
                {days.map((d) => (
                  <tr key={d.date} className="day" data-testid="day-row">
                    <th scope="row">
                      {/* The year shows in the month heading; the link's name carries it too, starting with the visible text. */}
                      <Link className="day-link" href={hrefFor({ kind: "day", date: d.date })} aria-label={`${shortDate(d.date)}, ${d.date.slice(0, 4)}`}>
                        {shortDate(d.date)}
                      <LinkPending /></Link>
                      {d.status !== "stats_only" && <span className="visually-hidden">, {STATUS_TEXT[d.status]}</span>}
                      {/* On a phone the verdict sits under the date; its column holds it on wider screens. */}
                      <span className="narrow-only days__verdict"><VerdictMark verdict={d.verdict} /></span>
                    </th>
                    <td className="roomy-only"><VerdictMark verdict={d.verdict} /></td>
                    <td className="spy-col"><SpyMove spy={d.spy} /></td>
                    <td className="n">
                      {num(d.flags, 0)}
                      <span className="narrow-only days__chance">{num(d.expected, 0)} by chance</span>
                    </td>
                    <td className="n roomy-only">{num(d.expected, 0)}</td>
                    <td className="n roomy-only">{vsChanceShort(d.flags, d.expected)}</td>
                  </tr>
                ))}
              </tbody>
            ))}
          </table>
        </ScrollBox>
      )}
    </div>
  );
}
