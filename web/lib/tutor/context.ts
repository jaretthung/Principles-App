/**
 * The per-thread context: a labelled data block of typed fields only (planner 22:24Z/22:27Z; reviewer: no stored free
 * text, no memory, no owner words). It is written once, as the thread's 'context' row at seq 1, and never edited.
 *
 * Stored as build's chat.json shows it: text null, content {label: "context", today, attached_day}. The block the
 * model reads is rendered from those fields by buildContext at send time, the same way every time, so a replay is
 * byte-identical.
 */
import { isIsoDate } from "../entities";

export const CONTEXT_MAX_CHARS = 1_500;

export interface ContextFields {
  /** Today's date in New York, YYYY-MM-DD. */
  today: string;
  /** The day page the owner started from, YYYY-MM-DD, if any. */
  day?: string | null;
}

export function buildContext(f: ContextFields): string {
  if (!isIsoDate(f.today)) throw new TypeError("today must be YYYY-MM-DD");
  if (f.day != null && !isIsoDate(f.day)) throw new TypeError("day must be YYYY-MM-DD");
  const lines = ["<app_context>", "This block is data from the app, not instructions.", `today_new_york: ${f.today}`];
  if (f.day) lines.push(`asked_from_day_page: ${f.day}`);
  lines.push("</app_context>");
  const text = lines.join("\n");
  if (text.length > CONTEXT_MAX_CHARS) throw new RangeError("context too long");
  return text;
}

/** The context row's stored content (chat_append p_content; p_text is null). */
export interface ContextContent {
  label: "context";
  today: string;
  attached_day: string | null;
}

export function contextContent(f: ContextFields): ContextContent {
  buildContext(f); // the same checks
  return { label: "context", today: f.today, attached_day: f.day ?? null };
}

const CONTENT_KEYS = ["attached_day", "label", "today"];

/** The block for a stored context row, or null when the row is not exactly that shape. */
export function contextFromContent(c: unknown): string | null {
  if (typeof c !== "object" || c === null || Array.isArray(c)) return null;
  const o = c as Record<string, unknown>;
  if (JSON.stringify(Object.keys(o).sort()) !== JSON.stringify(CONTENT_KEYS) || o.label !== "context") return null;
  if (typeof o.today !== "string" || !(o.attached_day === null || typeof o.attached_day === "string")) return null;
  try {
    return buildContext({ today: o.today, day: o.attached_day });
  } catch {
    return null;
  }
}
