"""Find numbers the writer typed instead of referencing, and say what kind each is.

Two ways a number gets into prose by hand:
- digits ("2.1%", "since 2014", "June 26");
- number words next to a unit ("three percent", "two hundred basis points",
  "half a point", "a quarter-point cut");
- number words used as counts ("three of the eleven sectors", "a dozen
  stocks", "two days", "a three-day run").

Digits that belong to a name are not data: tickers and instrument names that
appear in the day's pack (collected from the pack itself, so the list keeps
up with the universe), plus a short fixed list of index names and filing
forms. Treasury tenors and the method's own windows count as names only
directly before their noun ("the 10-year yield", "the 200-day average"):
"a 20-day high" or "a 5-year record" is a typed number.

Each typed span gets a kind, so the evaluation harness can count what the
writer wanted to say:
- pack_number: the value is in today's pack, so the writer should have
  referenced it;
- external_figure: a figure with a unit that is not in the pack, most likely
  from a news source ("a 25 basis point cut", "10% tariff"). v1 cannot quote
  these; the source link carries the number;
- date: a year, or a day of a month;
- time: a clock time ("10:35", "2 p.m.", "3pm"); timing fields are referenced with |time;
- magnitude: a size or rank in words: an ordinal, a multiple, a fraction or a
  period ("second", "twice", "doubled", "half", "a tenth", "a quarter", "a decade");
- record: a record or superlative claim ("record", "ever", "unprecedented",
  "never before", "all-time", "the most", "the least", "biggest", "largest",
  "smallest", "highest", "lowest", "in N years");
- other.

The number-word patterns are deliberately small and will not catch every
phrasing ("a couple of points", "doubled"). The evaluation harness is where
misses get found and the patterns grown.
"""

from __future__ import annotations

import math
import re

from .refs import REF

FIXED_NAMES = [
    r"S&P\s?(500|400|600|100)", r"Russell\s?(1000|2000|3000)", r"Nasdaq[-\s]?100", r"Stoxx\s?(50|600)",
    r"FTSE\s?100", r"Nikkei\s?225", r"DAX\s?40", r"CAC\s?40",
    r"\b10-K\b", r"\b10-Q\b", r"\b8-K\b", r"\b13F\b", r"\b401\(k\)", r"\bG-?(7|20)\b",
    r"\bMagnificent\s+Seven\b", r"\bGroup\s+of\s+(Seven|Twenty)\b",
]
_FIXED = re.compile("|".join(f"(?:{n})" for n in FIXED_NAMES), re.IGNORECASE)
# Treasury tenors and the method's own windows are names only directly before their noun: "the 10-year
# yield", "the 2-year and 10-year notes", "the 200-day average". "A 20-day high", "a 5-year record" or a
# bare "the 10-year" are typed numbers (V3).
_TENOR = r"(?:(?:1|2|3|5|7|10|20|30)-year|(?:1|3|6)-month|(?:20|50|60|200)-day)"
TENOR_NOUNS = (r"yields?|Treasury|Treasuries|notes?|bonds?|bills?|rates?|(?:moving\s+|simple\s+)?averages?"
               r"|correlations?|windows?")
_TENOR_NAME = re.compile(rf"\b{_TENOR}(?:\s*(?:,|/|and|or|-to-)\s*{_TENOR})*(?=\s+(?:{TENOR_NOUNS})\b)", re.I)
_DIGIT = re.compile(r"\d")
NAME_KEYS = {"ticker", "subject", "members", "a", "b", "driver", "sector", "sector_fund", "name", "event", "label",
             "tickers", "index", "fund", "topic"}

MONTHS = ("january|february|march|april|may|june|july|august|september|october|november|december"
          "|jan|feb|mar|apr|jun|jul|aug|sep|sept|oct|nov|dec")
_MONTH_BEFORE = re.compile(rf"\b({MONTHS})\.?\s*$", re.I)
_MONTH_AFTER = re.compile(rf"^\s*(of\s+)?({MONTHS})\b", re.I)

