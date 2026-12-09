/**
 * A view quiz's subject_key (planner 18:00Z 12-09): "<memory id>@<YYYY-MM-DD>", the date being today in New York
 * when the quiz is asked. quiz_items is unique on (kind, key), so the date lets a view the owner keeps be asked again
 * on a later day, with no schema change and no write to the memory, while two asks on one day stay impossible.
 *
 * Everything that needs a view quiz's memory id reads it through parseViewKey, never by splitting the key itself.
 */

/** A real calendar date, YYYY-MM-DD (as handle-turn's isRealDate; this file stays free of server-only imports). */
function isRealDate(s: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const t = Date.parse(`${s}T00:00:00Z`);
  return Number.isFinite(t) && new Date(t).toISOString().slice(0, 10) === s;
}

export function viewKey(memoryId: string, date: string): string {
  if (!memoryId || memoryId.includes("@")) throw new TypeError("a memory id has no @");
  if (!isRealDate(date)) throw new TypeError("date must be a real YYYY-MM-DD");
  return `${memoryId}@${date}`;
}

/**
 * The memory id and the day it was asked. A key with no "@" is the memory id alone (as build's fixture stores one),
 * and so is the part before an "@" whose date part isn't a real date: askedOn is then null, and a caller wanting the
 * day uses the item's own asked_at. Never throws.
 */
export function parseViewKey(key: string): { memoryId: string; askedOn: string | null } {
  const at = key.indexOf("@");
  if (at < 0) return { memoryId: key, askedOn: null };
  const date = key.slice(at + 1);
  return { memoryId: key.slice(0, at), askedOn: isRealDate(date) ? date : null };
}
