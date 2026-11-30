"""Whose number is it? Each number in prose belongs to an instrument, and the prose must name it (V1b).

A reference resolves to a value code wrote, so the number itself is right. What
can still be wrong is whose number the reader takes it to be: "SPY rose +1.28%"
with XLV's return. Matching each number to the nearest name kept leaking, so
the rule fails closed. In any sentence that carries an owned value:

1. every instrument the sentence names must own at least one value in it;
2. every value's owner must be named before the value, in that sentence;
3. no contrast or exclusion word (unlike, except, than, while, versus, rest,
   others, peer, itself, not ...): comparisons go in separate sentences.

In a card's own text, a sentence that names no instrument speaks for the card
itself, and may then carry only the card's own values.

Ownership is per field. A card's values belong to its instrument (a pair's to
both members); a pair's `return_a` to member a and `return_b` to member b; an
own-way card's `expected` to its driver. In the pack, a value under a record
with a `ticker` (glance, sector_table, movers ...) or under a key that is a
ticker belongs to that ticker. Other pack values (the day's flag count, a
feature) belong to no instrument and are not checked here.

A name is a name reference (a card's `.display` or `.ticker`, a pair member, a
driver, a pack record's `.ticker`) or a ticker, instrument or company name typed
by hand, from the universe, the cards, the pack and, when given, the
instruments table. A company outside those lists, or an implied subject ("the
fund"), cannot be caught by code: `unverified_names` lists the capitalised
words in such sentences for a person to read.
"""

from __future__ import annotations

import re
from typing import Any

from .refs import SEGMENT, SELECTOR, RefError, parse

CONTRAST = re.compile(r"\b(?:unlike|except|other\s+than|rather\s+than|not|\w+n't|whereas|while|than|versus|vs\.?"
                      r"|peers?|rest|others|every\s+other|itself)\b", re.I)
# A sentence ends at . ! or ? (and any closing quote or bracket) before a space and a capital, or at the end.
# "U.S. stocks" stays one sentence; "the U.S. Every fund ..." splits, a false rejection accepted.
SENT_END = re.compile(r"[.!?]+[\"”’')\]]*(?=\s+[^a-z\s]|\s*$)")
NAME_LEAVES = {"ticker", "display", "name"}
CARD_NAME_PATHS = {"display", "ticker", "lead.detail.a", "lead.detail.b", "lead.detail.driver"}
# Pack values under no ticker that still belong to one instrument.
PACK_OWNERS = [(re.compile(r"^macro_glance\.vix(_change)?$"), "VIX")]
_SUFFIX = re.compile(r"(?:,?\s+(?:Inc\.?|Incorporated|Corporation|Corp\.?|Company|Co\.?|Holdings?|Group|plc|PLC|"
                     r"Ltd\.?|Limited|N\.V\.|S\.A\.|AG|SE|L\.P\.|Class\s+[A-C]|\(The\)))+$")
_CAP_WORD = re.compile(r"\b[A-Z][A-Za-z&.\-]*[A-Za-z]")
ALLOWED_CAPS = {"I", "ET", "US", "U.S", "Fed", "Treasury", "Treasuries", "Q1", "Q2", "Q3", "Q4"}


def card_ident(card: dict) -> frozenset[str]:
    """The instruments a card's values belong to: a pair's two members, else its ticker (or its display)."""
    det = (card.get("lead") or {}).get("detail") or {}
    if card.get("check") == "broken_pair" and isinstance(det.get("a"), str) and isinstance(det.get("b"), str):
        return frozenset({det["a"], det["b"]})
    return frozenset({card.get("ticker") or card.get("display") or card.get("id")})


def _field_owner(card: dict, path: str) -> frozenset[str]:
    det = (card.get("lead") or {}).get("detail") or {}
    if path == "lead.detail.return_a" and isinstance(det.get("a"), str):
        return frozenset({det["a"]})
    if path == "lead.detail.return_b" and isinstance(det.get("b"), str):
        return frozenset({det["b"]})
    if path == "lead.detail.expected" and isinstance(det.get("driver"), str):
        return frozenset({det["driver"]})
    return card_ident(card)


