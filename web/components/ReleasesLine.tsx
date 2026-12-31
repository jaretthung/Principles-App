import type { ComponentProps } from "react";
import { EventsBand } from "./EventsBand";
import { OpenOnHash } from "./OpenOnHash";
import { RELEASES_LEAD } from "@/lib/day-events";

/**
 * "Consumer prices (CPI), January 2026; Fed rate decision (FOMC)": the pack's own event names, each once, in the band's
 * order. A stored name can hold a comma, so names are parted by semicolons.
 */
export const releasesNames = (names: readonly string[]) => [...new Set(names)].join("; ");
export { RELEASES_LEAD };

/**
 * The day's releases as one closed line above the cards: the names in the summary, the events band unchanged inside,
 * so how each came out is one tap away before a call. Opened by its address (#events), and by the event panel's Close,
 * which returns focus to the event's link inside it. With no name to list there is no line, and the band shows as it is,
 * so a blank is never read as not known: on a day with no events, its one quiet line where the band would be (no section
 * nav link points there); with events but none named, the band at the same address (#events), so the nav's link lands.
 */
export function ReleasesLine(props: ComponentProps<typeof EventsBand>) {
  const names = props.section.items.map((e) => e.name).filter((n) => typeof n === "string" && n.trim());
  if (props.section.items.length === 0) return <EventsBand {...props} />;
  if (names.length === 0) return <div id="events"><EventsBand {...props} /></div>;
  return (
    <details className="releases" id="events" data-testid="releases">
      <summary data-testid="releases-summary">
        <span className="releases__lead">{RELEASES_LEAD}:</span> <span className="releases__names">{releasesNames(names)}</span>
      </summary>
      <EventsBand {...props} />
      <OpenOnHash id="events" />
    </details>
  );
}
