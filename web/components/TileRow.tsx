"use client";
import type { ReactNode } from "react";

/**
 * The cards as tiles: a grid on wide screens, compact rows one under another
 * on phones (CSS). Left and right arrow keys move from tile to tile on either.
 * Every tile stays in the tab order, so nothing is out of reach.
 */
export function TileRow({ label, children }: { label: string; children: ReactNode }) {
  const onKeyDown = (e: React.KeyboardEvent<HTMLOListElement>) => {
    if (e.key !== "ArrowRight" && e.key !== "ArrowLeft") return;
    const links = [...e.currentTarget.querySelectorAll<HTMLAnchorElement>("a.tile__link")];
    const i = links.indexOf(document.activeElement as HTMLAnchorElement);
    if (i < 0) return;
    const next = links[i + (e.key === "ArrowRight" ? 1 : -1)];
    if (!next) return;
    e.preventDefault();
    next.focus();
  };

  return (
    <ol className="tiles" aria-label={label} onKeyDown={onKeyDown}>
      {children}
    </ol>
  );
}
