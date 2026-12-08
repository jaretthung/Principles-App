import type { Metadata } from "next";
import { cache } from "react";
import { configOrError } from "@/lib/config";
import { longDate } from "@/lib/format";
import { newestEdition, olderDate } from "@/lib/morning-read";
import { eventDay } from "@/lib/morning-events";
import { MorningView } from "@/components/MorningView";

/** The newest briefing, read once per request for the title and the page. */
const newest = cache(newestEdition);

export async function generateMetadata(): Promise<Metadata> {
  if ("error" in configOrError()) return { title: "Not set up" };
  const e = await newest();
  return { title: e ? `Morning briefing, ${longDate(e.date)}` : "Morning briefing" };
}

/** The newest morning briefing, at /morning; each is also at /morning/<date>. */
export default async function Morning() {
  const e = await newest();
  if (!e) {
    return (
      <div className="morning" data-testid="morning-none">
        <h1 className="morning__title">Morning briefing</h1>
        <p>There’s no morning briefing yet. Each is written before the open, from what happened since the last close.</p>
      </div>
    );
  }
  const [older, events] = await Promise.all([olderDate(e.date), eventDay(e.agenda.day)]);
  return <MorningView e={e} older={older} newer={null} eventDay={events} />;
}
