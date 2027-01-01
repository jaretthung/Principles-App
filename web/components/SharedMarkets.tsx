import Link from "next/link";
import { LinkPending } from "@/components/LinkPending";
import { eventHref } from "@/lib/events";
import { whenBeside } from "@/lib/format";
import { DAY_KEY } from "@/lib/hide-why";
import { sharedWords, type SharedMarket } from "@/lib/shared-markets";
import { SwingNote } from "./SwingNote";
import { WhyGate } from "./WhyGate";

/**
 * The markets that more than one of the day's releases gives a usual direction (lib/shared-markets.ts), one closed fold:
 * a list at every width, so a day of five releases needs no table. It gives the chains away, so in practice mode all of
 * it, the title too, waits with the day's story.
 */
export function SharedMarkets({ markets, date, at, dayCards = [] }: {
  markets: readonly SharedMarket[]; date: string; at?: string;
  /** The day's card ids: with none there is nothing to practise and nothing is held. */
  dayCards?: readonly string[];
}) {
  if (markets.length === 0) return null;
  const words = sharedWords(markets);
  const fold = (
    <details className="events-moves" data-testid="shared-markets">
      <summary>{words.title}</summary>
      <p className="quiet-line">{words.lead}</p>
      <ul className="shared-markets">
        {markets.map((m) => (
          <li key={m.instrument} data-market={m.instrument}>
            <p><strong>{m.name}</strong>: <span className="num">{m.move}</span></p>
            <ul className="plain-list">
              {m.events.map(({ e, says }) => {
                const when = whenBeside(e.when?.trim() || null, e.date, date);
                return (
                  <li key={e.id}>
                    <Link href={eventHref(date, e, at)} scroll={false} prefetch={false} data-panel-link="">{e.name}<LinkPending /></Link>
                    {when && `, ${when}`}: {says}
                  </li>
                );
              })}
            </ul>
            <p className="quiet-line">{m.agree ? words.agree : words.differ}</p>
          </li>
        ))}
      </ul>
      {markets.some((m) => m.sized) && <SwingNote />}
    </details>
  );
  return dayCards.length === 0 ? fold : <WhyGate date={date} revealKey={DAY_KEY} dayCards={dayCards}>{fold}</WhyGate>;
}
