import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { forReader } from "@/components/ForReader";
import { Completeness } from "@/components/Completeness";
import { Outcome } from "@/components/EventDetail";
import { LinkPending } from "@/components/LinkPending";
import { StepPractice } from "@/components/StepPractice";
import { SwingNote } from "@/components/SwingNote";
import { currentReader } from "@/lib/auth";
import { getBrief } from "@/lib/briefs";
import { configOrError } from "@/lib/config";
import { readingsOf, writtenOf } from "@/lib/day-events";
import { isIsoDate } from "@/lib/entities";
import { eventHref, explainersOf, heldToday, isEventId, plainNumber, practiseHref, rowState } from "@/lib/events";
import { mediumDate } from "@/lib/format";
import { calledOn, pageNames } from "@/lib/names";
import { whose } from "@/lib/page-memory";
import { NOT_OFFERED, askedMarkets, heldMarkets, notOffered } from "@/lib/step-practice";

type Props = { params: Promise<{ date: string; event: string }> };

async function read({ params }: Props) {
  const { date, event } = await params;
  if (!isIsoDate(date) || !isEventId(event)) return null;
  const brief = await getBrief(date);
  const section = brief && explainersOf(brief.data_pack);
  const e = section?.items.find((x) => x.id === event);
  return brief && section && e ? { brief, section, e, date } : null;
}

export async function generateMetadata(props: Props): Promise<Metadata> {
  if ("error" in configOrError()) return { title: "Not set up" };
  const at = await read(props);
  return { title: at ? `Name the usual moves: ${at.e.name}` : "No such event" };
}

/**
 * One event, asked before it is answered. What the page holds of the answer is nothing: it says how the event came out
 * and names the markets, and everything else (each usual direction, each move, the steps' own words) comes only in the
 * reply to the form (actions.ts). News quotes are left out too, since a quote may say what the market did.
 */
async function PracticePage(props: Props) {
  const at = await read(props);
  if (!at) notFound();
  const { brief, section, e, date } = at;
  const pack = brief.data_pack;
  const names = pageNames(pack as { held_back_names?: unknown; display?: unknown });
  const r = readingsOf(section, writtenOf(brief, section), { tickers: heldToday(pack), names }).get(e.id)!;
  const no = notOffered(e, r, pack);
  const called = calledOn(pack);
  return (
    <article className="practise-page" data-testid="practise-page">
      <p className="crumb"><Link href={eventHref(date, e)}>Back to the event<LinkPending /></Link></p>
      <h1>{e.name}</h1>
      <p className="event-detail__when">{e.date ? mediumDate(e.date) : null}{e.date && e.when ? ", " : null}{e.when}</p>
      {no ? <p className="notice" data-testid="practise-off">{NOT_OFFERED[no]}</p> : (
        <>
          <Completeness value={pack.completeness} names={names} />
          <section aria-labelledby="practise-outcome">
            <h2 id="practise-outcome">How it came out</h2>
            <Outcome e={e} r={r} sources={[]} quotes={false} />
          </section>
          <StepPractice date={date} event={e.id} here={practiseHref(date, e)} back={eventHref(date, e)} who={whose(await currentReader())} markets={askedMarkets(r, called)} flat={plainNumber(r.flatSwings)}
            moved={rowState(e) !== "pending"} held={heldMarkets(r, called)} note={<SwingNote plain />} />
        </>
      )}
    </article>
  );
}

export default forReader(PracticePage);
