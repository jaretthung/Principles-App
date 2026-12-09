/**
 * The route's copy of build's chat_remember rule: a saved memory's text must be a span of something the owner typed
 * in this thread. A span proves the words are the owner's, not what they mean; the visible save card with Undo is
 * the rest of the control. build's SQL checks the same rule again, and both read web/fixtures/span-vectors.json.
 *
 * Normalisation, applied to both sides: curly quotes become straight, each run of space, tab, newline, carriage
 * return, form feed or vertical tab becomes one space, then those ends are trimmed. Case is kept and there is no other
 * Unicode folding: a no-break space or a line separator stays as it is, as it does in SQL.
 */

export const SPAN_MIN_CHARS = 12;
export const SPAN_MAX_CHARS = 300;

export function normaliseSpan(s: string): string {
  return s
    .replace(/[‘’]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/[ \t\n\r\f\v]+/g, " ")
    .replace(/^ | $/g, "");
}

/** Length in characters as Postgres char_length counts them: code points, not UTF-16 units. */
export const charLength = (s: string): number => [...s].length;

/**
 * A word character is a letter or a decimal digit (Unicode L* and Nd), the class build's SQL (ICU) and Python use.
 * Not \w: the underscore, other numbers (½, ², Ⅻ) and combining marks are not word characters.
 */
const WORD = /^[\p{L}\p{Nd}]$/u;
const isWordChar = (c: string | undefined) => c !== undefined && WORD.test(c);
/** First and last code points, so a letter outside the BMP is one character here as it is in SQL and Python. */
const firstCodePoint = (s: string): string | undefined => {
  const c = s.codePointAt(0);
  return c === undefined ? undefined : String.fromCodePoint(c);
};
const lastCodePoint = (s: string): string | undefined => [...s.slice(-2)].at(-1);
const LONE_SURROGATE = /\p{Cs}/u;

/**
 * Whether normalised `text` occurs in normalised `source` somewhere it does not cut a word at either end. No length
 * rule here; that is checkSpan's.
 */
export function isSpanOf(text: string, source: string): boolean {
  if (text === "" || LONE_SURROGATE.test(text)) return false;
  for (let at = source.indexOf(text); at !== -1; at = source.indexOf(text, at + 1)) {
    const before = lastCodePoint(source.slice(0, at));
    const after = firstCodePoint(source.slice(at + text.length));
    const cutsStart = isWordChar(before) && isWordChar(firstCodePoint(text));
    const cutsEnd = isWordChar(after) && isWordChar(lastCodePoint(text));
    if (!cutsStart && !cutsEnd) return true;
  }
  return false;
}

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
  return ownerTexts.some((raw) => isSpanOf(text, normaliseSpan(raw)))
    ? { ok: true, text }
    : { ok: false, reason: "not_owner_words" };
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
