/**
 * A sentence's typed numbers, as tokens: the analyst's figure tokenizer, ported so the app reads a figure the way the
 * analyst does. Ported from analyst/src/mca/morning/numbers.py, sha256
 * 7e9ec5cce206b1fae92aba001248259d94ff13537b6684f9b8b0ab2e666e39d9, and the number pattern it imports,
 * consensus._NUM (analyst/src/mca/brief/consensus.py lines 29-30, sha256
 * ced1198c77b1e85d0b7b23b10675102b124c2b31da81b99780fceee4e89c5331). The contract is web/fixtures/figure-vectors.json
 * (tests/unit/number-tokens.test.ts): every case's tokens, clock times and unmatched come out identical. If
 * numbers.py changes, port it again; don't patch this one.
 *
 * Each number is one token [sign, digits as written, class]: sign "-" for an explicit minus (U+002D, U+2212 or
 * U+2013); digits with thousands commas stripped and the decimals as typed; class "%", "bp", a scale ("thousand",
 * "million", "billion", "trillion"), "$" with its scale for a currency amount, or "" for a bare number. A day of the
 * month beside a month name is one token ["date", month, day]. A bare year from 1990 to 2100 is no token. A clock
 * time is no token, and is listed by clockTimes.
 *
 * Python's re reads \d, \w, \s and \b by Unicode, and its IGNORECASE also matches U+0130 and U+0131 (dotted capital
 * and dotless i) for i, U+212A (Kelvin sign) for k and U+017F (long s) for s. JavaScript's own \w, \b and \s are not
 * those, so each is spelled out below and no pattern uses the i flag: \d is \p{Nd}; \w is [\p{L}\p{N}_]; \s is
 * Python's 29 whitespace characters; \b is a lookaround on that \w; and each letter of a case-blind word is a class of
 * the characters Python's IGNORECASE matches for it. Non-ASCII characters are written as escapes.
 * Checked against Python 3.12 (the analyst's CI; Unicode 15.0) on every code point: those spellings are equal to it on
 * every character Unicode 15.0 assigns. They differ only on characters first assigned in a later Unicode, which this
 * runtime knows and Python 3.12 does not (on Node 22, Unicode 17.0: 90 digits and 9661 word characters).
 *
 * Where Python raises KeyError (a month or scale word that lower-cases to no key: "April 3" or "2 billion" typed with
 * a dotless or dotted i, or "Sept 3" with a long s), this throws NumberTokenError.
 */

export type NumberToken = readonly ["date", number, number] | readonly [string, string, string];

/** Where numbers.py raises KeyError: a matched month or scale word that lower-cases to no key. */
export class NumberTokenError extends Error {}

const D = "\\p{Nd}";
const WORD = "\\p{L}\\p{N}_";
const W = `[${WORD}]`;
/** Python's \s: str.isspace(). JavaScript's \s adds U+FEFF and lacks U+001C-U+001F and U+0085. */
const S = "[\\t\\n\\v\\f\\r\\x1c-\\x1f \\x85\\xa0\\u1680\\u2000-\\u200a\\u2028\\u2029\\u202f\\u205f\\u3000]";
/** Python's \b: a change between its \w and anything else, the text's ends included. */
const B = `(?:(?<=${W})(?!${W})|(?<!${W})(?=${W}))`;
/** The non-ASCII letters Python's IGNORECASE matches for an ASCII one. */
const MORE: Readonly<Record<string, string>> = { i: "\u0130\u0131", k: "\u212a", s: "\u017f" };

/** A word of ASCII letters as Python's IGNORECASE reads it. */
function ci(word: string): string {
  return [...word]
    .map((ch) => {
      if (!/^[A-Za-z]$/.test(ch)) throw new Error(`ci: not a letter: ${ch}`);
      const l = ch.toLowerCase();
      return `[${l}${l.toUpperCase()}${MORE[l] ?? ""}]`;
    })
    .join("");
}
const anyOf = (words: readonly string[]) => words.map(ci).join("|");

