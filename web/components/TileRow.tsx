"use client";
import { useEffect, useRef, useState, type ReactNode } from "react";

/**
 * The cards as tiles: a grid on wide screens, one snapped row on phones,
 * swiped sideways, with "2 of 4" beside it. Left and right arrow keys move
 * from tile to tile on either. Every tile stays in the tab order, so
 * nothing is out of reach.
 */
export function TileRow({ count, label, children }: { count: number; label: string; children: ReactNode }) {
  const list = useRef<HTMLOListElement>(null);
  const [at, setAt] = useState<number | null>(null);

  useEffect(() => {
    const ol = list.current;
    if (!ol) return;
    const update = () => {
      const tiles = [...ol.children] as HTMLElement[];
      const left = ol.getBoundingClientRect().left;
      let best = 0;
      tiles.forEach((t, i) => {
        if (Math.abs(t.getBoundingClientRect().left - left) < Math.abs(tiles[best]!.getBoundingClientRect().left - left)) best = i;
      });
      setAt(best + 1);
    };
    update();
    ol.addEventListener("scroll", update, { passive: true });
    return () => ol.removeEventListener("scroll", update);
  }, []);

  const onKeyDown = (e: React.KeyboardEvent<HTMLOListElement>) => {
    if (e.key !== "ArrowRight" && e.key !== "ArrowLeft") return;
    const links = [...e.currentTarget.querySelectorAll<HTMLAnchorElement>("a.tile__link")];
    const i = links.indexOf(document.activeElement as HTMLAnchorElement);
    if (i < 0) return;
    const next = links[i + (e.key === "ArrowRight" ? 1 : -1)];
    if (!next) return;
    e.preventDefault();
    next.focus();
    const smooth = !matchMedia("(prefers-reduced-motion: reduce)").matches;
    next.closest("li")?.scrollIntoView({ block: "nearest", inline: "start", behavior: smooth ? "smooth" : "auto" });
  };

  return (
    <div className="tiles-wrap">
      <p className="tiles__count" data-testid="tiles-count" aria-hidden="true">
        {at === null ? `${count} ${count === 1 ? "card" : "cards"}, swipe for more` : `${at} of ${count}`}
      </p>
      <ol ref={list} className="tiles" aria-label={label} onKeyDown={onKeyDown}>
        {children}
      </ol>
    </div>
  );
}
