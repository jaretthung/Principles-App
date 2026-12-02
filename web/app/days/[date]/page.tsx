import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { getBrief, neighbours } from "@/lib/briefs";
import { readCaseStudies } from "@/lib/case-studies";
import { readCardRetime } from "@/lib/retimes-read";
import type { Card } from "@/lib/types";
import { currentReader, isInvitedReader } from "@/lib/auth";
import { configOrError } from "@/lib/config";
import { cardAnchor, cardId } from "@/lib/describe";
import { callTargetOf } from "@/lib/calls";
import { checkWritten } from "@/lib/written";
import { BriefEnd, BriefTop, BriefWithheld } from "@/components/WrittenBrief";
import { longDate, num } from "@/lib/format";
import { STATUS_TEXT, VERDICT, aboutExpected } from "@/lib/verdict";
import { CardDetail, CardTile } from "@/components/CardView";
import { BenchmarkNotice } from "@/components/BenchmarkNotice";
import { ChancePanel } from "@/components/ChancePanel";
import { referenceSections } from "@/components/Context";
import { sectionTitleId } from "@/components/Ctx";
import { ReferenceBand } from "@/components/ReferenceBand";
import { DetailPanel } from "@/components/DetailPanel";
import { TileRow } from "@/components/TileRow";
import { PanelLinks } from "@/components/PanelLinks";
import { RevealedTiles } from "@/components/WhyGate";
import { DataQuality } from "@/components/DataQuality";
import { Completeness } from "@/components/Completeness";
import { NewsCoverageLine } from "@/components/NewsCoverage";
import { KeyNumbers } from "@/components/KeyNumbers";
import { SectionNav } from "@/components/SectionNav";
import { VerdictMark } from "@/components/VerdictMark";
import { EventsBand } from "@/components/EventsBand";
import { EventDetail } from "@/components/EventDetail";
import { explainersOf, isEventId, readEvent } from "@/lib/events";

type Props = {
  params: Promise<{ date: string }>;
  searchParams: Promise<{ card?: string | string[]; ref?: string | string[]; case?: string | string[]; event?: string | string[] }>;
};

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { date } = await params;
  // The layout shows a configuration error in place of the page; the title must not throw first.
  if ("error" in configOrError()) return { title: "Not set up" };
  const brief = ISO_DATE.test(date) ? await getBrief(date) : null;
  if (!brief) return { title: "No brief for that day" };
  return { title: `${longDate(date)}, ${VERDICT[brief.data_pack.chance.verdict].label.toLowerCase()}` };
}

