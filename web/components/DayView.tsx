import { hrefFor } from "@/lib/entities";
import Link from "next/link";
import { LinkPending } from "@/components/LinkPending";
import { readCaseStudies } from "@/lib/case-studies";
import { otherDays } from "@/lib/stock-cards";
import { readCardRetime } from "@/lib/retimes-read";
import type { Card } from "@/lib/types";
import { currentReader, isInvitedReader } from "@/lib/auth";
import { cardAnchor, cardId, cardName, relationOf } from "@/lib/describe";
import { baseRateOf } from "@/lib/base-rate";
import { callTargetOf, dayIsOver } from "@/lib/calls";
import { afterCards, readingsOf, writtenOf } from "@/lib/day-events";
import { notOffered } from "@/lib/step-practice";
import { BriefEnd, BriefTop, BriefWithheld } from "@/components/WrittenBrief";
import { longDate, mediumDate, monthDay, num } from "@/lib/format";
import { STATUS_TEXT, VERDICT, WRITTEN_BY_CODE, WRITTEN_CHECKED, aboutExpected } from "@/lib/verdict";
import { noCause, writtenByCode } from "@/lib/written";
import { CardDetail, CardTile, cardHref } from "@/components/CardView";
import { BenchmarkNotice } from "@/components/BenchmarkNotice";
import { ChancePanel } from "@/components/ChancePanel";
import { FUND_LINK_SECTIONS, referenceSections } from "@/components/Context";
import { sectionTitleId } from "@/components/Ctx";
import { ReferenceBand } from "@/components/ReferenceBand";
import { DetailPanel } from "@/components/DetailPanel";
import { TileRow } from "@/components/TileRow";
import { PanelLinks } from "@/components/PanelLinks";
import { PracticeLine } from "@/components/Practice";
import { calledOn, NAMES_NOTE, pageNames } from "@/lib/names";
import { KeyNumbers } from "@/components/KeyNumbers";
import { MarketStrip } from "@/components/MarketStrip";
import { marketStrip } from "@/lib/market-strip";
import { SectionNav } from "@/components/SectionNav";
import { VerdictMark } from "@/components/VerdictMark";
import { ReleasesLine } from "@/components/ReleasesLine";
import { DayNotices } from "@/components/DayNotices";
import { EventDetail } from "@/components/EventDetail";
import { eventHref, explainersOf, heldToday, isEventId, practiseHref } from "@/lib/events";
import { surprisesOf } from "@/lib/surprises";
import { industryDrivers, industryTickers, readLibrary, releaseLinksFrom } from "@/lib/boards-read";
import { neighbours } from "@/lib/briefs";
import { sameRelease } from "@/lib/same-release";
import { configOrError } from "@/lib/config";
import type { Brief } from "@/lib/types";
import { Term } from "@/components/Term";
import { DayAsk, DayQuiz } from "@/components/DayTutor";
import { dayOffer } from "@/lib/tutor/day-offer";

export type DaySearch = { card?: string | string[]; ref?: string | string[]; case?: string | string[]; event?: string | string[] };

/**
 * One day, read from "what happened" to "why": the page at /days/<date>, and
 * the front door (/) for the newest day. `at` is the path it is shown at, so
 * every panel link, Close and the section nav stay on that path; the other
 * days are always linked by date.
 */
