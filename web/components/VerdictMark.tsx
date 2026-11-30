import type { Verdict } from "@/lib/types";
import { VERDICT } from "@/lib/verdict";

/**
 * The verdict as a word with a shape: an empty, half-filled or filled circle.
 * The word carries the meaning; the shape is decoration, drawn as SVG so it
 * renders the same in every font.
 */
export function VerdictMark({ verdict }: { verdict: Verdict }) {
  return (
    <span className={`verdict verdict--${verdict}`}>
      <svg className="verdict__shape" viewBox="0 0 12 12" width="12" height="12" aria-hidden="true" focusable="false">
        <circle cx="6" cy="6" r="5" fill={verdict === "unusual" ? "currentColor" : "none"} stroke="currentColor" strokeWidth="1.5" />
        {verdict === "busy" && <path d="M6 1 A5 5 0 0 1 6 11 Z" fill="currentColor" />}
      </svg>
      {VERDICT[verdict].label}
    </span>
  );
}