def _pack_owner(pack: dict, path: str, tickers: set[str]) -> frozenset[str] | None:
    """The ticker of the innermost record (or ticker-named key) the path passes through, or None."""
    for pat, t in PACK_OWNERS:
        if pat.match(path):
            return frozenset({t})
    obj: Any = pack
    owner = None
    for part in path.split("."):
        m = SEGMENT.fullmatch(part)
        if not m or not isinstance(obj, dict) or m["key"] not in obj:
            return owner
        if m["key"] in tickers:
            owner = frozenset({m["key"]})
        obj = obj[m["key"]]
        for sel in SELECTOR.findall(m["sel"]):
            if not isinstance(obj, list):
                return owner
            if sel.isdigit():
                obj = obj[int(sel)] if int(sel) < len(obj) else None
            else:
                f, _, val = sel.partition("=")
                hits = [r for r in obj if isinstance(r, dict) and str(r.get(f.strip())) == val.strip()]
                obj = hits[0] if len(hits) == 1 else None
            if isinstance(obj, dict) and isinstance(obj.get("ticker"), str):
                owner = frozenset({obj["ticker"]})
    return owner


def _short_name(name: str) -> str:
    n = _SUFFIX.sub("", name.strip())
    return re.sub(r"^The\s+", "", n).strip(" ,")


class Names:
    """Every name a reader could take for an instrument, typed by hand, and the instrument it names."""

    def __init__(self, pack: dict, instruments=None):
        from ..universe import UNIVERSE

        self.tickers: dict[str, frozenset[str]] = {}    # matched case-sensitively, whole words
        self.words: dict[str, frozenset[str]] = {}      # matched ignoring case, starting with a capital
        self._orig: dict[str, str] = {}

        def tick(t, ident=None):
            if isinstance(t, str) and len(t) > 1:
                self.tickers[t] = self.tickers.get(t, frozenset()) | (ident or frozenset({t}))

        def word(n, ident):
            if isinstance(n, str) and len(n) > 3 and n.isupper():
                tick(n, ident)      # "S&P 500": all capitals, so matched as written
            elif isinstance(n, str) and len(n) > 3:
                self.words[n.lower()] = self.words.get(n.lower(), frozenset()) | ident
                self._orig.setdefault(n.lower(), n)

        for i in UNIVERSE:
            tick(i.ticker)
            word(_short_name(i.name), frozenset({i.ticker}))
            word(i.stands_for, frozenset({i.ticker}))
        for c in pack.get("cards", []):
            det = (c.get("lead") or {}).get("detail") or {}
            for t in (c.get("ticker"), det.get("a"), det.get("b"), det.get("driver")):
                tick(t)
            word(c.get("display"), card_ident(c))
            if isinstance(c.get("display"), str) and c["display"].isupper():
                tick(c["display"], card_ident(c))

        def walk(o):
            if isinstance(o, dict):
                if isinstance(o.get("ticker"), str):
                    tick(o["ticker"])
                for v in o.values():
                    walk(v)
            elif isinstance(o, list):
                for v in o:
                    walk(v)

        walk({k: v for k, v in pack.items() if k != "cards"})
        if instruments is not None and len(instruments):
            for t, row in instruments.iterrows():
                tick(t)
                if isinstance(row.get("name"), str):
                    word(_short_name(row["name"]), frozenset({t}))
                word(row.get("stands_for"), frozenset({t}))
        self.lowercase = {n for n, orig in self._orig.items() if orig == orig.lower()}
        self._tick_re = self._regex(self.tickers, 0)
        self._word_re = self._regex(self.words, re.I)

    @staticmethod
    def _regex(d, flags):
        if not d:
            return None
        alts = "|".join(re.escape(n) for n in sorted(d, key=len, reverse=True))
        return re.compile(rf"(?<![A-Za-z0-9])(?:{alts})(?![A-Za-z0-9])", flags)

    def find(self, text: str) -> list[tuple[int, int, frozenset[str]]]:
        """Non-overlapping (start, end, instruments) for each name typed in `text`, longest first."""
        hits = []
        if self._tick_re:
            hits += [(m.start(), m.end(), self.tickers[m.group(0)]) for m in self._tick_re.finditer(text)]
        if self._word_re:
            for m in self._word_re.finditer(text):
                w = m.group(0)
                # A capitalised name; or a name that is written in lower case on purpose ("market breadth").
                if w[0].isupper() or w.lower() in self.lowercase:
                    hits.append((m.start(), m.end(), self.words[w.lower()]))
        hits.sort(key=lambda h: (h[0], -(h[1] - h[0])))
        out, end = [], -1
        for h in hits:
            if h[0] >= end:
                out.append(h)
                end = h[1]
        return out

    @property
    def tickers_set(self) -> set[str]:
        return set(self.tickers)


