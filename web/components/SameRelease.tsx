import Link from "next/link";
import { LinkPending } from "@/components/LinkPending";
import { mediumDate } from "@/lib/format";
import type { SameRelease as Days } from "@/lib/same-release-shape";

/**
 * The other days the same release stood on, last on an event and, under the answer of "Name the usual moves"
 * (`again`), before the way back to the event. A date and the figure as printed, never what the markets did.
 */
export function SameRelease({ other, headingId, again = false }: { other: Days; headingId: string; again?: boolean }) {
  if (other.state === "ok" && other.days.length === 0) return null;
  const these = other.state === "ok" && other.of === "results" ? "These results" : "This release";
  return (
    <section className="other-days other-days--figures" aria-labelledby={headingId} data-testid="same-release">
      <h3 id={headingId}>{again ? "Try it on another day" : `${these} on other days`}</h3>
      {other.state === "unread" ? <p className="quiet-line">Other days: not available right now.</p> : (
        <>
          {again && <p className="quiet-line">{these} on other days.</p>}
          <ul>
            {other.days.map((d) => (
              <li key={d.href}>
                <Link href={d.href} prefetch={false}>{mediumDate(d.date)}<LinkPending /></Link>
                {(d.figure || d.out) && <span>{d.figure}{d.out && <span className="quiet-line">{d.figure && ", "}{d.out}</span>}</span>}
              </li>
            ))}
          </ul>
          {other.more && <p className="quiet-line">The five newest are shown.</p>}
        </>
      )}
    </section>
  );
}
