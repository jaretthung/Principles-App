import "server-only";
import { briefReleasesOf } from "./briefs";
import { isIsoDate } from "./entities";
import { dollars, eventHref, headlineOutcome, practiseHref } from "./events";
import { mediumDate } from "./format";
import type { ReleaseDay } from "./release-days";
import type { SameRelease } from "./same-release-shape";
import type { EventExplainer } from "./types";
import { within } from "./within";

/** How long an open event waits for its release's other days: past it, the event is drawn and says they are not available. */
export const SAME_RELEASE_MS = 1000;
/** The other days listed. */
export const SAME_RELEASE_SHOWN = 5;
/** Days asked for. A company's result can stand on two, the evening it came out and the day it moved on: two for each
 * line and for the sign of one more, and the open event's own other day. */
export const SAME_RELEASE_DAYS = 2 * (SAME_RELEASE_SHOWN + 1) + 1;

/** The printed figure in the band's own words, with no word on which way it came out; null where code reads none (the Fed). */
function figureOf(e: EventExplainer, o: ReleaseDay["outcome"]): string | null {
  // An estimate is the provider's: the light read does not hold its name.
  const est = e.kind === "earnings" && typeof o?.eps_actual === "number" && typeof o.eps_estimate === "number"
    ? `; the provider’s estimate ${dollars(o.eps_estimate)}` : "";
  const figure = headlineOutcome({ ...e, status: "pass", outcome: o, expectations: null }, null, { estimate: false });
  if (figure) return `${figure}${est}`;
  return o && !o.headline ? null : "No figure stored";
}

/** The day the release itself came out, where that is not the day it stands on. */
function cameOut(e: EventExplainer, d: ReleaseDay): string | null {
  const own = d.id.slice(-10);
  return isIsoDate(own) && own !== d.date ? `${e.kind === "earnings" ? "reported" : "released"} ${mediumDate(own)}` : null;
}

/**
 * The other days this release, or this company's results, stood on, newest first: a date and the figure as printed,
 * never a move, a cause or a verdict, so each day still has its question to ask. `to` is where a line leads: the event
 * on its day, or its practice page. Null where there is nothing to ask: an event that did not pass the checks. Never
 * rejects, and never takes longer than SAME_RELEASE_MS.
 */
export async function sameRelease(e: EventExplainer, items: readonly EventExplainer[], date: string, to: "event" | "practice"): Promise<SameRelease | null> {
  if (e.status !== "pass" || !e.event_key) return null;
  try {
    const all = await within(SAME_RELEASE_MS, briefReleasesOf(e.event_key, SAME_RELEASE_DAYS, date));
    // What the open day holds is in front of the reader. Of a result on two days, the later is the one it moved on.
    const seen = new Set(items.map((x) => x.id));
    const days = all.filter((d) => !seen.has(d.id) && seen.add(d.id));
    return {
      state: "ok", of: e.kind === "earnings" ? "results" : "release", more: days.length > SAME_RELEASE_SHOWN,
      days: days.slice(0, SAME_RELEASE_SHOWN).map((d) => ({
        date: d.date, href: to === "event" ? eventHref(d.date, d) : practiseHref(d.date, d), figure: figureOf(e, d.outcome), out: cameOut(e, d),
      })),
    };
  } catch (err) {
    console.warn(`[day] ${date}: ${e.event_key}'s other days were not read: ${(err as Error).message}`);
    return { state: "unread" };
  }
}
