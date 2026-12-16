"""Where facts sit in prose, and whose they are.

Code writes every number, inside a fact (facts.py), so the number and its
direction word are right and the fact names its own instrument. What prose
can still get wrong is the frame around a fact: wrapping it so it reads as
something else ("unlike TLT, which {{fact}}", "{{fact}}'s", "in {{fact}}"), or
putting two cards' facts side by side so the reader compares them. The rules,
per sentence:

1. a sentence that holds a fact holds nothing but facts, the fixed connectives
   between them (, ; : and "and", "as", "while", "but") and {{source:N}}: no
   model words before, between or after (rule fact_frame). A word beside a fact
   can attach its number to another subject ("Broadcom, Micron and {{fact}}"),
   and no list of names can close that; the model's prose goes in sentences of
   its own;
   Two facts are joined by ; or : or and/as/while/but (with or without a
   comma); a bare comma only inside a list that ends in "and" (comma_splice);
2. one sentence holds one card's facts, or the pack's facts only (mixed_facts);
3. an instrument named in a sentence with facts that belong to instruments is
   one of those instruments (unowned_name). Rule 1 already keeps names out of
   fact sentences; this stays as a second check.

A name is a name reference (a card's `.display` or `.ticker`, a pair member, a
driver, a pack record's `.ticker`) or a ticker, instrument or company name typed
by hand, from the universe, the cards, the pack and, when given, the
instruments table. A company outside those lists, or an implied subject ("the
fund"), cannot be caught by code: `unverified_names` lists the capitalised
words in such sentences for a person to read.
"""

from __future__ import annotations

import re
from itertools import pairwise
from typing import Any

from .refs import SEGMENT, SELECTOR, RefError, parse

# A sentence ends at . ! or ? (and any closing quote or bracket) before a space and a capital, or at the end.
# "U.S. stocks" stays one sentence; "the U.S. Every fund ..." splits, a false rejection accepted.
SENT_END = re.compile(r"[.!?]+[\"”’')\]]*(?=\s+[^a-z\s]|\s*$)|\n+")   # a line break ends one too (R2: list lines)
NAME_LEAVES = {"ticker", "display", "name"}
CARD_NAME_PATHS = {"display", "ticker", "lead.detail.a", "lead.detail.b", "lead.detail.driver"}
# Pack values under no ticker that still belong to one instrument.
PACK_OWNERS = [(re.compile(r"^macro_glance\.vix(_change)?$"), "VIX")]
_SUFFIX = re.compile(r"(?:,?\s+(?:Inc\.?|Incorporated|Corporation|Corp\.?|Company|Co\.?|Holdings?|Group|plc|PLC|"
                     r"Ltd\.?|Limited|N\.V\.|S\.A\.|AG|SE|L\.P\.|Class\s+[A-C]|\(The\)))+$")
_CAP_WORD = re.compile(r"\b[A-Z][A-Za-z&.\-]*[A-Za-z]")
ALLOWED_CAPS = {"I", "ET", "US", "U.S", "Fed", "Treasury", "Q1", "Q2", "Q3", "Q4"}


def card_ident(card: dict) -> frozenset[str]:
    """The instruments a card's values belong to: a pair's two members, else its ticker (or its display)."""
    det = (card.get("lead") or {}).get("detail") or {}
    if card.get("check") == "broken_pair" and isinstance(det.get("a"), str) and isinstance(det.get("b"), str):
        return frozenset({det["a"], det["b"]})
    return frozenset({card.get("ticker") or card.get("display") or card.get("id")})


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


def _event(seg: dict, pack: dict, cards: dict[str, dict], tickers: set[str], fact_owner=None):
    """("name", instruments) | ("fact", card id or None, instruments, seg) | None for a reference segment."""
    if "ref" not in seg or "error" in seg:
        return None
    try:
        ref = parse(seg["ref"])
    except RefError:
        return None
    if ref.scope == "fact":
        cid, owners = fact_owner(ref.path) if fact_owner else (None, frozenset())
        return ("fact", cid, owners, seg)
    if ref.fmt:
        return None
    if ref.scope == "card":
        card = cards.get(ref.card_id)
        if card is None:
            return None
        if ref.path in CARD_NAME_PATHS:
            ident = card_ident(card) if ref.path == "display" else frozenset({seg.get("value")})
            return ("name", ident)
        return None
    if ref.scope == "pack":
        owner = _pack_owner(pack, ref.path, tickers)
        if owner is not None and ref.path.rsplit(".", 1)[-1] in NAME_LEAVES:
            return ("name", owner)
    return None


