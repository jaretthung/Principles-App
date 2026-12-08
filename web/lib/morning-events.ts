import "server-only";
import { getBrief } from "./briefs";
import { eventHref, explainersOf } from "./events";
import type { EventDay } from "./morning";

/**
 * Which of the agenda's events have a view on their day's page (ruling B): the agenda day's brief, read once, and
 * its explainers' ids. Until that day's brief exists (the morning of a trading day), none do, and the calendar links
 * only within the briefing. A failed read links none: the briefing never fails for it.
 */
export async function eventDay(day: string): Promise<EventDay> {
  try {
    const brief = await getBrief(day);
    const ids = new Set((brief ? explainersOf(brief.data_pack)?.items ?? [] : []).map((e) => e.id));
    return { has: (k) => ids.has(k), href: (k) => eventHref(day, { id: k }) };
  } catch (e) {
    console.warn(`morning: events of ${day} not read: ${(e as Error).message}`);
    return { has: () => false, href: () => "" };
  }
}