ONES = {"zero": 0, "one": 1, "two": 2, "three": 3, "four": 4, "five": 5, "six": 6, "seven": 7, "eight": 8, "nine": 9,
        "ten": 10, "eleven": 11, "twelve": 12, "thirteen": 13, "fourteen": 14, "fifteen": 15, "sixteen": 16,
        "seventeen": 17, "eighteen": 18, "nineteen": 19}
TENS = {"twenty": 20, "thirty": 30, "forty": 40, "fifty": 50, "sixty": 60, "seventy": 70, "eighty": 80, "ninety": 90}
SCALES = {"hundred": 100, "thousand": 1000, "million": 1e6, "billion": 1e9, "trillion": 1e12}
FRACTIONS = {"half": 0.5, "quarter": 0.25, "third": 1 / 3}
_NUMWORD = "|".join(list(ONES) + list(TENS) + list(SCALES) + list(FRACTIONS))
UNITS = (r"percent|per\s+cent|percentage\s+points?|basis\s+points?|basis-points?|bps?|points?|"
         r"dollars?|cents?|fold|times")
NUMBER_WORDS = re.compile(
    rf"\b(?:a\s+|an\s+)?(?:{_NUMWORD})(?:[\s-]+(?:{_NUMWORD}|and|a|an|of))*[\s-]+(?:{UNITS})\b", re.I)
# A number word used as a count, with no unit: "three of the eleven sectors", "a dozen stocks", "two days",
# "a three-day run". Counts are references too (V3). "One" and fractions are left out: "one of", "the
# second half" and "a half-day session" are ordinary words.
_COUNTWORD = "|".join([w for w in ONES if w not in ("zero", "one")] + list(TENS) +
                      ["hundreds?", "thousands?", "millions?", "billions?", "dozens?", "score"])
COUNT_WORDS = re.compile(
    rf"\b(?:a\s+)?(?:{_COUNTWORD})(?:[\s-]+(?:{_COUNTWORD}|and))*"
    rf"(?=\s+of\b|\s+(?:[a-z]+\s+)?[a-z]{{2,}}s\b|\s+(?:{_COUNTWORD})\b|-(?:day|week|month|year|session|stock|name)s?\b)",
    re.I)

# F2. Words that state a size or a rank without a digit: ordinals, multiples, fractions and periods used as
# magnitudes ("the second-biggest", "twice", "doubled", "half its gain", "a tenth", "a quarter", "a decade").
# A size comes only from a fact. Known instrument names are masked first ("First Solar", "Fifth Third").
_ORD_UNITS = "first|second|third|fourth|fifth|sixth|seventh|eighth|ninth"
ORDINALS = (rf"(?:(?:twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety)-)?(?:{_ORD_UNITS})|tenth|eleventh|"
            r"twelfth|(?:thir|four|fif|six|seven|eigh|nine)teenth|(?:twen|thir|for|fif|six|seven|eigh|nine)tieth|"
            r"hundredth|thousandth|millionth|billionth")
MULTIPLES = (rf"twice|thrice|doubl(?:e|ed|es|ing)|tripl(?:e|ed|es|ing)|quadrupl(?:e|ed|es|ing)|halv(?:e|ed|es|ing)|"
             rf"(?:{_NUMWORD}|many|several)-?fold")
FRACTION_WORDS = r"half|halves|quarters?|thirds|fourths|fifths|sixths|sevenths|eighths|ninths|tenths|hundredths"
PERIODS = r"decades?|century|centuries|millenni(?:um|a)|generations?"
MAGNITUDE_WORDS = re.compile(rf"\b(?:(?:{ORDINALS})s?|{MULTIPLES}|{FRACTION_WORDS}|{PERIODS})\b", re.IGNORECASE)
# F2. Record and superlative claims: whether a move is extreme, and against how long, comes only from a fact
# (its rarity clause). "In N years" counts with the number in words, in digits, or left out ("in years").
RECORD_WORDS = re.compile(
    r"\b(?:records?|ever|unprecedented|never\s+before|all-time|the\s+most|the\s+least|biggest|largest|smallest|"
    r"highest|lowest)\b"
    rf"|\bin\s+(?:(?:{_NUMWORD}|\d+|a|many|several|a\s+few|few)[\s-]+)*(?:years|months|weeks|decades)\b",
    re.IGNORECASE)


