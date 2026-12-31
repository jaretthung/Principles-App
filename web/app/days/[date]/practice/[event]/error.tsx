"use client";
import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useParams, usePathname } from "next/navigation";
import { stoppedAnswer } from "@/components/StepPractice";

/**
 * What stands here when the page's code sent an answer and nothing came back, or when the page itself could not be read.
 * The first keeps what was written and chosen: its button draws the form again from this page's memory, with no request,
 * so it works with the connection still down. It sends nothing by itself. A stopped form without the page's code gets a
 * plain page with its own words (lib/practice-guard.ts).
 */
export default function Stopped({ reset }: { reset: () => void }) {
  const { date, event } = useParams<{ date: string; event: string }>();
  const [answer] = useState(() => stoppedAnswer(date, event));
  const title = useRef<HTMLHeadingElement>(null);
  // The button that was pressed is gone, so the focus goes to what took its place.
  useEffect(() => { if (answer) title.current?.focus(); }, [answer]);
  // A whole page load asks for the page afresh after whatever stopped it, and empties it; the link to the event keeps the answer.
  const here = usePathname(), day = `/days/${date}?event=${event}`;
  return (
    <div className="practise-page" data-testid="practise-stopped">
      <h1 ref={title} tabIndex={-1}>{answer ? "No result came back" : "This page could not be shown just now"}</h1>
      {answer ? (
        <>
          <p>Something stopped your answer on the way there or back. Nothing was saved. What you wrote and chose is still here until you reload or close this page.</p>
          <p><button type="button" className="button button--primary" onClick={() => { answer.goBack(); reset(); }}>Back to your answer</button></p>
          <p>If this happens again, <a href={here}>start again, from empty</a>, or go back to the event, which can show how it went without this page.</p>
        </>
      ) : <p><a href={here}>Try again</a></p>}
      <p>{answer ? <Link href={day} prefetch={false}>Back to the event</Link> : <a href={day}>Back to the event</a>}</p>
    </div>
  );
}