def _fact_owner(pack: dict):
    from . import facts

    cat = facts.catalogue(pack)
    memo: dict[str, tuple[str | None, frozenset[str]]] = {}

    def owner(name: str):
        if name not in memo:
            try:
                f = facts.resolve(name, pack, cat)
                memo[name] = (f.card_id, f.owners)
            except RefError:
                memo[name] = (None, frozenset())
        return memo[name]
    return owner


def sentences(segs: list[dict], pack: dict, cards: dict[str, dict], names: Names, fact_owner=None) -> list[dict]:
    """Split rendered segments into sentences of events: names (referenced or typed) and facts."""
    out = [{"events": [], "plain": ""}]
    tickers = names.tickers_set
    fact_owner = fact_owner or _fact_owner(pack)
    for s in segs:
        if "ref" in s:
            ev = _event(s, pack, cards, tickers, fact_owner)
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


# Between two facts: a connective and nothing else. After the last: the end of the sentence.
_JOIN = re.compile(r"^\s*(?:[,;:]\s*(?:(?:and|as|while|but)\s+)?|(?:and|as|while|but)\s+)$", re.IGNORECASE)
_END = re.compile(r"^\s*(?:[.!?]+[\"”’')\]]*)?\s*$")
_RULE = ("a sentence with a fact holds only facts, joined by , ; : or \"and\", \"as\", \"while\", \"but\", "
         "and {{source:N}}: put your own words in a sentence of their own")


def _is_source(seg: dict) -> bool:
    return seg.get("ref", "").replace(" ", "").startswith("{{source:")


def _fact_sentences(segs: list[dict]) -> list[list]:
    """The sentences with a fact (split_sentences)."""
    return [x for x in split_sentences(segs) if any(k == "fact" for k, _ in x)]


def split_sentences(segs: list[dict], keep_sources: bool = False) -> list[list]:
    """The segments sentence by sentence, as pieces: ("fact", seg), ("ref", seg), ("source", seg) or
    ("text", str). Sources are dropped unless `keep_sources`: they may stand anywhere in a fact sentence."""
    out: list[list] = [[]]
    for s in segs:
        if "facts" in s:
            out[-1].append(("fact", s))
        elif "ref" in s:
            if not _is_source(s):
                out[-1].append(("ref", s))
            elif keep_sources:
                out[-1].append(("source", s))
        else:
            text, pos = s["text"], 0
            for m in SENT_END.finditer(text):
                out[-1].append(("text", text[pos:m.end()]))
                out.append([])
                pos = m.end()
            if text[pos:]:
                out[-1].append(("text", text[pos:]))
    return [x for x in out if x and any(k != "text" or v.strip() for k, v in x)]


def frame_problems(segs: list[dict]) -> list[str]:
    """Each sentence with a fact: nothing before the first fact, a connective alone between facts, the end of
    the sentence after the last, and no other reference anywhere in it."""
    out = []
    for sent in _fact_sentences(segs):
        # merge neighbouring text pieces (a dropped source splits them)
        pieces: list = []
        for k, v in sent:
            if k == "text" and pieces and pieces[-1][0] == "text":
                pieces[-1] = ("text", pieces[-1][1] + v)
            else:
                pieces.append((k, v))
        refs = [v["ref"] for k, v in pieces if k == "ref"]
        if refs:
            out.append(f"{', '.join(refs)} in a sentence with a fact: {_RULE}")
            continue
        facts_at = [i for i, (k, _) in enumerate(pieces) if k == "fact"]
        first, last = facts_at[0], facts_at[-1]
        lead = "".join(v for k, v in pieces[:first] if k == "text")
        if lead.strip():
            out.append(f"“{lead.strip()[-40:]} {pieces[first][1]['ref']}”: {_RULE}")
        for a, b in pairwise(facts_at):
            between = "".join(v for k, v in pieces[a + 1:b] if k == "text")
            if not _JOIN.match(between):
                what = "nothing" if not between.strip() else f"“{between.strip()[:40]}”"
                out.append(f"{pieces[b][1]['ref']} follows {pieces[a][1]['ref']} with {what} between: {_RULE}")
        tail = "".join(v for k, v in pieces[last + 1:] if k == "text")
        if not _END.match(tail):
            out.append(f"“{pieces[last][1]['ref']}{tail[:40]}”: {_RULE}")
    return out