const MONTH_NAMES = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"];
const MONTHS: ReadonlyMap<string, number> = new Map(MONTH_NAMES.map((m, i) => [m, i + 1]));
const ABBR: ReadonlyMap<string, number> = new Map([
  ["jan", 1], ["feb", 2], ["mar", 3], ["apr", 4], ["jun", 6], ["jul", 7], ["aug", 8], ["sep", 9], ["sept", 9], ["oct", 10],
  ["nov", 11], ["dec", 12],
]);
const MONTH = `(?:${anyOf([
  "January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December",
  "Jan", "Feb", "Mar", "Apr", "Jun", "Jul", "Aug", "Sept", "Sep", "Oct", "Nov", "Dec",
])})\\.?`;
const ORDINAL = `(?:${anyOf(["st", "nd", "rd", "th"])})?`;
const YEAR = `(?:,?${S}+((?:19|20)${D}{2})${B})?`;
const DATE_MD = new RegExp(`${B}(${MONTH})${S}+(${D}{1,2})${ORDINAL}${B}${YEAR}`, "gu");
const DATE_DM = new RegExp(`${B}(${D}{1,2})${ORDINAL}${S}+(?:${ci("of")}${S}+)?(${MONTH})${YEAR}`, "gu");
const CLOCK = new RegExp(
  `${B}${D}{1,2}(?::${D}{2})?${S}*(?:${ci("a")}\\.?${S}?${ci("m")}${B}\\.?|${ci("p")}\\.?${S}?${ci("m")}${B}\\.?)` +
    `|${B}${D}{1,2}:${D}{2}${B}`,
  "gu",
);
const PCT_AFTER = new RegExp(
  `^${S}*(?:${ci("per")}${S}*${ci("cent")}${B}|${ci("pct")}${B}|${ci("percentage")} ${ci("point")}${ci("s")}?${B})`,
  "u",
);
const BP_AFTER = new RegExp(`^${S}*(?:${ci("bp")}${ci("s")}?${B}|${ci("basis")}${S}+${ci("point")}${ci("s")}?${B})`, "u");
const SCALE_AFTER = new RegExp(`^${S}*(${anyOf(["billion", "bn", "b", "trillion", "tn", "t"])})${B}`, "u");
/** Case-sensitive in numbers.py. Python's "$" also matches before a final newline, which \s* reaches anyway. */
const CURRENCY_BEFORE = new RegExp(`(?:\\$|US\\$|USD${S}?)${S}*$`, "u");
/** consensus._NUM. The d flag gives group 2's start. */
const NUM = new RegExp(
  `(?<![${WORD}.])([-\u2212\u2013]?)(${D}{1,3}(?:,${D}{3})+|${D}+)(\\.${D}+)?${S}*` +
    `(%|${["percent", "k", "thousand", "million", "mn", "m"].map((u) => `${ci(u)}${B}`).join("|")})?`,
  "gud",
);
const SCALES: ReadonlyMap<string, string> = new Map([
  ["k", "thousand"], ["thousand", "thousand"], ["m", "million"], ["mn", "million"], ["million", "million"],
  ["b", "billion"], ["bn", "billion"], ["billion", "billion"], ["t", "trillion"], ["tn", "trillion"], ["trillion", "trillion"],
]);

/** A decimal digit's value: Unicode encodes each set of decimal digits as a run of ten, zero first. */
function digitValue(ch: string): number {
  const cp = ch.codePointAt(0)!;
  let start = cp;
  while (/^\p{Nd}$/u.test(String.fromCodePoint(start - 1))) start--;
  return (cp - start) % 10;
}
/** Python's int() of a run of decimal digits, of any script. */
const intOf = (digits: string): number => [...digits].reduce((n, ch) => n * 10 + digitValue(ch), 0);

function month(word: string): number {
  const w = word.toLowerCase().replace(/\.+$/, "");
  const n = MONTHS.get(w) ?? ABBR.get(w);
  if (n === undefined) throw new NumberTokenError(`no month: ${w}`);
  return n;
}

type Span = readonly [number, number];

function dates(text: string): { toks: NumberToken[]; spans: Span[] } {
  const toks: NumberToken[] = [];
  const spans: Span[] = [];
  for (const [rx, mi, di] of [[DATE_MD, 1, 2], [DATE_DM, 2, 1]] as const) {
    for (const m of text.matchAll(rx)) {
      const start = m.index;
      const end = start + m[0].length;
      if (spans.some(([a, b]) => a < end && start < b)) continue;
      const day = intOf(m[di]!);
      if (1 <= day && day <= 31) {
        toks.push(["date", month(m[mi]!), day]);
        spans.push([start, end]);
      }
    }
  }
  return { toks, spans };
}

/** Each clock time typed in the text. */
export function clockTimes(text: string | null | undefined): string[] {
  return [...(text || "").matchAll(CLOCK)].map((m) => m[0]);
}

/** Every typed number in the text as a token; dates first, then the rest in order. */
export function numberTokens(text: string | null | undefined): NumberToken[] {
  const t = text || "";
  const { toks: out, spans } = dates(t);
  for (const c of t.matchAll(CLOCK)) spans.push([c.index, c.index + c[0].length]);
  for (const m of t.matchAll(NUM)) {
    const start = m.index;
    if (spans.some(([a, b]) => a <= start && start < b)) continue;
    const sign = m[1] ?? "";
    const whole = m[2]!;
    const frac = m[3];
    const digits = whole.replaceAll(",", "") + (frac ?? "");
    const after = t.slice(start + m[0].length);
    const before = t.slice(0, m.indices![2]![0] - sign.length);
    let cls = "";
    const u = (m[4] ?? "").toLowerCase();
    if (u === "%" || u === "percent") cls = "%";
    else if (SCALES.has(u)) cls = SCALES.get(u)!;
    else if (PCT_AFTER.test(after)) cls = "%";
    else if (BP_AFTER.test(after)) cls = "bp";
    else {
      const s = SCALE_AFTER.exec(after);
      if (s !== null) {
        const scale = SCALES.get(s[1]!.toLowerCase());
        if (scale === undefined) throw new NumberTokenError(`no scale: ${s[1]!.toLowerCase()}`);
        cls = scale;
      }
    }
    if (CURRENCY_BEFORE.test(before) && cls !== "%" && cls !== "bp") cls = "$" + cls;
    if (cls === "" && !frac && !whole.includes(",") && !sign && [...whole].length === 4) {
      const year = intOf(whole);
      if (1990 <= year && year <= 2100) continue; // a bare year
    }
    out.push([sign ? "-" : "", digits, cls]);
  }
  return out;
}

const key = (t: NumberToken) => JSON.stringify(t);

/** The sentence's tokens that no passage holds, exactly (class and sign included), in order. */
export function unmatchedTokens(sentence: string | null | undefined, passages: readonly string[]): NumberToken[] {
  const have = new Set(passages.flatMap((p) => numberTokens(p).map(key)));
  return numberTokens(sentence).filter((t) => !have.has(key(t)));
}
