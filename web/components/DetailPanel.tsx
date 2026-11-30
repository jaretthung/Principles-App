"use client";
import { useEffect, useRef, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { panelHistory } from "@/lib/panel-history";

/**
 * A card's or a reference section's detail, over the day page: a side
 * panel on wide screens, a full-screen sheet on phones. Its URL is real
 * (?card= or ?ref=), so Back, refresh and sharing work, and without
 * JavaScript the server renders it open with a plain "Close" link.
 *
 * With JavaScript it becomes a modal <dialog>: focus moves to its heading,
 * Escape or the backdrop closes it, and focus returns to what opened it.
 */
export function DetailPanel({
  closeHref, returnTo, label, children,
}: { closeHref: string; returnTo?: string; label: string; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  const router = useRouter();

  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (d.open) d.close();
    d.showModal();
    // The heading, not the first link: a reader starts at the top.
    document.getElementById("panel-title")?.focus();
    const hash = location.hash.slice(1);
    if (hash) document.getElementById(decodeURIComponent(hash))?.scrollIntoView();
    return () => {
      // Back to the tile that opened it, once the page shows without the panel.
      if (!returnTo) return;
      requestAnimationFrame(() => {
        const t = document.getElementById(returnTo);
        (t?.querySelector<HTMLElement>("a[data-panel-link]") ?? t)?.focus();
      });
    };
  }, [returnTo]);

  const close = () => {
    const n = panelHistory.take();
    if (n > 0) history.go(-n);
    else router.replace(closeHref, { scroll: false });
  };

  return (
    <dialog
      ref={ref}
      open
      className="detail"
      aria-labelledby="panel-title"
      data-testid="detail-panel"
      onCancel={(e) => { e.preventDefault(); close(); }}
      onClick={(e) => { if (e.target === e.currentTarget) close(); }}
    >
      <div className="detail__bar">
        <span className="detail__label">{label}</span>
        <a
          className="detail__close"
          href={closeHref}
          onClick={(e) => { e.preventDefault(); close(); }}
          data-testid="detail-close"
        >
          Close<span className="visually-hidden"> and return to the day</span>
        </a>
      </div>
      <div className="detail__body">{children}</div>
    </dialog>
  );
}
