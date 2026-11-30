import type { Metadata } from "next";
import Link from "next/link";
import { listCalls } from "@/lib/calls-read";
import { callMoveText, callStanding, callText, causeTypeText } from "@/lib/calls";
import { mediumDate } from "@/lib/format";

export const metadata: Metadata = { title: "Your calls" };

/** Every call the reader has recorded, newest first. Read only: a call is never edited or deleted. */
export default async function CallsPage() {
  const calls = await listCalls();
  return (
    <div className="calls">
      <p className="crumb"><Link href="/days">All trading days</Link></p>
      <h1>Your calls</h1>
      <p className="lede">
        Each call starts at the first market close after you record it and is scored at the close its horizon later.
        A call can’t be edited or deleted; a change of mind is a new call.
      </p>
      {calls === null ? (
        <p className="quiet-line" data-testid="calls-off">
          Calls are recorded only on the live site. This copy shows synthetic data, so there are none here.
        </p>
      ) : calls.length === 0 ? (
        <p className="quiet-line" data-testid="calls-empty">
          No calls yet. Open a flagged card on any day and record your call before reading why.
        </p>
      ) : (
        <ol className="calls__list" data-testid="calls">
          {calls.map((c) => {
            const s = callStanding(c);
            const move = callMoveText(c.move, c.outcome?.units);
            return (
              <li key={c.id} className="call-row" data-testid="call-row" data-standing={s.kind}>
                <p className="call-row__what">{callText(c)}</p>
                <p className="call-row__reason">“{c.reason}”{c.cause_type ? <span className="chip">{causeTypeText(c.cause_type)}</span> : null}</p>
                <dl className="call-row__facts">
                  <div><dt>Recorded</dt><dd>{mediumDate(c.created_at)}</dd></div>
                  <div><dt>Starts</dt><dd>{c.start_date ? mediumDate(c.start_date) : "Next market close"}</dd></div>
                  <div><dt>Closes</dt><dd>{c.closes_at ? mediumDate(c.closes_at) : "Set once it starts"}</dd></div>
                  <div>
                    <dt>Result</dt>
                    <dd className={`call-row__result call-row__result--${s.kind}`}>
                      {s.text}{move ? <>, <span className="num">{move}</span></> : null}
                    </dd>
                  </div>
                </dl>
              </li>
            );
          })}
        </ol>
      )}
    </div>
  );
}
