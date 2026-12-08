import Link from "next/link";
import { longDate } from "@/lib/format";
import { teaser } from "@/lib/morning-read";

/**
 * The front door's line about the newest morning briefing, and the way to it. Its opener tells yesterday's causes, so
 * with practice mode on (html[data-hide-why], set before first paint) the opener gives way to a line that only says
 * the briefing is ready: CSS decides, so nothing flashes and nothing needs script. Never hidden whole; absent only
 * when there is no briefing or it can't be read.
 */
export async function MorningTeaser() {
  const t = await teaser();
  if (!t) return null;
  const first = t.opener?.[0];
  return (
    <aside className="mteaser" aria-label="Morning briefing" data-testid="morning-teaser">
      <p className="mteaser__ready" data-testid="morning-teaser-ready">This morning’s briefing is ready.</p>
      {first && (
        <p className="mteaser__opener" data-testid="morning-teaser-opener">
          {first.map((s, i) => <span key={i} className={s.format !== undefined ? "seg-value" : undefined}>{s.text}</span>)}
        </p>
      )}
      <p className="mteaser__go">
        <Link href="/morning" data-testid="morning-teaser-link">Read the morning briefing for {longDate(t.date)}</Link>
      </p>
    </aside>
  );
}
