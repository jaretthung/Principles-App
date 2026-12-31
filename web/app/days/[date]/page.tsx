import { forReader } from "@/components/ForReader";
import { hrefFor } from "@/lib/entities";
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { getBrief } from "@/lib/briefs";
import { configOrError } from "@/lib/config";
import { longDate } from "@/lib/format";
import { VERDICT } from "@/lib/verdict";
import { DayView, type DaySearch } from "@/components/DayView";

type Props = {
  params: Promise<{ date: string }>;
  searchParams: Promise<DaySearch>;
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

async function DayPage({ params, searchParams }: Props) {
  const { date } = await params;
  if (!ISO_DATE.test(date)) notFound();
  const brief = await getBrief(date);
  if (!brief) notFound();
  return <DayView brief={brief} sp={await searchParams} at={hrefFor({ kind: "day", date })} />;
}

export default forReader(DayPage);
