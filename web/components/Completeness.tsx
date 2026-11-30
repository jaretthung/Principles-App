import type { Completeness as C } from "@/lib/types";

/**
 * Whether all of the day's data arrived. A day missing some is a notice, one
 * reason per failure, beside the held-back moves; a day whose completeness was
 * not recorded (the daily run did not save it) says so in one quiet line. A complete day shows nothing.
 */
export function Completeness({ value }: { value: C | null | undefined }) {
  if (!value) return null;
  const reasons = (value.reasons ?? []).filter((r) => typeof r === "string" && r.trim());
  if (value.complete === false) {
    return (
      <section className="notice" aria-labelledby="completeness-title" data-testid="completeness">
        <h2 id="completeness-title">Some of this day’s data did not arrive</h2>
        {reasons.length > 0 && <ul>{reasons.map((r, i) => <li key={i}>{r}</li>)}</ul>}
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
  return null;
}
