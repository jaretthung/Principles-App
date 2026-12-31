/**
 * The days one release or one company's results stood on, read light: each explainer's own key, id, status and printed
 * figures by its index (as EVENT_IDS_SELECT, lib/events.ts), and nothing else of the pack. Never its chain, its
 * direction or its guard: those answer the day before its reader has.
 *
 * Four fields a slot, no more: the address of the read must stay under the 8,000 characters its client warns at
 * (tests/unit/same-release.test.tsx measures it).
 */
import { EVENT_ID_SLOTS, isEventId } from "./events";
import type { DataPack, ExplainerOutcome } from "./types";

export const RELEASE_DAYS_SELECT = ["date", ...Array.from({ length: EVENT_ID_SLOTS }, (_, i) => {
  const at = `data_pack->event_explainers->items->${i}`;
  return `i${i}:${at}->>id,k${i}:${at}->>event_key,s${i}:${at}->>status,o${i}:${at}->outcome`;
})].join(",");

/** One release on one stored day: `date` is the day's, not always the release's own (the id ends in that). */
export interface ReleaseDay { date: string; id: string; outcome: ExplainerOutcome | null }

/** The items of one key among the rows, by its letters exactly, a day's own in its order. One that did not pass the checks is left out. */
export const releaseDaysFromRows = (rows: readonly Record<string, unknown>[], key: string): ReleaseDay[] =>
  rows.flatMap((row) => (typeof row.date !== "string" ? [] : Array.from({ length: EVENT_ID_SLOTS }, (_, i) => {
    const id = row[`i${i}`], outcome = row[`o${i}`];
    if (row[`k${i}`] !== key || row[`s${i}`] !== "pass" || typeof id !== "string" || !isEventId(id)) return [];
    return [{ date: row.date as string, id, outcome: outcome && typeof outcome === "object" ? (outcome as ExplainerOutcome) : null }];
  }).flat()));

/** The same row from a whole pack (fixtures mode). */
export function releaseRowOfPack(date: string, pack: Pick<DataPack, "event_explainers">): Record<string, unknown> {
  const items = pack.event_explainers && !pack.event_explainers.error && Array.isArray(pack.event_explainers.items) ? pack.event_explainers.items : [];
  return Object.fromEntries([["date", date], ...items.slice(0, EVENT_ID_SLOTS).flatMap((e, i) =>
    [[`i${i}`, e.id], [`k${i}`, e.event_key], [`s${i}`, e.status], [`o${i}`, e.outcome ?? null]])]);
}
