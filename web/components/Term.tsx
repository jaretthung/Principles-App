import { useId } from "react";
import { entry, glossaryHref } from "@/lib/glossary";

/**
 * A term a reader may not know, at its first use in a section: a dotted-underlined button that opens the glossary's
 * one sentence for it in a native popover, without leaving the page or moving it. No script is needed: the browser
 * opens and closes the popover (Escape or a tap outside closes it, and focus goes back to the term). In a browser
 * without popovers, TERM_FALLBACK_SCRIPT makes the term go to its entry on /glossary instead.
 *
 * Never put one inside a link, button, summary or sortable header: the e2e checks no page has one there.
 */
export function Term({ id, children }: { id: string; children?: React.ReactNode }) {
  const e = entry(id);
  const pid = `term-${useId().replace(/[^\w-]/g, "")}`;
  const nameId = `${pid}-name`;
  return (
    <>
      <button type="button" className="term-pop" popoverTarget={pid} data-term={glossaryHref(id)} data-term-id={id}>
        {children ?? e.name}
      </button>
      <span popover="auto" id={pid} className="gloss-pop" role="dialog" aria-labelledby={nameId} data-testid={`gloss-${id}`}>
        <span className="gloss-pop__name" id={nameId}>{e.name}</span>
        <span className="gloss-pop__short">{e.short}</span>
        {e.read && <span className="gloss-pop__read">{e.read}</span>}
        <span className="gloss-pop__links">
          <a href={glossaryHref(id)}>All terms</a>
          <button type="button" popoverTarget={pid} popoverTargetAction="hide">Close</button>
        </span>
      </span>
    </>
  );
}
