import type { Metadata } from "next";
import { cache } from "react";
import { notFound } from "next/navigation";
import { forReader } from "@/components/ForReader";
import { configOrError } from "@/lib/config";
import { etToday } from "@/lib/et";
import { longDate } from "@/lib/format";
import { getEdition, newerDate, isNotSetUp, olderDate } from "@/lib/morning-read";
import { eventDay } from "@/lib/morning-events";
import { MorningUnavailable, MorningView } from "@/components/MorningView";
import { mayRecordCalls } from "@/lib/auth";

type Props = { params: Promise<{ date: string }> };
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

/** The date's briefing, read once per request for the title and the page. */
const edition = cache(async (date: string) => (ISO_DATE.test(date) ? getEdition(date) : null));

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  if ("error" in configOrError()) return { title: "Not set up" };
  const { date } = await params;
  const e = await edition(date);
  if (isNotSetUp(e)) return { title: "Morning briefing" };
  return { title: e ? `Morning briefing, ${longDate(e.date)}` : "No briefing for that day" };
}

async function MorningOn({ params }: Props) {
  const { date } = await params;
  const e = await edition(date);
  if (!e) notFound();
  if (isNotSetUp(e)) return <MorningUnavailable doubted={null} older={null} notSetUp />;
  const [older, newer, events] = await Promise.all([olderDate(e.date), newerDate(e.date), eventDay(e.agenda.day)]);
  return <MorningView e={e} older={older} newer={newer} eventDay={events} canCall={await mayRecordCalls()} today={etToday(Date.now())} newest={false} />;
}

export default forReader(MorningOn);
