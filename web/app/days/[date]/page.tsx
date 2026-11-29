import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { getBrief, neighbours } from "@/lib/briefs";
import { configOrError } from "@/lib/config";
import { cardAnchor, cardId } from "@/lib/describe";
import { checkWritten } from "@/lib/written";
import { BriefEnd, BriefTop, BriefWithheld } from "@/components/WrittenBrief";
import { flagsVsChance, longDate, num } from "@/lib/format";
import { STATUS_TEXT, VERDICT, aboutExpected } from "@/lib/verdict";
import { CardView } from "@/components/CardView";
import { BenchmarkNotice } from "@/components/BenchmarkNotice";
import { ChancePanel } from "@/components/ChancePanel";
import { Context } from "@/components/Context";
import { DataQuality } from "@/components/DataQuality";
import { Glance } from "@/components/Glance";
import { VerdictMark } from "@/components/VerdictMark";

type Props = { params: Promise<{ date: string }> };

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { date } = await params;
  // The layout shows a configuration error in place of the page; the title must not throw first.
  if ("error" in configOrError()) return { title: "Not set up" };
  const brief = ISO_DATE.test(date) ? await getBrief(date) : null;
  if (!brief) return { title: "No brief for that day" };
  return { title: `${longDate(date)}, ${VERDICT[brief.data_pack.chance.verdict].label.toLowerCase()}` };
}

export default async function DayPage({ params }: Props) {
  const { date } = await params;
  if (!ISO_DATE.test(date)) notFound();
  const brief = await getBrief(date);
  if (!brief) notFound();

  const pack = brief.data_pack;
  const { chance } = pack;
  const nav = await neighbours(date);
  const v = VERDICT[chance.verdict];
  // The written brief, if any, joined to the pack's cards by id. Fails closed: see lib/written.ts.
  const written = checkWritten(brief.written, date, pack.cards.map(cardId));
  if (written.state === "withheld") {
    // For the owner, in the server log. The reader sees only that it was withheld.
    console.warn(`[brief] ${date}: written brief withheld: ${written.reasons.join("; ")}`);
  }
  const statusText =
    written.state === "shown" ? "Written brief, checked against the numbers"
    : written.state === "withheld" ? "Statistics only: the written brief was withheld"
    : STATUS_TEXT[brief.status];

  return (
    <>
      <p className="crumb"><Link href="/days">All trading days</Link></p>

      <div className="day-head">
        <h1>{longDate(date)}</h1>
        <div className="day-head__meta">
          <VerdictMark verdict={chance.verdict} />
          <span data-testid="brief-status">{statusText}</span>
        </div>
      </div>

      {written.state === "shown" && <BriefTop brief={written.brief} />}
      {written.state === "withheld" && <BriefWithheld />}

      <ChancePanel chance={chance} />

      <DataQuality rows={pack.data_quality} />

      <BenchmarkNotice benchmark={pack.benchmark} date={date} />

      <Glance rows={pack.glance} macro={pack.macro_glance} date={date} />

      <section aria-labelledby="cards-title">
        <div className="cards-head">
          <h2 id="cards-title">{v.cardsTitle}</h2>
          <p data-testid="cards-chance-line">
            {num(chance.flags, 0)} {chance.flags === 1 ? "flag" : "flags"}, {aboutExpected(chance.expected)} expected
            by chance: {flagsVsChance(chance.flags, chance.expected)}.
            {pack.cards.length < chance.flags && ` Flags that moved together share a card, and the rarest ${num(pack.cards.length, 0)} are shown.`}
          </p>
        </div>
        {pack.cards.length === 0 ? (
          <p className="empty">No move passed both the z-score and the percentile test today.</p>
        ) : (
          <ol className="cards">
            {pack.cards.map((c, i) => (
              <li key={cardAnchor(c)}>
                <CardView
                  card={c} rank={i + 1} status={brief.status} verdict={chance.verdict} tests={chance.tests}
                  written={written.state === "shown" ? { card: written.byCard.get(cardId(c))!, sources: written.brief.sources } : undefined}
                  withheld={written.state === "withheld"}
                />
              </li>
            ))}
          </ol>
        )}
      </section>

      {written.state === "shown" && <BriefEnd brief={written.brief} synthetic={written.synthetic} />}

      <Context pack={pack} />

      <nav className="day-nav" aria-label="Other trading days">
        {nav.older && <Link href={`/days/${nav.older}`}>Earlier day: {longDate(nav.older)}</Link>}
        {nav.newer && <Link className="day-nav__newer" href={`/days/${nav.newer}`}>Later day: {longDate(nav.newer)}</Link>}
      </nav>
    </>
  );
}
