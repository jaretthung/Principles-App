/*
 * A change that covers more than one session, because no value is stored for a session in between: the analyst marks
 * it (`spans`, 2 or more) and stores two phrases for the page (analyst display.py): which sessions lack a value
 * (`spans_reason`, "covers 2 sessions: no VIX close is stored for Dec 2") and what its size was measured against
 * (`spans_caveat`, "measured against a history of mostly one-session changes; this change covers 2 sessions"). Each is
 * printed as stored, after the few words that make it a sentence: the first beside the change, the second beside the
 * figure for how unusual it was, and only where there is one. A row stored before `spans` says nothing about it, so
 * nothing is said here.
 */
const rec = (o: unknown): Record<string, unknown> => (o && typeof o === "object" && !Array.isArray(o) ? (o as Record<string, unknown>) : {});

export interface Spans {
  /** "This change covers 2 sessions: …" */
  change: string | null;
  /** "The change’s size is measured against …" */
  size: string | null;
}
export function spansOf(o: unknown): Spans | null {
  const r = rec(o);
  if (typeof r.spans !== "number" || !(r.spans > 1)) return null;
  const after = (words: string, s: unknown) => (typeof s === "string" && s.trim() ? `${words} ${s.trim().replace(/\.$/, "")}.` : null);
  const out = { change: after("This change", r.spans_reason), size: after("The change’s size is", r.spans_caveat) };
  return out.change || out.size ? out : null;
}

/** A stored count of sessions when it says a change covers more than one; null for one, none, or anything not a count. */
export const overOne = (n: unknown): number | null => (typeof n === "number" && Number.isInteger(n) && n > 1 ? n : null);

/** The words for a change the pack only counts the sessions of (the 30-year yield): no reason is stored, so none is given. */
export function countedSpans(n: unknown): string | null {
  const over = overOne(n);
  return over === null ? null : `This change covers ${over} sessions.`;
}

/** The pack's own Markets today row by its id, whatever state it is in; none on a day stored before `display`. */
export function glanceRow(pack: object, id: string): Record<string, unknown> | undefined {
  const rows = rec(rec(rec(pack).display).glance).rows;
  return (Array.isArray(rows) ? rows : []).map(rec).find((r) => r.id === id);
}
