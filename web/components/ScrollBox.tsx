"use client";
import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";

/**
 * A named region that scrolls sideways when its table is wider than the
 * screen. It is a tab stop only while it actually overflows, so a keyboard
 * user can scroll it with the arrow keys then, and is not stopped on a box
 * that does nothing otherwise. Rendered focusable on the server, so it still
 * works without JavaScript; it re-measures when its size changes, including
 * when a closed <details> around it opens.
 * `rows`: its table turns to blocks where it has less room than this (components/RowsTable.tsx).
 */
export function ScrollBox({
  label, labelledBy, fit = false, rows, children,
}: { label?: string; labelledBy?: string; fit?: boolean; rows?: string; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const [overflows, setOverflows] = useState(true);

  useEffect(() => {
    const box = ref.current;
    if (!box) return;
    // A reader can be on the box before this first runs, or when the screen turns: it stays a tab stop under them, since
    // taking that away takes the focus away too. Once they have left it, it is judged again.
    const measure = () => {
      const now = box.scrollWidth > box.clientWidth + 1;
      if (!now && document.activeElement === box) return;
      setOverflows(now);
    };
    measure();
    const watch = new ResizeObserver(measure);
    watch.observe(box);
    if (box.firstElementChild) watch.observe(box.firstElementChild);
    box.addEventListener("blur", measure);
    return () => { watch.disconnect(); box.removeEventListener("blur", measure); };
  }, []);

  return (
    <div
      ref={ref}
      className={rows ? "table-scroll rows" : "table-scroll"}
      style={rows ? { "--rows-at": rows } as CSSProperties : undefined}
      role="region"
      aria-label={label}
      aria-labelledby={labelledBy}
      tabIndex={overflows ? 0 : undefined}
      data-fit={fit || undefined}
      data-overflows={overflows || undefined}
    >
      {children}
    </div>
  );
}