export async function DayView({ brief, sp, at }: { brief: Brief; sp: DaySearch; at: string }) {
  const date = brief.date;
  const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);
  const pack = brief.data_pack;
  // Calls are written only on the live site; the synthetic copy shows the form switched off.
  const liveMode = (() => { const r = configOrError(); return "config" in r && r.config.mode === "supabase"; })();
  const reader = await currentReader();
  const readerOnly = isInvitedReader(reader);
  // Whether this reader can record a call here at all: practice mode's wording promises a call only then.
  const canCall = liveMode && !readerOnly;
  const { chance } = pack;
  // The written brief, if any, joined to the pack's cards by id. Fails closed: see lib/written.ts.
  const explainers = explainersOf(pack);
  const written = writtenOf(brief, explainers);
  if (written.state === "withheld") {
    // For the owner, in the server log. The reader sees only that it was withheld.
    console.warn(`[brief] ${date}: written brief withheld: ${written.reasons.join("; ")}`);
  }
  // The tutor, for the owner only and only where it's on: decided here, never in the browser. Started now so its
  // reads (if any) run beside the page's own; awaited at the end, at most DAY_OFFER_MS, and it never throws.
  const tutorOffer = dayOffer(
    {
      env: process.env,
      reader,
      store: async () => {
        const { createClient } = await import("@/lib/supabase/server");
        const { supabaseStore } = await import("@/lib/tutor/supabase-store");
        return supabaseStore(await createClient());
      },
    },
    date,
    written.state === "shown",
  );
  // Markets today, from the pack's optional display.glance; an older pack keeps the key numbers strip.
  const strip = marketStrip(pack, date);
  // A day with a release that passed shows which principles it tested, from tonight's library board.
  const hasRelease = (explainers?.items ?? []).some((e) => e.status === "pass" && e.kind === "release");
  // At most one panel, from the URL. An unknown id opens nothing.
  const cardParam = one(sp.card);
  const openCard = cardParam ? pack.cards.findIndex((c) => cardId(c) === cardParam) : -1;
  // The other days the open card's stock had one: a read only where a card is open, started here so it runs beside the
  // rest, given up on after a second (lib/stock-cards.ts). It never rejects.
  const otherRead = openCard >= 0 ? otherDays(pack.cards[openCard]!.ticker, date) : null;
  // The research on its past cases, and its own later timing, if any, for this pack only: read for the card on screen
  // alone, started here with the rest and awaited below; a failed or missing read is no note.
  const studiesRead = openCard >= 0 ? readCaseStudies(pack.cards[openCard]!.past_cases?.items ?? []) : null;
  const retimeRead = openCard >= 0 ? readCardRetime(date, brief.pack_hash, cardId(pack.cards[openCard]!)) : null;
  // The other days the open event's release stood on, as for the card's stock (lib/same-release.ts). It never rejects.
  const eventParam = cardParam ? undefined : one(sp.event);
  const openEvent = isEventId(eventParam) ? explainers?.items.find((e) => e.id === eventParam) : undefined;
  const releaseRead = openEvent && explainers ? sameRelease(openEvent, explainers.items, date, "event") : null;
  // The page's three other reads need only the brief, not each other, so they start together here and each is awaited
  // where it is used, in the order they were always awaited: the board's drivers, the days either side, the library. Each
  // read is under the same condition as when they ran one after the other (unit 8b). The days either side are the only
  // one that can fail the page, and still do so at their own await; the other two never reject (boards-read's
  // guarded()). The handler below is a separate, discarded one: it only marks a failure as handled if the page fails
  // first and leaves a read unawaited. Every await below sees the read's own promise, so a failure still surfaces there.
  const driversRead = strip ? industryDrivers() : null;
  const navRead = neighbours(date);
  const libraryRead = hasRelease ? readLibrary() : null;
  for (const p of [driversRead, navRead, libraryRead, studiesRead, retimeRead]) p?.catch(() => {});
  // dayOffer never rejects (lib/tutor/day-offer.ts); the same discarded handler anyway, so a page that fails first
  // leaves no unhandled rejection whatever dayOffer becomes.
  tutorOffer.catch(() => {});
  // A row that shows one of the industries board's drivers links to that driver's view, by the strip_id the board
  // stores; carrying this day, so the page can say when its board is not this day's. No board, no links.
  const stripLinks = driversRead
    ? new Map([...(await driversRead)].map(([id, d]) => [id, hrefFor({ kind: "driver", id: d, from: date })]))
    : null;
  const nav_ = await navRead;
  const v = VERDICT[chance.verdict];
  // When code wrote the brief in the model's place, the line at the top says so and leads to the reason above the
  // story. A day code writes by design (no reason stored) keeps the ordinary line, as it has no such notice.
  const statusText =
    written.state === "shown" ? (writtenByCode(written.brief) !== null
      ? <a href="#brief">{WRITTEN_BY_CODE}</a>
      : WRITTEN_CHECKED)
    : written.state === "withheld" ? "Statistics only"
    : STATUS_TEXT[brief.status];

  const shown = written.state === "shown";
  // No story and no cause for practice mode to hold back: nothing written, held back, or written by code.
  const nothing = !shown || noCause(written.brief) !== null;
  const hasCards = pack.cards.length > 0;
  // The day's cards, for practice mode's day gate: the story opens once every one of them is open.
  const ids = pack.cards.map(cardId);
  // Where the last card leads: the day's cause; where code wrote the day, or nothing is written, its releases.
  const after = afterCards(written, explainers);
  const hasEvents = (pack.events_today ?? []).length > 0 || (pack.reactions ?? []).length > 0;
  // Held-back tickers by name: the day's own name, else the names file's, else the ticker.
  const heldNames = pageNames(pack as { held_back_names?: unknown; display?: unknown });
  const called = calledOn(pack);
  // Prices held back today, from any source the pack carries: masked in every event that reads them.
  const held = { tickers: heldToday(pack), names: heldNames };
  // Once on the page, under the cards, or at its foot on a day without any.
  const namesNote = <p className="footnote names-note" data-testid="names-note">{NAMES_NOTE}</p>;
  const dayHref = at;
  const facts = { ...pack, date, held: held.tickers };
  const cardProps = (c: Card, i: number) => ({
    card: c, rank: i + 1, status: brief.status, date, at,
    written: shown ? { card: written.byCard.get(cardId(c))!, sources: written.brief.sources, none: noCause(written.brief) } : undefined,
    withheld: written.state === "withheld",
    news: pack.news,
  });

  // Each event as the page reads it: with the writer's words and what code accepted when the brief passed.
  const readings = readingsOf(explainers, written, held);
  // Each release against its naive proxy, and the principles it tested (read only on a day with a release).
  const surprises = surprisesOf(pack);
  const links = libraryRead ? releaseLinksFrom(date, await libraryRead, nav_.newer === null) : ({ state: "none" } as const);
  const refParam = cardParam || openEvent ? undefined : one(sp.ref);
  // The open card's neighbours, for the panel's Previous and Next.
  const stepTo = (i: number) => {
    const c = pack.cards[i];
    return c ? { href: cardHref(date, c, at), name: cardName(c) } : null;
  };
  // The open event's, in the order of the day's list and by the name each has there: never how one came out.
  const eventAt = openEvent && explainers ? explainers.items.indexOf(openEvent) : -1;
  const eventStep = (i: number) => {
    const e = explainers?.items[i];
    return e ? { href: eventHref(date, e, at), name: e.name } : null;
  };
  // What the open card's call can be about.
  const openTarget = openCard >= 0 ? callTargetOf(pack.cards[openCard]!.check, pack.cards[openCard]!.lead.subject) : null;
  const studies = studiesRead ? await studiesRead : undefined;
  const retime = await retimeRead;
  // The board's tickers are read only for a panel whose names link to it: no board read on any other view.
  const sections = referenceSections(pack, date, refParam && FUND_LINK_SECTIONS.has(refParam) ? await industryTickers() : new Set<string>(), at);
  const openRef = refParam ? sections.find((s) => s.id === refParam) : undefined;

  const nav = [
    shown ? { href: "#brief", label: "Story" } : null,
    explainers && explainers.items.length > 0 ? { href: "#events", label: `Events on ${monthDay(date)}` } : null,
    { href: "#cards-title", label: "Flags" },
    { href: `${dayHref}?ref=glance`, label: "Market" },
    (pack.sector_table ?? []).length > 0 ? { href: `${dayHref}?ref=sectors`, label: "Sectors" } : null,
    // By its panel’s own title: the day’s releases have a link of their own above.
    hasEvents ? { href: `${dayHref}?ref=events`, label: "Events and reactions" } : null,
  ].filter((x): x is { href: string; label: string } => x !== null);

  const tutor = await tutorOffer;

  // Reading order: what happened, then why, then how sure, then the reference.
  return (
    // data-day: the head script opens this day's revealed tiles even before (or without) the page's code.
    <div className="day" data-day={date} data-day-cards={hasCards ? JSON.stringify(ids) : undefined}>
      <PanelLinks />
      {/* At the front door the nav's Days tab is the way to the list; a crumb there would repeat it. */}
      {at !== "/" && <p className="crumb"><Link href="/days">All trading days<LinkPending /></Link></p>}

      <div className="day-head">
        <h1>{longDate(date)}</h1>
        <div className="day-head__meta">
          <VerdictMark verdict={chance.verdict} />
          <span data-testid="brief-status">{statusText}</span>
        </div>
        {/* The count against chance, always in view, with what was counted; the panel it links to explains a flag. */}
        <p className="day-head__chance" data-testid="head-chance">
          <a href="#chance">
            {num(chance.flags, 0)} {chance.flags === 1 ? "flag" : "flags"} in {num(chance.tests, 0)} tests for anything unusual, {aboutExpected(chance.expected)} expected by chance
          </a>
        </p>
      </div>

      <SectionNav links={nav} />

      {/* What the markets did, before anyone's story of why: facts only, so never held back. */}
      {strip && <MarketStrip title={`Markets on ${monthDay(date)}`} rows={strip} links={stripLinks ?? undefined} />}

      {/* A gap today changes how SPY reads, so it comes before the story and the cards, open. */}
      <BenchmarkNotice benchmark={pack.benchmark} date={date} place="top" />

      {/* The story and the key numbers side by side on wide screens (older packs, with no strip above). With no
          story to sit beside, the numbers are one compact strip, so the cards are not pushed below an empty column.
          A withheld notice is not a story: it is a line, full width above the compact numbers (the planner's ruling). */}
      {/* Before the story, since a quiz is about what happened and why: after reading it, it's too late. */}
      {tutor && <DayQuiz date={date} quiz={tutor.quiz} />}

      {(!strip || shown || written.state === "withheld") && (
      <div className={!strip && shown ? "day-top day-top--beside" : "day-top"} data-testid="day-top">
        {shown && (
          <BriefTop
            date={date}
            brief={written.brief}
            canCall={canCall}
            dayCards={ids}
            jump={hasCards ? {
              to: "cards-title",
              // Which of the day’s flags a reader has read, nobody knows, so that link stays.
              ...(chance.verdict === "quiet" ? { text: "Go to this day’s rarest moves", givesWay: true } : { text: "Go to the day’s flags" }),
              earlier: nav_.older ? { href: hrefFor({ kind: "day", date: nav_.older }), text: `Earlier day: ${longDate(nav_.older)}` } : undefined,
            } : undefined}
          />
        )}
        {written.state === "withheld" && <BriefWithheld />}
        {!strip && <KeyNumbers rows={pack.glance} macro={pack.macro_glance} date={date} />}
      </div>
      )}

      {/* What was released today and how it came out: the news a reader has before a call, so never held back. One
          closed line of names, the band inside it; on a day with none, the band's one quiet line saying so. */}
      {explainers && <ReleasesLine section={explainers} date={date} at={at} readings={readings} surprises={surprises} links={links} held={held.tickers} called={called} dayCards={ids} />}
      {/* Their explanations failed that night, the events themselves did not: said, or the day would read as one without any. */}
      {pack.event_explainers?.error && (pack.events_today ?? []).length > 0 && (
        <p className="quiet-line events-none" data-testid="events-unexplained">
          This day’s scheduled events could not be explained. They are listed under{" "}
          <Link href={`${dayHref}?ref=events`} scroll={false} prefetch={false} data-panel-link="">Events and reactions<LinkPending /></Link>.
        </p>
      )}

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
          {hasCards && <PracticeLine canCall={canCall} noCause={nothing} />}
        </div>
        {/* The notices change what the cards mean, so they come before them, under their heading: heading, caveat,
            cards. One closed line naming each kind; below the heading, it never pushes the cards off the first screen. */}
        <DayNotices news={pack.news} dataQuality={pack.data_quality} completeness={pack.completeness} names={heldNames}
          benchmark={pack.benchmark} date={date} />
        {!hasCards ? (
          <p className="empty">No move passed both the <Term id="robust-z">robust z</Term> and the <Term id="percentile">percentile</Term> test on this day.</p>
        ) : (
          <>
            <TileRow label={v.cardsTitle}>
              {pack.cards.map((c, i) => (
                <li key={cardAnchor(c)}>
                  <CardTile {...cardProps(c, i)} pack={facts} />
                </li>
              ))}
            </TileRow>
            {namesNote}
          </>
        )}
      </section>

      {shown && <BriefEnd brief={written.brief} date={date} dayCards={ids} />}

      {tutor && <DayAsk href={tutor.ask} />}

      <ReferenceBand sections={sections} date={date} at={at} />

      {/* How the day stands against chance; the head line says the count, this explains it. */}
      <div className="day-after">
        {!hasCards && namesNote}
        <ChancePanel chance={chance} hasCards={hasCards} news={pack.news} />
      </div>

      <nav className="day-nav" aria-label="Other trading days">
        {nav_.older && <Link href={hrefFor({ kind: "day", date: nav_.older })}>Earlier day: {longDate(nav_.older)}<LinkPending /></Link>}
        {nav_.newer && <Link className="day-nav__newer" href={hrefFor({ kind: "day", date: nav_.newer })}>Later day: {longDate(nav_.newer)}<LinkPending /></Link>}
      </nav>

      {openCard >= 0 && (
        <DetailPanel key={`card-${cardParam}`} closeHref={dayHref} returnTo={cardAnchor(pack.cards[openCard]!)} day={mediumDate(date)} label={`Card ${openCard + 1} of ${pack.cards.length}`}
          prev={stepTo(openCard - 1)} next={stepTo(openCard + 1)}>
          <CardDetail
            {...cardProps(pack.cards[openCard]!, openCard)}
            pack={facts}
            caseParam={one(sp.case)}
            studies={studies}
            retime={retime}
            other={await otherRead}
            events={explainers?.items}
            after={after ? { cards: ids, to: after } : undefined}
            call={{
              date,
              cardId: cardId(pack.cards[openCard]!),
              target: openTarget!,
              base: baseRateOf(pack.cards[openCard]!.similar_trigger, pack.cards[openCard]!.ticker, {
                context: relationOf(pack.cards[openCard]!, pack.cards[openCard]!.similar_trigger) === "context",
                relativeOnly: openTarget!.relativeOnly, instruments: openTarget!.instruments,
              }),
              startsAt: pack.session?.next_date && pack.session.next_close
                ? { date: pack.session.next_date, close: pack.session.next_close } : null,
              over: dayIsOver(nav_.newer, pack.session, liveMode ? Date.now() : null),
              benchmarks: pack.glance.map((g) => g.ticker),
              enabled: liveMode,
              readerOnly,
            }}
          />
        </DetailPanel>
      )}
      {openEvent && explainers && (
        <DetailPanel key={`event-${openEvent.id}`} closeHref={dayHref} returnTo={`event-${openEvent.id}`}
          day={mediumDate(date)} label={`Event ${eventAt + 1} of ${explainers.items.length}`}
          of="event" prev={eventStep(eventAt - 1)} next={eventStep(eventAt + 1)}>
          <EventDetail e={openEvent} section={explainers} reading={readings.get(openEvent.id)}
            sources={shown ? written.brief.sources : []} date={date} dayCards={ids} canCall={canCall} cards={pack.cards} at={at} called={called}
            noCause={nothing}
            other={await releaseRead}
            practise={notOffered(openEvent, readings.get(openEvent.id)!, pack) ? undefined : practiseHref(date, openEvent)} />
        </DetailPanel>
      )}
      {openRef && (
        <DetailPanel key={`ref-${openRef.id}`} closeHref={dayHref} returnTo={`ctx-${openRef.id}`} day={mediumDate(date)} label="More about the day">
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
