import type { Metadata } from "next";
import { cache } from "react";
import { forReader } from "@/components/ForReader";
import { configOrError } from "@/lib/config";
import { etToday } from "@/lib/et";
import { longDate } from "@/lib/format";
import { newestEdition, olderDate } from "@/lib/morning-read";
import { eventDay } from "@/lib/morning-events";
import { MorningUnavailable, MorningView } from "@/components/MorningView";
import { mayRecordCalls } from "@/lib/auth";

/** The newest briefing, read once per request for the title and the page. */
const newest = cache(newestEdition);

export async function generateMetadata(): Promise<Metadata> {
  if ("error" in configOrError()) return { title: "Not set up" };
  const n = await newest();
  return { title: n.state === "ok" ? `Morning briefing, ${longDate(n.edition.date)}` : "Morning briefing" };
}

/** The newest morning briefing, at /morning; each is also at /morning/<date>. */
async function Morning() {
  const n = await newest();
  // No briefing at all, or a newest one this page won't show (said so, with the way to the one before it).
  if (n.state === "not_set_up") return <MorningUnavailable doubted={null} older={null} notSetUp />;
  if (n.state === "none") return <MorningUnavailable doubted={null} older={null} />;
  if (n.state === "doubted") return <MorningUnavailable doubted={n.date} older={await olderDate(n.date)} />;
  const e = n.edition;
  const [older, events] = await Promise.all([olderDate(e.date), eventDay(e.agenda.day)]);
  return <MorningView e={e} older={older} newer={null} eventDay={events} canCall={await mayRecordCalls()} today={etToday(Date.now())} newest />;
}

export default forReader(Morning);
