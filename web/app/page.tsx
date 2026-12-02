import { redirect } from "next/navigation";
import { newestBriefDate } from "@/lib/briefs";

/** The front door is the newest day; with no briefs yet, the list says so. */
export default async function Home() {
  const newest = await newestBriefDate();
  redirect(newest ? `/days/${newest}` : "/days");
}