export default async function DayPage({ params, searchParams }: Props) {
  const { date } = await params;
  const sp = await searchParams;
  const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);
  if (!ISO_DATE.test(date)) notFound();
  const brief = await getBrief(date);
  if (!brief) notFound();

  const pack = brief.data_pack;
  // Calls are written only on the live site; the synthetic copy shows the form switched off.
  const liveMode = (() => { const r = configOrError(); return "config" in r && r.config.mode === "supabase"; })();
  const { chance } = pack;
  const nav_ = await neighbours(date);
  const v = VERDICT[chance.verdict];
  // The written brief, if any, joined to the pack's cards by id. Fails closed: see lib/written.ts.
  const explainers = explainersOf(pack);
  // brief-draft/5 writes only about the events code built (status pass); see lib/written.ts.
  const eventIds = (explainers?.items ?? []).filter((e) => e.status === "pass").map((e) => e.id);
  const written = checkWritten(brief.written, date, pack.cards.map(cardId), brief.pack_hash, eventIds);
  if (written.state === "withheld") {
    // For the owner, in the server log. The reader sees only that it was withheld.
    console.warn(`[brief] ${date}: written brief withheld: ${written.reasons.join("; ")}`);
  }
  const statusText =
    written.state === "shown" ? "Written brief, checked against the numbers"
    : written.state === "withheld" ? "Statistics only"
    : STATUS_TEXT[brief.status];

  const shown = written.state === "shown";
  const hasCards = pack.cards.length > 0;
  const hasEvents = (pack.events_today ?? []).length > 0 || (pack.reactions ?? []).length > 0;
  const dayHref = `/days/${date}`;
  const sections = referenceSections(pack, date);
  const cardProps = (c: Card, i: number) => ({
    card: c, rank: i + 1, status: brief.status, date,
    written: shown ? { card: written.byCard.get(cardId(c))!, sources: written.brief.sources } : undefined,
    withheld: written.state === "withheld",
    news: pack.news,
  });

  // At most one panel, from the URL. An unknown id opens nothing.
  const cardParam = one(sp.card);
  // Each event as the page reads it: with the writer's words and what code accepted when the brief passed.
  const readings = new Map((explainers?.items ?? []).map((e) => [e.id, readEvent(e, explainers!, shown ? {
    explainer: written.byEvent.get(e.id), refused: written.refused.get(e.id),
  } : undefined)]));
  const eventParam = cardParam ? undefined : one(sp.event);
  const openEvent = isEventId(eventParam) ? explainers?.items.find((e) => e.id === eventParam) : undefined;
  const refParam = cardParam || openEvent ? undefined : one(sp.ref);
  const openCard = cardParam ? pack.cards.findIndex((c) => cardId(c) === cardParam) : -1;
  // The open card's past cases, researched later: read only for the card on screen.
  const studies = await readCaseStudies(openCard >= 0 ? pack.cards[openCard]!.past_cases?.items ?? [] : []);
  // Its later timing, if any, for this pack only; a failed or missing read is no note.
  const retime = openCard >= 0 ? await readCardRetime(date, brief.pack_hash, cardId(pack.cards[openCard]!)) : null;
  const openRef = refParam ? sections.find((s) => s.id === refParam) : undefined;

  const nav = [
    shown ? { href: "#brief-headline", label: "Story" } : null,
    explainers && explainers.items.length > 0 ? { href: "#events-title", label: "Events today" } : null,
    { href: "#cards-title", label: "Flags" },
    { href: `${dayHref}?ref=glance`, label: "Market" },
    (pack.sector_table ?? []).length > 0 ? { href: `${dayHref}?ref=sectors`, label: "Sectors" } : null,
    hasEvents ? { href: `${dayHref}?ref=events`, label: "Events" } : null,
  ].filter((x): x is { href: string; label: string } => x !== null);

  // Reading order: what happened, then why, then how sure, then the reference.
  return (
    <div className="day">
      <PanelLinks />
      <RevealedTiles date={date} />
      <p className="crumb"><Link href="/days">All trading days</Link></p>

      <div className="day-head">
        <h1>{longDate(date)}</h1>
        <div className="day-head__meta">
          <VerdictMark verdict={chance.verdict} />
          <span data-testid="brief-status">{statusText}</span>
        </div>
        {/* The count against chance, always in view; the panel below explains it. */}
        <p className="day-head__chance" data-testid="head-chance">
          <a href="#chance">
            {num(chance.flags, 0)} {chance.flags === 1 ? "flag" : "flags"}, {aboutExpected(chance.expected)} expected by chance
          </a>
        </p>
      </div>

      <SectionNav links={nav} />

      {/* The story and the numbers side by side on wide screens. With no story to sit beside,
          the numbers are one compact strip, so the cards are not pushed below an empty column. */}
      <div className={shown || written.state === "withheld" ? "day-top day-top--beside" : "day-top"} data-testid="day-top">
        {shown && (
          <BriefTop
            date={date}
            brief={written.brief}
            jump={hasCards ? { to: "cards-title", text: chance.verdict === "quiet" ? "Go to today’s rarest moves" : "Go to the flagged events" } : undefined}
          />
        )}
        {written.state === "withheld" && <BriefWithheld />}
        <KeyNumbers rows={pack.glance} macro={pack.macro_glance} date={date} />
      </div>

      {/* A gap today changes how SPY reads, so it comes before the cards. */}
      <BenchmarkNotice benchmark={pack.benchmark} date={date} place="top" />

      {/* What was released today and how it came out: the news a reader has before a call, so never held back.
          On a day no event reacted, one quiet line in its place. */}
      {explainers && <EventsBand section={explainers} date={date} readings={readings} />}

      <section aria-labelledby="cards-title" data-testid="cards" className="day-cards">
        <div className="cards-head">
          {/* tabIndex -1: the brief's "Go to" link moves focus here. */}
          <h2 id="cards-title" tabIndex={-1}>{v.cardsTitle}</h2>
          {/* The count against chance is the chance panel's; this line only says how flags became cards. */}
          {hasCards && pack.cards.length < chance.flags && (
            <p data-testid="cards-grouping-line">
              Flags that moved together share a card, and the rarest {num(pack.cards.length, 0)} are shown.
            </p>
          )}
        </div>
        {!hasCards ? (
          <p className="empty">No move passed both the z-score and the percentile test today.</p>
        ) : (
          <TileRow count={pack.cards.length} label={v.cardsTitle}>
            {pack.cards.map((c, i) => (
              <li key={cardAnchor(c)}>
                <CardTile {...cardProps(c, i)} />
              </li>
            ))}
          </TileRow>
        )}
      </section>

      <div className="day-after">
        <ChancePanel chance={chance} hasCards={hasCards} news={pack.news} />
        <div className="day-notices">
          {/* A check that did not run, so that no news flag is not read as quiet news. */}
          <NewsCoverageLine news={pack.news} />
          <DataQuality rows={pack.data_quality} />
          <Completeness value={pack.completeness} names={pack.held_back_names as Record<string, unknown> | null | undefined} />
          <BenchmarkNotice benchmark={pack.benchmark} date={date} place="notices" />
        </div>
      </div>

      {shown && <BriefEnd brief={written.brief} />}

      <ReferenceBand sections={sections} date={date} />

      <nav className="day-nav" aria-label="Other trading days">
        {nav_.older && <Link href={`/days/${nav_.older}`}>Earlier day: {longDate(nav_.older)}</Link>}
        {nav_.newer && <Link className="day-nav__newer" href={`/days/${nav_.newer}`}>Later day: {longDate(nav_.newer)}</Link>}
      </nav>

      {openCard >= 0 && (
        <DetailPanel key={`card-${cardParam}`} closeHref={dayHref} returnTo={cardAnchor(pack.cards[openCard]!)} label={`Card ${openCard + 1} of ${pack.cards.length}`}>
          <CardDetail
            {...cardProps(pack.cards[openCard]!, openCard)}
            caseParam={one(sp.case)}
            studies={studies}
            retime={retime}
            call={{
              date,
              cardId: cardId(pack.cards[openCard]!),
              target: callTargetOf(pack.cards[openCard]!.check, pack.cards[openCard]!.lead.subject),
              startsAt: pack.session?.next_date && pack.session.next_close
                ? { date: pack.session.next_date, close: pack.session.next_close } : null,
              benchmarks: pack.glance.map((g) => g.ticker),
              enabled: liveMode,
              readerOnly: isInvitedReader(await currentReader()),
            }}
          />
        </DetailPanel>
      )}
      {openEvent && explainers && (
        <DetailPanel key={`event-${openEvent.id}`} closeHref={dayHref} returnTo={`event-${openEvent.id}`}
          label={`Event ${explainers.items.indexOf(openEvent) + 1} of ${explainers.items.length}`}>
          <EventDetail e={openEvent} section={explainers} reading={readings.get(openEvent.id)}
            sources={shown ? written.brief.sources : []} />
        </DetailPanel>
      )}
      {openRef && (
        <DetailPanel key={`ref-${openRef.id}`} closeHref={dayHref} returnTo={`ctx-${openRef.id}`} label="More about the day">
          {/* The dialog is the region, named by this heading; a second region with the same name would be noise. */}
          <div className="detail-ref" data-testid={`ref-${openRef.id}`}>
            <h2 id="panel-title" tabIndex={-1}>
              <span id={sectionTitleId(openRef.id)}>{openRef.title}</span>
            </h2>
            <div className="ctx__body">{openRef.body}</div>
          </div>
        </DetailPanel>
      )}
    </div>
  );
}
