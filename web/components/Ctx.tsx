import type { ReactNode } from "react";

/**
 * One reference section: a title, a one-line hint and its body. On the day
 * page it is a tile (title and hint) that opens the body in the detail
 * panel, at its own URL (?ref=<id>).
 */
export interface Section {
  id: string;
  title: string;
  hint: string;
  body: ReactNode;
}

export function section(id: string, title: string, hint: string, body: ReactNode): Section {
  return { id, title, hint, body };
}

/** The id of a section's heading in the panel; tables inside are labelled by it. */
export const sectionTitleId = (id: string) => `${id}-title`;