_BARE_COMMA = re.compile(r"^\s*,\s*$")
_AND = re.compile(r"^\s*,?\s*and\s+$", re.IGNORECASE)


def comma_splice_problems(segs: list[dict]) -> list[str]:
    """Two facts with only a comma between them, unless the sentence's facts are a list ending in "and"
    ("{{fact:a}}, {{fact:b}} and {{fact:c}}"): each fact is a clause, and a comma alone cannot join two."""
    out = []
    for sent in _fact_sentences(segs):
        joins, cur, seen = [], "", False
        for k, v in sent:
            if k == "fact":
                if seen:
                    joins.append((cur, v["ref"]))
                cur, seen = "", True
            elif k == "text":
                cur += v
        bare = [ref for between, ref in joins if _BARE_COMMA.match(between)]
        if bare and not (joins and _AND.match(joins[-1][0])):
            out.append(f"{bare[0]} follows another fact with only a comma between them (a comma splice): join two "
                       "facts with ; or : or and, while, as, but, or give each a sentence of its own")
    return out


# R2. A sentence beside a fact sentence that leans on it ("So did gold miners.", "Same for Broadcom.",
# "Gold miners too!", "And gold miners.") borrows the fact for something the fact is not about.
_ELLIPTIC_START = re.compile(r"^[\W_]*(?:so|and|nor|neither|same|likewise|ditto|as\s+(?:did|was|were|do|does|is|are))\b",
                             re.IGNORECASE)
_ELLIPTIC_END = re.compile(r"\b(?:too|as\s+well|also|likewise)[\W_]*$", re.IGNORECASE)
VERBS = frozenset("""is are was were be been being am has have had do does did can could will would may might must
shall should said says say made makes make led leads lead held holds hold set sets rose rise rises fell fall falls
took takes take came comes come went goes go saw sees see gave gives give got gets get kept keeps keep left leaves
leave ran runs run showed shows show stands stood stand remains remain seems seem looks look means mean points
suggests reflects explains follows matters trades moves gains drops climbs slips adds stays sent sends cut cuts hit
hits beat beats misses reports announces sold sells bought buys paid pays won wins lost loses grew grows began
begins met meets meet""".split())  # noqa: SIM905 - a word list reads better as text


def _has_verb(plain: str) -> bool:
    for w in re.findall(r"[A-Za-z’']+", plain):
        lw = w.lower()
        if lw in VERBS or (len(lw) > 4 and lw.endswith(("ed", "ing"))):
            return True
    return False


# U1 (the reviewer and the planner, 2026-12-12): the no-verb arm refuses only a short sentence. The arm exists for
# a verbless fragment beside a fact ("Gold miners, again.", 3 words); every no-verb refusal logged before this (3 of
# 3, 10 and 13 words) was a full sentence whose verb is not in VERBS. A longer sentence with no verb found is warned
# about instead (rule no_verb), so the owner sees it and the warnings collect the fragments the bar is later set on.
NO_VERB_MAX_WORDS = 6
_WORD = re.compile(r"[A-Za-z0-9’']+(?:[’'.,%-][A-Za-z0-9’']+)*")


def word_count(plain: str) -> int:
    """Words as a reader counts them: "topic's" is one, "2024-03-31" is one, a lone "." is none."""
    return len(_WORD.findall(plain))


