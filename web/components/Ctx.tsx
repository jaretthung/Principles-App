import type { ReactNode } from "react";

/**
 * One closed reference section: a <details> whose summary names it and gives
 * a one-line hint, so a reader can skip what they do not need. `titleId`
 * lets a table inside be labelled by the section's name.
 */
export function Ctx({ id, title, titleId, hint, children }: {
  id: string; title: string; titleId?: string; hint: string; children: ReactNode;
}) {
  return (
    <details className="ctx" id={`ctx-${id}`} data-testid={`ctx-${id}`}>
      <summary>
        <span className="ctx__title" id={titleId}>{title}</span>
        <span className="ctx__hint">{hint}</span>
      </summary>
      <div className="ctx__body">{children}</div>
    </details>
  );
}