def _event(seg: dict, pack: dict, cards: dict[str, dict], tickers: set[str]):
    """("name", instruments) | ("value", instruments, seg) | None for a reference segment."""
    if "ref" not in seg or "error" in seg:
        return None
    try:
        ref = parse(seg["ref"])
    except RefError:
        return None
    if ref.scope == "card":
        card = cards.get(ref.card_id)
        if card is None:
            return None
        if ref.path in CARD_NAME_PATHS:
            ident = card_ident(card) if ref.path == "display" else frozenset({seg.get("value")})
            return ("name", ident)
        return ("value", _field_owner(card, ref.path), seg)
    if ref.scope == "pack":
        owner = _pack_owner(pack, ref.path, tickers)
        if owner is None:
            return None
        if ref.path.rsplit(".", 1)[-1] in NAME_LEAVES:
            return ("name", owner)
        return ("value", owner, seg)
    return None


def sentences(segs: list[dict], pack: dict, cards: dict[str, dict], names: Names) -> list[dict]:
    """Split rendered segments into sentences of events: names (referenced or typed) and owned values."""
    out = [{"events": [], "plain": ""}]
    tickers = names.tickers_set
    for s in segs:
        if "ref" in s:
            ev = _event(s, pack, cards, tickers)
            if ev:
                out[-1]["events"].append(ev)
            continue
        text = s["text"]
        pos = 0
        for m in [*SENT_END.finditer(text), None]:
            piece = text[pos:m.end()] if m else text[pos:]
            out[-1]["plain"] += piece
            for _a, _b, ident in names.find(piece):
                out[-1]["events"].append(("name", ident))
            if m:
                out.append({"events": [], "plain": ""})
                pos = m.end()
    return [x for x in out if x["events"] or x["plain"].strip()]


def problems(segs: list[dict], pack: dict, names: Names, own: str | None) -> list[tuple[str, str]]:
    """(rule, detail) for each sentence that breaks the rule. `own`: the card whose text this is."""
    cards = {c["id"]: c for c in pack.get("cards", [])}
    own_ident = card_ident(cards[own]) if own in cards else None
    out = []
    for sent in sentences(segs, pack, cards, names):
        evs = sent["events"]
        values = [e for e in evs if e[0] == "value"]
        if not values:
            continue
        said = sent["plain"].strip()
        m = CONTRAST.search(sent["plain"])
        if m:
            out.append(("contrast", f"“{m.group(0)}” in a sentence with an instrument's number (“{said[:80]}”): "
                                    "give each instrument's numbers in their own sentence, without comparison words"))
        named_all = frozenset().union(*(e[1] for e in evs if e[0] == "name"))
        owners = frozenset().union(*(e[1] for e in values))
        if own_ident is not None and not named_all:
            for _k, who, seg in values:
                if who != own_ident:
                    out.append(("unpaired_value", f"{seg['ref']} ({seg['text']}) is {', '.join(sorted(who))}'s; "
                                                  "a sentence that names no instrument speaks for the card itself"))
            continue
        before: frozenset[str] = frozenset()
        for e in evs:
            if e[0] == "name":
                before |= e[1]
            elif not e[1] <= before:
                missing = sorted(e[1] - before)
                out.append(("unpaired_value", f"{e[2]['ref']} ({e[2]['text']}) is {', '.join(missing)}'s, but "
                                              f"{' and '.join(missing)} is not named before it in its sentence"))
        extra = sorted(named_all - owners)
        if extra:
            out.append(("unowned_name", f"{', '.join(extra)} is named in a sentence with numbers that are not "
                                        f"{'its' if len(extra) == 1 else 'theirs'} (“{said[:80]}”): one "
                                        "instrument's numbers per sentence"))
    return out


def unverified_names(segs: list[dict], pack: dict, names: Names) -> list[str]:
    """Capitalised words, not the first of their sentence and not a known name, in sentences with an owned value."""
    cards = {c["id"]: c for c in pack.get("cards", [])}
    out = []
    for sent in sentences(segs, pack, cards, names):
        if not any(e[0] == "value" for e in sent["events"]):
            continue
        plain = sent["plain"]
        known = names.find(plain)
        first = re.match(r"\s*\S+", plain)
        for m in _CAP_WORD.finditer(plain):
            if first and m.start() < first.end() or m.group(0) in ALLOWED_CAPS:
                continue
            if any(a <= m.start() < b for a, b, _ in known):
                continue
            out.append(m.group(0))
    return out