# R1. Always ordinary: an ordinal or fraction naming a period ("the third quarter", "third-quarter results",
# "the first half", "a first look", "the second reading") and "of record" / "on the record".
EXEMPT_WORDS = re.compile(
    r"\b(?:first|second|third|fourth|final)[\s-]+(?:quarters?|halves|half|look|reading|estimate)\b"
    r"|\b(?:of|on\s+the)\s+record\b", re.IGNORECASE)


# Pack sections for the page only that a brief's checks leave out, so they check the same with or without them.
PAGE_ONLY = ("display",)


def _checked(pack: dict) -> dict:
    return {k: v for k, v in pack.items() if k not in PAGE_ONLY}


def pack_names(pack: dict) -> set[str]:
    """Strings with digits that name things in the pack: tickers, instruments, events (not PAGE_ONLY)."""
    out: set[str] = set()

    def walk(o, key=None):
        if isinstance(o, dict):
            for k, v in o.items():
                walk(v, k)
        elif isinstance(o, list):
            for v in o:
                walk(v, key)
        elif isinstance(o, str) and key in NAME_KEYS:
            for part in re.split(r"[|:]", o):
                if _DIGIT.search(part):
                    out.add(part.strip())

    walk(_checked(pack))
    return {n for n in out if n}


# Display units for each format, so a typed figure is compared with fields of its own kind.
_CLASS = {"portion": "percent", "pct": "percent", "abs_pct": "percent", "pct1": "percent", "abs_pct1": "percent", "share": "percent",
          "yield": "percent_level", "bp": "bp", "abs_bp": "bp", "times": "times", "num1": "plain", "num2": "plain",
          "abs_num1": "plain", "int": "count", "abs_int": "count", "about": "count"}


def pack_values(pack: dict) -> dict[str, list[float]]:
    """Every numeric field of the pack (not PAGE_ONLY), in the units code would display it in, grouped by kind."""
    from .refs import default_format

    out: dict[str, list[float]] = {}

    def walk(o, path):
        if isinstance(o, dict):
            for k, v in o.items():
                walk(v, f"{path}.{k}")
        elif isinstance(o, list):
            for v in o:
                walk(v, path + "[]")
        elif isinstance(o, (int, float)) and not isinstance(o, bool) and math.isfinite(o):
            fmt = default_format(path, o) or ("pct" if path.endswith(".value") else None)
            cls = _CLASS.get(fmt or "")
            if cls:
                scale = 100 if cls == "percent" else 1
                out.setdefault("percent" if cls == "percent_level" else cls, []).append(abs(float(o)) * scale)

    for c in pack.get("cards", []):
        walk(c, "card")
    walk({k: v for k, v in _checked(pack).items() if k != "cards"}, "pack")
    return out


def _words_value(s: str) -> float | None:
    total, cur = 0.0, 0.0
    seen = False
    for w in re.findall(r"[a-z]+", s.lower()):
        if w in ONES:
            cur += ONES[w]; seen = True
        elif w in TENS:
            cur += TENS[w]; seen = True
        elif w in FRACTIONS:
            cur = (cur or 1) * FRACTIONS[w]; seen = True
        elif w in SCALES:
            cur = (cur or 1) * SCALES[w]; seen = True
            if SCALES[w] >= 1000:
                total, cur = total + cur, 0.0
    return total + cur if seen else None


def _unit_class(unit: str) -> str | None:
    u = (unit or "").lower().strip()
    if not u:
        return None
    if u.startswith("%") or "percent" in u or "per cent" in u:
        return "percent"
    if "basis" in u or re.fullmatch(r"bps?", u):
        return "bp"
    if u in ("x", "\u00d7", "times", "fold"):
        return "times"
    return "other_unit"


def _in_pack(x: float, decimals: int, unit: str, values: dict[str, list[float]]) -> bool:
    """Would code have displayed this figure for some field of the same kind? Typed precision sets the match."""
    cls = _unit_class(unit)
    if cls == "other_unit":
        return False
    pools = [cls] if cls else ["plain"]
    return any(round(v, decimals) == round(abs(x), decimals) for p in pools for v in values.get(p, []))


