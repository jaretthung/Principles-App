/**
 * The route's copy of build's chat_remember rule: a saved memory's text must be a span of something the owner typed
 * in this thread. A span proves the words are the owner's, not what they mean; the visible save card with Undo is
 * the rest of the control. build's SQL checks the same rule again, and both read web/fixtures/span-vectors.json.
 *
 * Normalisation, applied to both sides: curly quotes become straight, whitespace runs become one space, then trim.
 * Case is kept and there is no other Unicode folding.
 */

export const SPAN_MIN_CHARS = 12;
export const SPAN_MAX_CHARS = 300;

export function normaliseSpan(s: string): string {
  return s
    .replace(/[‘’]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/\s+/g, " ")
    .trim();
}

/** Length in characters as Postgres char_length counts them: code points, not UTF-16 units. */
export const charLength = (s: string): number => [...s].length;

const WORD = /[\p{L}\p{N}_]/u;
const isWordChar = (c: string | undefined) => c !== undefined && WORD.test(c);

export type SpanCheck = { ok: true; text: string } | { ok: false; reason: "too_short" | "too_long" | "not_owner_words" };

/**
 * Whether `candidate` is a span of one of `ownerTexts` (the owner's own typed messages in the thread, never tool
 * results or the tutor's answers). A span may not cut a word at either end.
 */
export function checkSpan(candidate: string, ownerTexts: readonly string[]): SpanCheck {
  const text = normaliseSpan(candidate);
  const n = charLength(text);
  if (n < SPAN_MIN_CHARS) return { ok: false, reason: "too_short" };
  if (n > SPAN_MAX_CHARS) return { ok: false, reason: "too_long" };
  for (const raw of ownerTexts) {
    const source = normaliseSpan(raw);
    for (let at = source.indexOf(text); at !== -1; at = source.indexOf(text, at + 1)) {
      const before = source[at - 1];
      const after = source[at + text.length];
      const cutsStart = isWordChar(before) && isWordChar(text[0]);
      const cutsEnd = isWordChar(after) && isWordChar(text[text.length - 1]);
      if (!cutsStart && !cutsEnd) return { ok: true, text };
    }
  }
  return { ok: false, reason: "not_owner_words" };
}

/** Text shaped like a secret: never saved, whoever typed it. */
export function looksSecret(s: string): boolean {
  return (
    /\bsk-[A-Za-z0-9_-]{16,}/.test(s) ||
    /\b(?:ghp|gho|ghs|github_pat)_[A-Za-z0-9_]{20,}/.test(s) ||
    /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\./.test(s) ||
    /-----BEGIN [A-Z ]*PRIVATE KEY-----/.test(s) ||
    /\b(?:password|passwd|api[_ -]?key|secret|token)\s*[:=]\s*\S{6,}/i.test(s) ||
    /\b\d{3}-\d{2}-\d{4}\b/.test(s) ||
    /\b(?:\d[ -]?){13,19}\b/.test(s)
  );
}
