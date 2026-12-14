"""A morning sentence's typed numbers, as tokens a cited passage must hold exactly (the planner's O5).

The parser is brief.consensus's own number pattern (consensus._NUM, the one consensus.numbers reads; consensus.py
is not edited); this wrapper reads the text around each match for what that pattern leaves out, and makes each
number one token: (sign, digits as written, class).

  - sign: "-" for an explicit minus (-, −, –) before the digits, else "".
  - digits as written: thousands commas stripped, the decimals kept as typed, so "1,000" = "1000" and
    "2.9" != "2.87" (no rounding).
  - class: "%" (%, percent, per cent, pct); "bp" (bp, bps, basis point(s)); "$" with its scale for a currency
    amount ("$3.2 billion" is "$billion"); a scale alone for a count ("166 thousand", "5 million", "2bn"); "date"
    for a day of the month beside a month name; "" for a bare number. Scales: thousand (k), million (m, mn),
    billion (bn, b), trillion (tn, t).

A date ("December 3", "Dec. 3, 2026", "3 December") is one token ("date", month, day): it matches only the same
month and day and never meets or trips a plain number. A bare year from 1990 to 2100 is no token at all (the
planner's Q3: years only are exempt). A clock time ("8:30 a.m.", "08:30", "4 p.m.") is refused outright: code
writes times (clock_times).
"""

from __future__ import annotations

import re

from ..brief.consensus import _NUM

MONTHS = {m: i for i, m in enumerate(("january", "february", "march", "april", "may", "june", "july", "august",
                                      "september", "october", "november", "december"), 1)}
_ABBR = {"jan": 1, "feb": 2, "mar": 3, "apr": 4, "jun": 6, "jul": 7, "aug": 8, "sep": 9, "sept": 9, "oct": 10,
         "nov": 11, "dec": 12}
_MONTH = r"(?:January|February|March|April|May|June|July|August|September|October|November|December|" \
         r"Jan|Feb|Mar|Apr|Jun|Jul|Aug|Sept|Sep|Oct|Nov|Dec)\.?"
_DATE_MD = re.compile(rf"\b({_MONTH})\s+(\d{{1,2}})(?:st|nd|rd|th)?\b(?:,?\s+((?:19|20)\d{{2}})\b)?", re.IGNORECASE)
_DATE_DM = re.compile(rf"\b(\d{{1,2}})(?:st|nd|rd|th)?\s+(?:of\s+)?({_MONTH})(?:,?\s+((?:19|20)\d{{2}})\b)?",
                      re.IGNORECASE)
CLOCK = re.compile(r"\b\d{1,2}(?::\d{2})?\s*(?:a\.?\s?m\b\.?|p\.?\s?m\b\.?)|\b\d{1,2}:\d{2}\b", re.IGNORECASE)
_PCT_AFTER = re.compile(r"^\s*(?:per\s*cent\b|pct\b|percentage points?\b)", re.IGNORECASE)
_BP_AFTER = re.compile(r"^\s*(?:bps?\b|basis\s+points?\b)", re.IGNORECASE)
_SCALE_AFTER = re.compile(r"^\s*(billion|bn|b|trillion|tn|t)\b", re.IGNORECASE)
_CURRENCY_BEFORE = re.compile(r"(?:\$|US\$|USD\s?)\s*$")
_SCALES = {"k": "thousand", "thousand": "thousand", "m": "million", "mn": "million", "million": "million",
           "b": "billion", "bn": "billion", "billion": "billion", "t": "trillion", "tn": "trillion",
           "trillion": "trillion"}


def _month(word: str) -> int:
    w = word.lower().rstrip(".")
    return MONTHS.get(w) or _ABBR[w]


def clock_times(text: str) -> list[str]:
    """Each clock time typed in `text`."""
    return [m.group(0) for m in CLOCK.finditer(text or "")]


def _dates(text: str) -> tuple[list[tuple], list[tuple[int, int]]]:
    """(date tokens, their spans)."""
    toks, spans = [], []
    for rx, mi, di in ((_DATE_MD, 1, 2), (_DATE_DM, 2, 1)):
        for m in rx.finditer(text):
            if any(a < m.end() and m.start() < b for a, b in spans):
                continue
            day = int(m.group(di))
            if 1 <= day <= 31:
                toks.append(("date", _month(m.group(mi)), day))
                spans.append((m.start(), m.end()))
    return toks, spans


def tokens(text: str) -> list[tuple]:
    """Every typed number in `text` as a token (see the module docstring); years 1990-2100 left out."""
    text = text or ""
    out, spans = _dates(text)
    for c in CLOCK.finditer(text):    # a clock time is refused on its own, never read as numbers
        spans.append((c.start(), c.end()))
    for m in _NUM.finditer(text):
        if any(a <= m.start() < b for a, b in spans):
            continue
        sign, whole, frac, unit = m.groups()
        digits = whole.replace(",", "") + (frac or "")
        after, before = text[m.end():], text[:m.start(2) - len(sign or "")]
        cls = ""
        u = (unit or "").lower()
        if u in ("%", "percent"):
            cls = "%"
        elif u in _SCALES:
            cls = _SCALES[u]
        elif _PCT_AFTER.match(after):
            cls = "%"
        elif _BP_AFTER.match(after):
            cls = "bp"
        elif (s := _SCALE_AFTER.match(after)) is not None:
            cls = _SCALES[s.group(1).lower()]
        if _CURRENCY_BEFORE.search(before) and cls not in ("%", "bp"):
            cls = "$" + cls
        if cls == "" and not frac and "," not in whole and not sign and len(whole) == 4 and 1990 <= int(whole) <= 2100:
            continue   # a bare year
        out.append(("-" if sign else "", digits, cls))
    return out


def unmatched(sentence: str, passages: list[str]) -> list[tuple]:
    """The sentence's tokens that no passage holds (exactly, class and sign included)."""
    have = {t for p in passages for t in tokens(p)}
    return [t for t in tokens(sentence) if t not in have]


def show(tok: tuple) -> str:
    if tok[0] == "date":
        return f"date {tok[1]:02d}-{tok[2]:02d}"
    return f"{tok[0]}{tok[1]}{(' ' + tok[2]) if tok[2] else ''}"
