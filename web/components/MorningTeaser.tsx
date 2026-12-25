import Link from "next/link";
import { LinkPending } from "@/components/LinkPending";
import { etToday } from "@/lib/et";
import { longDate } from "@/lib/format";
import { teaser } from "@/lib/morning-read";

/**
 * The front door's line about the newest morning briefing, and the way to it. Its opener tells yesterday's causes, so
 * with practice mode on (html[data-hide-why], set before first paint) the opener gives way to a line that says only
 * whether the briefing is this morning's: CSS decides, so nothing flashes and nothing needs script. With no opener to
 * show (an unknown version), that line shows either way. An edition written by code has no opener and no story: its
 * line says what the page has instead, never that a briefing is ready, and its link calls it a page. Never hidden
 * whole; absent only when there is no briefing or it can't be read. `now`: the request's time, for "this morning" in
 * New York.
 */
export async function MorningTeaser({ now }: { now: number }) {
  const t = await teaser();
  if (!t) return null;
  const first = t.opener;
  const today = t.date === etToday(now);
  const line = t.codeOnly
    ? today ? "This morning’s page has markets and the calendar only." : `The newest page is from ${longDate(t.date)}, with markets and the calendar only.`
    : today ? "This morning’s briefing is ready." : `The newest briefing is from ${longDate(t.date)}.`;
  return (
    <aside className="mteaser" aria-label="Morning briefing" data-testid="morning-teaser">
      <p className={first ? "mteaser__ready" : undefined} data-testid="morning-teaser-ready">{line}</p>
      {first && (
        <p className="mteaser__opener" data-testid="morning-teaser-opener">
          {first}
        </p>
      )}
      <p className="mteaser__go">
        <Link href="/morning" data-testid="morning-teaser-link">{t.codeOnly ? "Open the morning page" : "Read the morning briefing"} for {longDate(t.date)}<LinkPending /></Link>
      </p>
    </aside>
  );
}
