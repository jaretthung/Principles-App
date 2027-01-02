import type { Metadata } from "next";
import Link from "next/link";
import { forReader } from "@/components/ForReader";
import { configOrError } from "@/lib/config";
import { listCalls } from "@/lib/calls-read";
import { currentReader, isInvitedReader } from "@/lib/auth";
import { MIN_SCORED, callMoveText, callStanding, callText, causeTypeText, runningRecord, type RecordLine } from "@/lib/calls";
import { num } from "@/lib/format";
import { mediumDate } from "@/lib/format";

/** The layout shows a configuration error in place of the page; the title says so too. */
export function generateMetadata(): Metadata {
  return { title: "error" in configOrError() ? "Not set up" : "Your calls" };
}

/** Every call the reader has recorded, newest first. Read only: a call is never edited or deleted. */
async function CallsPage() {
  // An invited reader records no calls, so there is nothing of theirs to list.
  const invited = isInvitedReader(await currentReader());
  const calls = invited ? [] : await listCalls();
  return (
    <div className="calls wide">
      <h1>Your calls</h1>
      <p className="lede">
        Each call starts at the first market close after you record it and is scored at the close its horizon later.
        A call can’t be edited or deleted; a change of mind is a new call.
      </p>
      {invited ? (
        <p className="quiet-line" data-testid="calls-reader">
          Making calls is for the app’s owner, so there are none to list here.
        </p>
      ) : calls === null ? (
        <p className="quiet-line" data-testid="calls-off">
          Calls are recorded only on the live site. This copy shows synthetic data, so there are none here.
        </p>
      ) : calls.length === 0 ? (
        <p className="quiet-line" data-testid="calls-empty">
          No calls yet. Open a flagged card on the newest day and record your call before reading why.{" "}
          <Link href="/" data-testid="calls-empty-today">Start with the latest day’s cards</Link>
        </p>
      ) : (
        <>
        <RunningRecord lines={runningRecord(calls)} />
        <h2 className="calls__heading">Every call, newest first</h2>
        <ol className="calls__list" data-testid="calls">
          {calls.map((c) => {
            const s = callStanding(c);
            const move = callMoveText(c.move, c.outcome?.units, c.benchmark);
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
        </>
      )}
    </div>
  );
}

export default forReader(CallsPage);

/**
 * The record so far, by horizon. The count always shows; a hit rate and the
 * average moves wait for MIN_SCORED scored calls, since a few calls say little.
 */
/** Shown when a horizon has both kinds of call: a % move and a difference from a benchmark don't average. */
const MIXED = "Not averaged: up/down and benchmark calls differ";

function RunningRecord({ lines }: { lines: RecordLine[] }) {
  const span = (h: number) => `${h} trading ${h === 1 ? "day" : "days"}`;
  return (
    <section aria-labelledby="record-title" className="record" data-testid="running-record">
      <h2 id="record-title">Your record so far</h2>
      <p className="field__hint">
        By horizon, never blended. A hit rate shows once a horizon has {MIN_SCORED} scored calls.
      </p>
      <p className="field__hint" data-testid="record-caveat">
        The record doesn’t show whether you had read a card’s explanation before you made the call.
      </p>
      <div className="table-scroll" data-fit="true">
        <table aria-labelledby="record-title">
          <thead>
            <tr>
              <th scope="col">Horizon</th>
              <th scope="col" className="n">Calls</th>
              <th scope="col">Hit rate</th>
              <th scope="col" className="n">Average move on hits</th>
              <th scope="col" className="n">Average move on misses</th>
            </tr>
          </thead>
          <tbody>
            {lines.map((l) => {
              const ready = l.scored >= MIN_SCORED;
              return (
                <tr key={l.horizon} data-horizon={l.horizon}>
                  <th scope="row">{span(l.horizon)}</th>
                  <td className="n">{num(l.calls, 0)}</td>
                  {ready ? (
                    <>
                      <td>{num(l.hits, 0)} of {num(l.scored, 0)} ({Math.round((100 * l.hits) / l.scored)}%)</td>
                      <td className="n">{l.mixedUnits ? MIXED : callMoveText(l.avgHit, l.units) ?? "None"}</td>
                      <td className="n">{l.mixedUnits ? MIXED : callMoveText(l.avgMiss, l.units) ?? "None"}</td>
                    </>
                  ) : (
                    <td colSpan={3} className="record__wait">{num(l.scored, 0)} scored so far</td>
                  )}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </section>
  );
}