def _beside_fact(segs: list[dict]) -> list[str]:
    """Each sentence with no fact, directly before or after a sentence with one, as plain text (empty ones
    skipped)."""
    sents = split_sentences(segs)
    has = [any(k == "fact" for k, _ in x) for x in sents]
    out = []
    for i, x in enumerate(sents):
        if has[i] or not ((i and has[i - 1]) or (i + 1 < len(sents) and has[i + 1])):
            continue
        plain = "".join(v if k == "text" else v.get("text", "") for k, v in x).strip()
        if plain.strip(" -*•\"“”'’.!?"):
            out.append(plain)
    return out


def elliptical_problems(segs: list[dict]) -> list[str]:
    """Sentences with no fact, directly before or after a sentence with one, that lean on it: they start with
    so/and/nor/neither/same/likewise/ditto/as did/as was, end with too/as well/also/likewise, or have no verb and
    at most NO_VERB_MAX_WORDS words."""
    out = []
    for plain in _beside_fact(segs):
        why = ("starts by leaning on the fact beside it" if _ELLIPTIC_START.match(plain) else
               "ends by leaning on the fact beside it" if _ELLIPTIC_END.search(plain) else
               "has no verb" if not _has_verb(plain) and word_count(plain) <= NO_VERB_MAX_WORDS else None)
        if why:
            out.append(f"“{plain[:80]}” {why}: a sentence beside a fact must say its own thing in full, or the "
                       "fact's clause stands alone")
    return out


def no_verb_warnings(segs: list[dict]) -> list[str]:
    """The sentences beside a fact that the no-verb arm no longer refuses: no verb found, more than
    NO_VERB_MAX_WORDS words, and neither elliptical arm. A warning: the brief still publishes."""
    return [f"“{plain[:80]}” has no verb found ({word_count(plain)} words): check it says its own thing in full"
            for plain in _beside_fact(segs)
            if not _ELLIPTIC_START.match(plain) and not _ELLIPTIC_END.search(plain) and not _has_verb(plain)
            and word_count(plain) > NO_VERB_MAX_WORDS]


def problems(segs: list[dict], pack: dict, names: Names, own: str | None) -> list[tuple[str, str]]:
    """(rule, detail) for each sentence that breaks the rules. `own`: the card whose text this is."""
    cards = {c["id"]: c for c in pack.get("cards", [])}
    out = [("fact_frame", m) for m in frame_problems(segs)] + [("elliptical", m) for m in elliptical_problems(segs)]
    out += [("comma_splice", m) for m in comma_splice_problems(segs)]
    for sent in sentences(segs, pack, cards, names):
        evs = sent["events"]
        fs = [e for e in evs if e[0] == "fact"]
        if not fs:
            continue
        said = sent["plain"].strip()
        whose = {e[1] for e in fs}
        if len(whose) > 1:
            out.append(("mixed_facts", f"one sentence holds {' and '.join(sorted(w or 'the pack' for w in whose))}'s "
                                       f"facts ({', '.join(e[3]['ref'] for e in fs)}): one card's facts per sentence, "
                                       "or the pack's only"))
        owners = frozenset().union(*(e[2] for e in fs))
        if not owners:
            continue
        named = frozenset().union(*(e[1] for e in evs if e[0] == "name"))
        extra = sorted(named - owners)
        if extra:
            out.append(("unowned_name", f"{', '.join(extra)} is named in a sentence whose facts are about "
                                        f"{', '.join(sorted(owners))} (“{said[:80]}”): give "
                                        f"{'it' if len(extra) == 1 else 'them'} a sentence of {'its' if len(extra) == 1 else 'their'} own"))
    return out


def unverified_names(segs: list[dict], pack: dict, names: Names) -> list[str]:
    """Capitalised words, not the first of their sentence and not a known name, in sentences with a fact."""
    cards = {c["id"]: c for c in pack.get("cards", [])}
    out = []
    for sent in sentences(segs, pack, cards, names):
        if not any(e[0] == "fact" for e in sent["events"]):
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
