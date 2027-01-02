import type { Metadata } from "next";
import { cache } from "react";
import { redirect } from "next/navigation";
import { forReader } from "@/components/ForReader";
import { getBrief, newestBriefDate } from "@/lib/briefs";
import { configOrError } from "@/lib/config";
import { longDate } from "@/lib/format";
import { VERDICT } from "@/lib/verdict";
import { DayView, type DaySearch } from "@/components/DayView";
import { MorningTeaser } from "@/components/MorningTeaser";

/** The newest day's brief, read once per request for the title and the page. */
const newest = cache(async () => {
  const date = await newestBriefDate();
  return date ? getBrief(date) : null;
});

export async function generateMetadata(): Promise<Metadata> {
  // The layout shows a configuration error in place of the page; the title must not throw first.
  if ("error" in configOrError()) return { title: "Not set up" };
  const brief = await newest();
  if (!brief) return { title: "Trading days" };
  return { title: `Latest day: ${longDate(brief.date)}, ${VERDICT[brief.data_pack.chance.verdict].label.toLowerCase()}` };
}

/**
 * The front door is the newest day, shown here at "/" (no redirect), so the
 * nav marks Latest day; its panels open at "/?card=…". With no brief yet, the list
 * of days says so.
 */
async function Home({ searchParams }: { searchParams: Promise<DaySearch> }) {
  const brief = await newest();
  if (!brief) redirect("/days");
  return (
    <>
      {/* The newest morning briefing, one read: its date and opener. */}
      <MorningTeaser now={Date.now()} />
      <DayView brief={brief} sp={await searchParams} at="/" />
    </>
  );
}

export default forReader(Home);
