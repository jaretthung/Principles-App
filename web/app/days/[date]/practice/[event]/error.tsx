"use client";
import { useParams, usePathname } from "next/navigation";
import { STOPPED } from "@/lib/practice-guard";

/** The same words as the plain page a stopped form gets without the page's code (lib/practice-guard.ts). */
export default function Stopped() {
  const { date, event } = useParams<{ date: string; event: string }>();
  // Whole page loads, not router links: the page is asked for afresh after whatever stopped it.
  return (
    <div className="practise-page" data-testid="practise-stopped">
      <h1>{STOPPED.title}</h1>
      <p>{STOPPED.text}</p>
      <p><a href={usePathname()}>Start again</a></p>
      <p><a href={`/days/${date}?event=${event}`}>Back to the event</a></p>
    </div>
  );
}
