"use client";
import { useEffect } from "react";

/**
 * Cards and reference sections are closed <details>. A link that points
 * inside one (a #card-… anchor, the robust z definition, the section nav)
 * opens every closed <details> around its target first, so the jump lands
 * on something visible. A card's own target also opens its evidence.
 *
 * Without JavaScript the links still work: the anchors are in the page,
 * and current browsers open a <details> around a fragment target themselves.
 */
export function OpenOnJump() {
  useEffect(() => {
    const reveal = (id: string): HTMLElement | null => {
      const el = id ? document.getElementById(id) : null;
      if (!el) return null;
      for (let n: HTMLElement | null = el; n; n = n.parentElement) {
        if (n instanceof HTMLDetailsElement && !n.open) n.open = true;
      }
      if (el.matches("article.card")) {
        const more = el.querySelector<HTMLDetailsElement>(":scope > details.card__more");
        if (more) more.open = true;
      }
      return el;
    };
    const idOf = (hash: string) => {
      try { return decodeURIComponent(hash.replace(/^#/, "")); } catch { return ""; }
    };

    // On load with a fragment, and when it changes (back, forward, typed).
    const fromHash = () => reveal(idOf(location.hash))?.scrollIntoView();
    fromHash();
    window.addEventListener("hashchange", fromHash);

    // Before the browser scrolls: open first, so the target has a place to scroll to.
    const onClick = (e: MouseEvent) => {
      const a = (e.target as Element | null)?.closest?.('a[href^="#"]');
      if (a) reveal(idOf(a.getAttribute("href") ?? ""));
    };
    document.addEventListener("click", onClick, true);
    return () => {
      window.removeEventListener("hashchange", fromHash);
      document.removeEventListener("click", onClick, true);
    };
  }, []);
  return null;
}
