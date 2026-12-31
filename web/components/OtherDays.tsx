import Link from "next/link";
import { LinkPending } from "@/components/LinkPending";
import { hrefFor } from "@/lib/entities";
import { mediumDate } from "@/lib/format";
import { everyDayHref, flaggedAs, type OtherDays as Days } from "@/lib/stock-cards";

/**
 * The end of the answer on a card about one stock or fund: the other days it had a card, a later one too. A date and
 * what flagged it, never what came of it, so each of those cards still has its question to ask.
 */
export function OtherDays({ days, ticker, name, headingId }: { days: Days; ticker: string; name: string; headingId: string }) {
  if (days.state === "ok" && days.cards.length === 0) return null;
  return (
    <section className="other-days" aria-labelledby={headingId} data-testid="other-days">
      <h4 id={headingId}>{name} on other days</h4>
      {days.state === "unread" ? <p className="quiet-line">Other days: not available right now.</p> : (
        <>
          <p className="quiet-line">Days {ticker} had a card, and what flagged it.</p>
          <ul>
            {days.cards.map((c) => (
              <li key={`${c.date} ${c.id}`}>
                <Link href={hrefFor({ kind: "card", date: c.date, id: c.id })} prefetch={false}>{mediumDate(c.date)}<LinkPending /></Link>
                <span>{flaggedAs(c)}</span>
              </li>
            ))}
          </ul>
          {days.more && <p><Link href={everyDayHref(ticker)} prefetch={false} data-testid="other-days-all">See every day<LinkPending /></Link></p>}
        </>
      )}
    </section>
  );
}
