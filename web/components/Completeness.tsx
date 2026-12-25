import type { Completeness as C } from "@/lib/types";
import { heldBackText } from "@/lib/provenance";

/** What Completeness shows, or null when it shows nothing: the day's notices line names it. */
export function completenessKind(value: C | null | undefined, names?: Record<string, unknown> | null):
  "missing" | "unrecorded" | "held_back" | null {
  if (!value) return null;
  if (value.complete === false) return "missing";
  if (value.complete === null) return "unrecorded";
  return heldBackText(value, names) ? "held_back" : null;
}

/**
 * Whether all of the day's data arrived. A day missing some is a notice, one
 * reason per failure, beside the held-back moves; a day whose completeness was
 * not recorded (the daily run did not save it) says so in one quiet line. A complete day shows nothing,
 * unless a few small stocks had no close: then one quiet line names them and says the brief leaves them out.
 */
export function Completeness({ value, names }: { value: C | null | undefined; names?: Record<string, unknown> | null }) {
  if (!value) return null;
  const reasons = (value.reasons ?? []).filter((r) => typeof r === "string" && r.trim());
  const heldBack = heldBackText(value, names);
  const heldBackLine = heldBack && <p className="quiet-line" data-testid="completeness-held-back">{heldBack}</p>;
  if (value.complete === false) {
    return (
      <section className="notice" aria-labelledby="completeness-title" data-testid="completeness">
        <h2 id="completeness-title">Some of this day’s data did not arrive</h2>
        {reasons.length > 0 && <ul>{reasons.map((r, i) => <li key={i}>{r}</li>)}</ul>}
        {heldBackLine}
      </section>
    );
  }
  if (value.complete === null) {
    return (
      <p className="quiet-line" data-testid="completeness">
        Whether all of this day’s data arrived was not recorded{reasons.length ? `: ${reasons.join("; ")}` : ""}.
      </p>
    );
  }
  return heldBackLine || null;
}
