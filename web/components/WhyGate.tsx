"use client";
import { useEffect, useState } from "react";
import { CALL_RECORDED } from "./YourCall";

/**
 * Holds the card's explanation back while the reader has asked to write
 * their call first (html[data-hide-why]; see lib/hide-why.ts). Opens when a
 * call is recorded or on request. CSS does the hiding, so a server render
 * and a page without JavaScript show everything.
 */
export function WhyGate({ children }: { children: React.ReactNode }) {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    const on = () => setOpen(true);
    window.addEventListener(CALL_RECORDED, on);
    return () => window.removeEventListener(CALL_RECORDED, on);
  }, []);
  return (
    <div className="why-gate" data-open={open ? "" : undefined} data-testid="why-gate">
      <div className="why-gate__bar">
        <p>The explanation is hidden until you record your call.</p>
        <button type="button" className="button button--quiet" onClick={() => setOpen(true)}>Show the explanation</button>
      </div>
      <div className="why-gate__body">{children}</div>
    </div>
  );
}