def classify(token: str, before: str, after: str, values: dict[str, list[float]]) -> str:
    t = token.strip(",;:()“”\"'")
    if re.fullmatch(r"\d{1,2}:\d{2}\.?", t) or re.fullmatch(r"\d{1,2}(:\d{2})?(a\.?m|p\.?m)\.?", t, re.I) or (
            re.fullmatch(r"\d{1,2}(:\d{2})?", t) and re.match(r"\s*(a\.?m\b|p\.?m\b|ET\b|o'clock)", after, re.I)):
        return "time"
    t = t.strip(".")
    if re.fullmatch(r"\d{4}-\d{2}-\d{2}", t) or re.fullmatch(r"(19|20)\d{2}s?", t):
        return "date"
    if re.fullmatch(r"\d{1,2}(st|nd|rd|th)?", t) and (_MONTH_BEFORE.search(before) or _MONTH_AFTER.search(after)):
        return "date"
    m = re.search(r"[-−+]?\$?(\d[\d,]*(?:\.\d+)?)", t)
    if not m:
        return "other"
    num = m.group(1).replace(",", "")
    x = float(num)
    decimals = len(num.split(".")[1]) if "." in num else 0
    unit = t[m.end():]
    if not unit:
        nxt = re.match(rf"\s*(%|(?:{UNITS})\b|x\b)", after or "", re.I)
        unit = nxt.group(1) if nxt else ""
    # A bare whole number matches some count in any pack, so only a figure with a unit or decimals is placed.
    if (unit or decimals) and _in_pack(x, decimals, unit, values):
        return "pack_number"
    if unit and re.match(rf"%|{UNITS}|x\b|×|bn|billion|million|trillion", unit, re.I):
        return "external_figure"
    return "other"


def typed_spans(text: str, names: set[str], values: dict[str, list[float]], find_names=None) -> list[dict]:
    """Numbers typed in `text` outside references and names, each with its kind. `find_names(text)`: the
    (start, end, ...) of each instrument or company name typed in it, masked before the size and record words
    (a name such as "First Solar" is not an ordinal)."""
    plain = REF.sub(lambda m: " " * len(m.group(0)), text or "")
    plain = _FIXED.sub(lambda m: " " * len(m.group(0)), plain)
    plain = _TENOR_NAME.sub(lambda m: " " * len(m.group(0)), plain)
    for n in sorted(names, key=len, reverse=True):
        plain = re.sub(rf"(?<![A-Za-z0-9]){re.escape(n)}(?![A-Za-z0-9])", lambda m: " " * len(m.group(0)), plain)
    out = []
    for m in NUMBER_WORDS.finditer(plain):
        x = _words_value(m.group(0))
        unit = re.search(rf"(?:{UNITS})\s*$", m.group(0), re.I).group(0)
        kind = "pack_number" if x is not None and _in_pack(x, 2, unit, values) else "external_figure"
        out.append({"text": m.group(0).strip(), "kind": kind, "how": "words"})
    plain = NUMBER_WORDS.sub(lambda m: " " * len(m.group(0)), plain)
    for m in COUNT_WORDS.finditer(plain):
        out.append({"text": m.group(0).strip(), "kind": "other", "how": "count_words"})
    plain = COUNT_WORDS.sub(lambda m: " " * len(m.group(0)), plain)
    words = EXEMPT_WORDS.sub(lambda m: " " * len(m.group(0)), plain)
    for a, b, *_ in (find_names(plain) if find_names else []):
        words = words[:a] + " " * (b - a) + words[b:]
    for kind, rx in (("record", RECORD_WORDS), ("magnitude", MAGNITUDE_WORDS)):
        for m in rx.finditer(words):
            out.append({"text": (text or "")[m.start():m.end()].strip(), "kind": kind, "how": "words",
                        "start": m.start(), "end": m.end()})
            plain = plain[:m.start()] + " " * (m.end() - m.start()) + plain[m.end():]
        words = rx.sub(lambda m: " " * len(m.group(0)), words)
    for m in re.finditer(r"[^\s]*\d[^\s]*", plain):
        out.append({"text": m.group(0), "kind": classify(m.group(0), plain[:m.start()], plain[m.end():], values),
                    "how": "digits"})
    return out
