"use client";
import { useLinkStatus } from "next/link";

/**
 * Put inside a <Link> that opens a page the server renders on the click. While the click waits on the server, the
 * link's words get a 3px accent underline (Search, a magnifier on a phone, a bar under its box): CSS
 * a:has(> .link-pending[data-pending]) in globals.css. The mark shows only after 120 ms, so a fast click shows
 * nothing, and it is static. The span has no box and no text, so the link's name and layout are unchanged; the route
 * announcer already speaks the new page, so the mark says nothing to a screen reader.
 *
 * Why not loading.tsx: measured on 12-10 (Unit 8), a loading boundary holds every page's content back about 300 ms
 * after its fallback shows (React's Suspense reveal hold), and app/morning/loading.tsx added 2 reads to every click
 * away from /morning. This costs no read and no time.
 */
export function LinkPending() {
  const { pending } = useLinkStatus();
  return <span className="link-pending" aria-hidden="true" data-pending={pending ? "" : undefined} />;
}
