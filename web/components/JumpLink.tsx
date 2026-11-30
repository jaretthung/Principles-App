"use client";
import type { ReactNode } from "react";

/**
 * An in-page link that also moves keyboard focus to its target, so a
 * keyboard or screen-reader user carries on from there, not from the link.
 * Without JavaScript it is an ordinary #fragment link. The target needs
 * tabIndex={-1} to take focus.
 */
export function JumpLink({ to, children }: { to: string; children: ReactNode }) {
  return (
    <a
      href={`#${to}`}
      onClick={() => {
        const target = document.getElementById(to);
        if (target) requestAnimationFrame(() => target.focus());
      }}
    >
      {children}
    </a>
  );
}
