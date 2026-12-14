"use client";
import { useEffect } from "react";

/**
 * Opens a closed <details> when the address points at it (#id): on load, on a hash change, and on a click of a link to
 * it that does not change the hash (the reader closed it, then followed the section nav again). Without JS the link
 * still lands on the summary, one tap from open.
 */
export function OpenOnHash({ id }: { id: string }) {
  useEffect(() => {
    const open = () => {
      const d = document.getElementById(id);
      if (d instanceof HTMLDetailsElement && !d.open) d.open = true;
    };
    const onHash = () => { if (decodeURIComponent(location.hash.slice(1)) === id) open(); };
    const onClick = (e: MouseEvent) => {
      const a = (e.target as Element | null)?.closest?.("a[href]");
      if (a?.getAttribute("href") === `#${id}`) open();
    };
    onHash();
    window.addEventListener("hashchange", onHash);
    document.addEventListener("click", onClick);
    return () => { window.removeEventListener("hashchange", onHash); document.removeEventListener("click", onClick); };
  }, [id]);
  return null;
}
