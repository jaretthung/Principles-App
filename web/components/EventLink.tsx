import type { ReactNode } from "react";
import Link from "next/link";
import { LinkPending } from "@/components/LinkPending";
import { eventOfCalendar } from "@/lib/day-links";
import { eventHref } from "@/lib/events";
import type { CalendarEvent, EventExplainer } from "@/lib/types";

/** An event's name, a link to its panel where the day has one for it (lib/day-links.ts), else the name alone. */
export function EventLink({ e, events, date, at, children }: {
  e: CalendarEvent; events: readonly EventExplainer[]; date: string; at?: string; children: ReactNode;
}) {
  const own = eventOfCalendar(e, events);
  if (!own) return <>{children}</>;
  return <Link href={eventHref(date, own, at)} scroll={false} prefetch={false} data-panel-link="" data-testid="calendar-event">{children}<LinkPending /></Link>;
}
