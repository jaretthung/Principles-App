"""Facts: whole clauses about the data pack, written by code, that the writer places in its prose.

The writer never puts a number in prose, and since this module it does not
choose the words around one either. Where a number belongs it writes a fact:

    {{fact:size-hyg.move}}                    "HYG fell 2.02%"
    {{fact:pack.glance.SPY.move}}             "SPY fell 2.15%"
    {{fact:pack.event.CPI.reaction.SPY.30m}}  "SPY rose 0.40% from the close before ... to 30 minutes after it"
    {{fact:pack.verdict}}                     "29 checks flagged, against about 5 expected by chance"

A card's facts are `<card id>.<name>`; the pack's are `pack.<name>`, with a
row's key (a ticker, an event_key) in the name where a section has rows. A
fact takes no format. Code chooses every direction word from the sign
(fell/rose, above/below, beat/lagged, lift/lower), and every window or
history length from the pack, never from a constant here. Each fact lists
every path it read, with the value and the format used, so the reading view
can show where each number came from.

A fact whose required path is missing or null does not exist that day:
`available(pack)` leaves it out, and using it is an error that names the
fact and the path (`resolve`). The writer's instructions list the available
facts already rendered (writer.py), so it can only pick from what is true.

The validator (validate.py, attribution.py) then checks how facts are placed:
a sentence with a fact holds only facts, joined by , ; : or by "and", "as",
"while", "but", and {{source:N}}; one sentence holds one card's facts, or pack facts only; and a
card's what_happened carries its kind's lead fact (LEAD).
"""

from __future__ import annotations

import math
import re
from collections.abc import Callable
from dataclasses import dataclass, field
from datetime import date
from typing import Any

import pandas as pd

from .. import clock, display
from .refs import FORMATS, MINUS, RefError, _date, _num, _pct

FACT_REF = re.compile(r"^fact:(?P<name>\S+)$")

# The lead fact of each kind of card: a card's what_happened must contain it.
LEAD = {"size": "move", "volume": "volume", "own_way": "gap", "broken_pair": "moves", "streak_run": "run",
        "streak_200d": "distance", "fear_gauge": "move", "under_surface": "measure",
        # Until their own facts exist, these kinds lead with rarity: news_spike's wait for its pack fields,
        # data_surprise's for a cited consensus (the pack carries no source for `expected` yet).
        "news_spike": "rarity", "data_surprise": "rarity"}
# A kind whose lead has no fact on a card (a measure that rounds to zero, a tie, a stored pack without the new
# fields) leads with its rarity instead.
FALLBACK_LEAD = "rarity"
# Kinds with their own measure facts; any other kind may be market-wide, with its display as the subject.
OWN_FACTS = {"size", "volume", "own_way", "broken_pair", "streak_run", "streak_200d", "fear_gauge"}

# The checks by name, as a reader says them ("18 of the 106 one-day move checks flagged").
CHECK_NAMES = {"size": "one-day move", "volume": "volume", "own_way": "went-its-own-way",
               "broken_pair": "broken-relationship", "fear_gauge": "fear-gauge", "streak": "streak",
               "under_surface": "under-the-surface", "news_spike": "news-spike", "data_surprise": "data-surprise"}

# The period each release reports on, for "against 0.2% the month before". A release not listed is
# "previously".
PERIOD = {"CPI": "month", "PPI": "month", "PCE": "month", "JOBS": "month", "RETAIL_SALES": "month", "JOLTS": "month",
          "INDUSTRIAL_PRODUCTION": "month", "HOUSING_STARTS": "month", "UMICH_SENTIMENT": "month", "GDP": "quarter",
          "JOBLESS_CLAIMS": "week", "EARNINGS": "quarter"}
SPLIT_TOLERANCE = 0.00005   # the parts of a split must add to the return within half of 0.01 percentage points


class NoFact(Exception):
    """The fact does not exist today: a path it needs is missing or null, or it says nothing (no move to split)."""

    def __init__(self, reason: str):
        super().__init__(reason)
        self.reason = reason


@dataclass
class Fact:
    name: str
    text: str
    facts: list[dict]            # every path read: {path, value, format}
    card_id: str | None          # the card it is about; None for a pack fact
    owners: frozenset[str]       # the instruments its numbers belong to (empty for a count of checks)
    subject: str | None = None   # the instrument the clause is about, as it names it ("TXN", "the VIX")
    gates: list[str] = field(default_factory=list)   # paths checked for presence only, never stated (Reader.gate)

    def segment(self, ref: str) -> dict:
        return {"text": self.text, "ref": ref, "facts": self.facts}


# ------------------------------------------------------------------ second mention (decided by code)
LONG_LINK = "what its usual link to"


def shorten(text: str, subject: str, link_seen: bool = False, mid_sentence: bool = False) -> str:
    """The clause as written on a second mention of its subject in a paragraph, when that subject is the last
    instrument named: "TXN's usual daily swing" -> "its usual daily swing", "a move this large in TXN came" ->
    "a move this large came", and (once the long phrase has been read) "XLV's rise beyond what its usual link
    to SPY implied" -> "the gap". Inside a sentence (after "and", "while" ...), a clause that starts with its
    subject starts with "it": "XLU beat SPY" -> "it beat SPY"; a sentence still starts with the name. The numbers and direction words are unchanged."""
    s = re.escape(subject)
    if link_seen:
        text = re.sub(rf"{s}'s (?:rise|fall|move) beyond what its usual link to \S+ implied", "the gap", text)
    # A rarity clause's subject: "in TXN", "between XLV and what its usual link to SPY implied", "between A and B".
    text = re.sub(rf" (?:in|between) {s}(?: and what its usual link to \S+ implied| and its \S+ average)? "
                  r"(?=came on only|had no match)",
                  " ", text, count=1)
    text = re.sub(rf"(^|\b(?:of|by) ){s}'s ", r"\1its ", text, count=1)
    if mid_sentence:
        text = re.sub(rf"^{s} (?=[a-z])", "it ", text, count=1)
    return text


class Reader:
    """Reads values for one fact and records each one it read. A missing or null value raises NoFact."""

    def __init__(self, used: list[dict] | None = None):
        self.used = used if used is not None else []
        self.gates: list[str] = []

    def gate(self, obj: Any, base: str, path: str) -> None:
        """A presence gate: NoFact, as get, when the number is missing; else nothing is recorded as read, because
        its value is never what the fact states. The path is kept in `gates`, which tests check by fact name."""
        v = obj
        for k in path.split("."):
            if not isinstance(v, dict) or v.get(k) is None:
                raise NoFact(f"{base}.{path} is missing")
            v = v[k]
        if isinstance(v, bool) or not isinstance(v, (int, float)) or not math.isfinite(v):
            raise NoFact(f"{base}.{path} is not a number ({v!r})")
        self.gates.append(f"{base}.{path}")

    def get(self, obj: Any, base: str, path: str, fmt: str, number: bool = True) -> Any:
        v = obj
        for k in path.split("."):
            if not isinstance(v, dict) or v.get(k) is None:
                raise NoFact(f"{base}.{path} is missing")
            v = v[k]
        if number and (isinstance(v, bool) or not isinstance(v, (int, float)) or not math.isfinite(v)):
            raise NoFact(f"{base}.{path} is not a number ({v!r})")
        if isinstance(v, float) and number:
            v = float(v)
        self.used.append({"path": f"{base}.{path}", "value": v, "format": fmt})
        return v


# ------------------------------------------------------------------ wording, from the sign
def _zero(x: float, nd: int = 2) -> bool:
    """Rounds to zero at the shown precision (nd decimals of a percent)."""
    return round(abs(x) * 100, nd) == 0


def _p(x: float, nd: int = 2) -> str:
    """A magnitude in percent: 0.0202 -> 2.02%."""
    return _pct(x, nd, False)


def _pp(x: float) -> str:
    """A magnitude in percentage points, from a fraction: 0.0712 -> 7.12."""
    return f"{abs(x) * 100:,.2f}"


def _move(x: float, nd: int = 2) -> str:
    return "was unchanged" if _zero(x, nd) else ("rose " if x > 0 else "fell ") + _p(x, nd)


def _noun(x: float) -> str:
    return "move" if _zero(x) else ("rise" if x > 0 else "fall")


def _year(v: Any) -> str:
    return str(date.fromisoformat(str(v)[:10]).year)


def _series(xs: list[str], serial: bool = False) -> str:
    """"a", "a and b", "a, b and c" ("a, b, and c" when `serial`: clauses, where "1.63 and 2.96" would misread)."""
    if len(xs) == 1:
        return xs[0]
    return ", ".join(xs[:-1]) + ("," if serial and len(xs) > 2 else "") + " and " + xs[-1]


def _count(n: int, one: str, many: str) -> str:
    return f"{n:,} {one if n == 1 else many}"


# The fear_gauge rarity on a day its VIX change covers more than one session: the history it is ranked in is mostly
# one-session changes, and SPY's move, the other side of the fit, is one session (the planner, 2026-12-03).
VIX_RARITY_TAIL = (", measured against a history of mostly one-session changes; this VIX change covers {n} sessions, "
                   "SPY's move only the latest one")


def _rarity(r: Reader, obj: dict, base: str, n_path: str, k_path: str, since_path: str, what: str,
            days: str = "the past {n} trading days") -> str:
    n = int(r.get(obj, base, n_path, "int"))
    k = int(r.get(obj, base, k_path, "int"))
    since = _year(r.get(obj, base, since_path, "year", number=False))
    if n <= 0:
        raise NoFact(f"{base}.{n_path} is 0: no history to compare with")
    span = days.format(n=f"{n:,}")
    if k == 0:
        return f"{what} had no match in {span}, since {since}"
    return f"{what} came on only {k:,} of {span}, since {since}"


# ------------------------------------------------------------------ cards
def card_kind(card: dict) -> str:
    chk = card.get("check")
    if chk == "streak":
        det = (card.get("lead") or {}).get("detail") or {}
        return "streak_200d" if det.get("measure", "").startswith("distance") else "streak_run"
    return chk or ""


def _subject(card: dict) -> tuple[str, frozenset[str]]:
    det = (card.get("lead") or {}).get("detail") or {}
    if card.get("check") == "broken_pair":
        a, b = det.get("a"), det.get("b")
        if not (isinstance(a, str) and isinstance(b, str)):
            raise NoFact("the pair's members (lead.detail.a, lead.detail.b) are missing")
        return f"{a} and {b}", frozenset({a, b})
    t = card.get("ticker")
    if card.get("check") == "fear_gauge" or t == "VIX":
        return "the VIX", frozenset({"VIX"})      # the VIX reads as a name, not a ticker
    if not isinstance(t, str):
        d = card.get("display")
        if card_kind(card) not in OWN_FACTS and isinstance(d, str):
            return d, frozenset({d})             # a market-wide card (breadth, sector spread): its display
        raise NoFact("the card has no ticker")
    return t, frozenset({t})


def _card_builders(card: dict, pack: dict) -> dict[str, Callable[[Reader], tuple[str, frozenset[str]]]]:
    """name -> builder(reader) -> (text, owners). Every fact this kind of card can have; some may not exist."""
    cid = card["id"]
    base = f"pack.cards[id={cid}]"
    kind = card_kind(card)
    L = "lead.detail"
    out: dict[str, Callable] = {}

    def subj():
        return _subject(card)

    def rarity_of(what: Callable[[Reader], str], days: str = "the past {n} trading days"):
        def b(r):
            _, own = subj()
            return _rarity(r, card, base, "lead.n_history", "lead.n_as_extreme", f"{L}.history_since",
                           what(r), days), own
        return b

    def timing_ok(r):
        status = r.get(card, base, "timing.status", "text", number=False)
        if status != "ok":
            raise NoFact(f"{base}.timing.status is {status!r}, not 'ok'")

    def timed_noun(r, s):
        mv = r.get(card, base, "timing.move", "dir")
        n = _noun(mv)
        if kind == "own_way":
            drv = r.get(card, base, f"{L}.driver", "text", number=False)
            return f"{s}'s {n} beyond what its usual link to {drv} implied"
        if kind.startswith("streak"):
            return f"{s}'s {n} today"
        return f"{s}'s {n}"

    def timing(r):
        s, own = subj()
        timing_ok(r)
        noun = timed_noun(r, s)
        p50 = r.get(card, base, "timing.reached.p50", "time", number=False)
        if p50 == "overnight":
            return f"half of {noun} was already in place at the open", own
        return f"half of {noun} was in place by {FORMATS['time'](p50, 'time')}", own

    def open_share(r):
        s, own = subj()
        timing_ok(r)
        noun = timed_noun(r, s)
        sh = r.get(card, base, "timing.shares.overnight", "portion")
        pc = f"{abs(sh) * 100:,.0f}%"
        if round(abs(sh) * 100) == 0:
            return f"none of {noun} came before the open", own
        if sh > 0:
            return f"{pc} of {noun} came before the open", own
        return f"before the open, {s} moved the other way, by {pc} of {noun}", own

    def split(r):
        s, own = subj()
        tot = r.get(card, base, "split.return", "abs_pct")
        m = r.get(card, base, "split.market", "abs_pp")
        sec = r.get(card, base, "split.sector", "abs_pp")
        left = r.get(card, base, "split.leftover", "abs_pp")
        if abs(m + sec + left - tot) > SPLIT_TOLERANCE:
            raise RefError(f"fact {cid}.split: the parts ({m:+.4%}, {sec:+.4%}, {left:+.4%}) do not add to the "
                           f"return ({tot:+.4%}); the split is wrong and cannot be stated")
        if _zero(tot):
            raise NoFact(f"{base}.split.return rounds to zero: no move to split")
        noun = _noun(tot)
        whos = [("the market", m)]
        fund = (card.get("split") or {}).get("sector_fund")
        if fund is not None or not _zero(sec):
            fund = r.get(card, base, "split.sector_fund", "text", number=False)
            whos.append((f"its sector fund {fund}", sec))
        whos.append((None, left))                     # None: the part specific to the instrument
        # The parts that went the same way as the move, in one list that says "points" once; then the rest.
        same = [(w, x) for w, x in whos if not _zero(x) and (x > 0) == (tot > 0)]
        rest = [(w, x) for w, x in whos if (w, x) not in same]
        said = []
        for i, (w, x) in enumerate(same):
            if w is None:
                said.append(f"{_pp(x)} points were specific to {s}" if not i else f"{_pp(x)} were specific to {s}")
            else:
                said.append(f"{w} accounted for {_pp(x)} points" if not i else f"{w} for {_pp(x)}")
        other = []
        for w, x in rest:
            if _zero(x):
                other.append(f"none was specific to {s}" if w is None else f"{w} accounted for none of it")
            else:
                other.append(f"{_pp(x)} points specific to {s} went the other way" if w is None
                             else f"{w} pushed {_pp(x)} points the other way")
        text = f"of {s}'s {_p(tot)} {noun}, " + _series(said, serial=True)
        if other:
            text += ", while " + _series(other, serial=True)
        return text, own

    def today(r):
        s, own = subj()
        return f"{s} {_move(r.get(card, base, 'split.return', 'move'))} today", own

    def group(r):
        s, own = subj()
        members = card.get("members")
        if not isinstance(members, list) or len(members) < 2:
            raise NoFact(f"{base}.members has fewer than 2 entries: the card was flagged alone")
        r.used.append({"path": f"{base}.members", "value": len(members), "format": "count"})
        return f"{s} was one of {len(members):,} instruments flagged together", own

    if kind == "size":
        def move(r):
            s, own = subj()
            return f"{s} {_move(r.get(card, base, f'{L}.return', 'move'))}", own

        def typical(r):
            s, own = subj()
            return f"{s}'s usual daily swing is about {_p(r.get(card, base, f'{L}.typical', 'abs_pct'))}", own

        def multiple(r):
            # The flag's own number: z = (return - median of the prior returns) / typical, so the multiple is
            # measured from the median day, not from zero. The noun comes from the return; a z on the other
            # side of the median from the return (only on tiny moves) would read wrongly, so it is no fact.
            s, own = subj()
            ret = r.get(card, base, f"{L}.return", "dir")
            z = r.get(card, base, "lead.z", "num1")
            if _zero(ret):
                raise NoFact(f"{base}.{L}.return rounds to zero: no move to compare")
            if round(abs(z), 1) == 0 or (z > 0) != (ret > 0):
                raise NoFact(f"{base}.lead.z is zero or on the other side of the median from the return")
            r.used[-1] = {**r.used[-1], "value": abs(z)}
            return f"{s}'s {_noun(ret)} was {_num(abs(z), 1)} usual daily swings from its median day", own

        out.update(move=move, typical=typical, multiple=multiple,
                   rarity=rarity_of(lambda r: f"a move this large in {subj()[0]}"))
        out.update(split=split, timing=timing, open_share=open_share)
    elif kind == "volume":
        def volume(r):
            s, own = subj()
            x = r.get(card, base, f"{L}.ratio_to_20d", "num1")
            w = int(r.get(card, base, f"{L}.avg_days", "int"))
            return f"trading in {s} was {_num(x, 1)} times its {w}-day average", own

        out.update(volume=volume, rarity=rarity_of(lambda r: f"trading this heavy in {subj()[0]}"))
    elif kind == "own_way":
        def drv(r):
            return r.get(card, base, f"{L}.driver", "text", number=False)

        def move(r):
            s, own = subj()
            return f"{s} {_move(r.get(card, base, f'{L}.actual', 'move'))}", own

        def expected(r):
            s, own = subj()
            d = drv(r)
            x = r.get(card, base, f"{L}.expected", "abs_pct")
            if _zero(x):
                return f"{s}'s usual link to {d} pointed to no change", own | {d}
            return f"{s}'s usual link to {d} pointed to a {_p(x)} {_noun(x)}", own | {d}

        def gap(r):
            s, own = subj()
            d = drv(r)
            x = r.get(card, base, f"{L}.residual", "abs_pp")
            if _zero(x):
                return f"{s} finished in line with what its usual link to {d} implied", own | {d}
            side = "above" if x > 0 else "below"
            return f"{s} finished {_pp(x)} percentage points {side} what its usual link to {d} implied", own | {d}

        def driver_move(r):
            d = drv(r)
            for section in ("glance", "sector_table", "movers_by_rarity"):
                rows = [x for x in pack.get(section) or [] if isinstance(x, dict) and x.get("ticker") == d]
                if len(rows) == 1:
                    ret = r.get(rows[0], f"pack.{section}[ticker={d}]", "return", "move")
                    return f"{d} {_move(ret)}", frozenset({d})
            raise NoFact(f"{d}, the driver, is in none of glance, sector_table and movers_by_rarity")

        out.update(move=move, expected=expected, gap=gap, driver_move=driver_move,
                   rarity=rarity_of(lambda r: f"a gap this large between {subj()[0]} and what its usual link to "
                                                    f"{drv(r)} implied"),
                   timing=timing, open_share=open_share)
    elif kind == "broken_pair":
        def names(r):
            return (r.get(card, base, f"{L}.a", "text", number=False), r.get(card, base, f"{L}.b", "text", number=False))

        def moves(r):
            a, b = names(r)
            ra = r.get(card, base, f"{L}.return_a", "move")
            rb = r.get(card, base, f"{L}.return_b", "move")
            return f"{a} {_move(ra)} and {b} {_move(rb)}", frozenset({a, b})

        def usual(r):
            a, b = names(r)
            rho = r.get(card, base, f"{L}.rho_60d", "num2")
            w = int(r.get(card, base, f"{L}.corr_days", "int"))
            if round(rho, 2) == 0:
                return f"{a} and {b} had no correlation over the {w} sessions before today", frozenset({a, b})
            how = "move together" if rho > 0 else "move in opposite directions"
            return (f"{a} and {b} usually {how}, with a correlation of {_num(rho, 2)} over the {w} sessions "
                    f"before today"), frozenset({a, b})

        out.update(moves=moves, usual=usual,
                   rarity=rarity_of(lambda r: "a break this large between {} and {}".format(*names(r)),
                                    days="the {n} earlier days on which they had a steady relationship to break"))
    elif kind == "streak_run":
        def run(r):
            s, own = subj()
            n = int(r.get(card, base, f"{L}.run", "abs_int"))
            if n == 0:
                return f"{s} was unchanged today, so it is on no run", own
            return f"{s} {'rose' if n > 0 else 'fell'} for {_count(abs(n), 'trading day', 'trading days')} in a row", own

        def ended(r):
            s, own = subj()
            e = int(r.get(card, base, f"{L}.ended_run", "int"))
            if e == 0:
                raise NoFact(f"{base}.{L}.ended_run is 0: no run ended today")
            n = int(r.get(card, base, f"{L}.run", "dir"))
            way = "" if n == 0 else (" down" if n > 0 else " up")
            return f"{s}'s run of {e:,}{way} {'day' if e == 1 else 'days'} ended today", own

        out.update(run=run, ended=ended, today=today, split=split, timing=timing, open_share=open_share,
                   rarity=rarity_of(lambda r: f"a run this long in {subj()[0]}"))
    elif kind == "streak_200d":
        def distance(r):
            s, own = subj()
            x = r.get(card, base, f"{L}.distance", "abs_pct")
            w = int(r.get(card, base, f"{L}.ma_days", "int"))
            if _zero(x):
                return f"{s} closed at its {w}-day average", own
            return f"{s} closed {_p(x)} {'above' if x > 0 else 'below'} its {w}-day average", own

        def what(r):
            w = int(r.get(card, base, f"{L}.ma_days", "int"))
            return f"a distance this large between {subj()[0]} and its {w}-day average"

        out.update(distance=distance, today=today, split=split, rarity=rarity_of(what))
    elif kind == "fear_gauge":
        def spans(r) -> int | None:
            # A VIX change over more than one session (pipeline._card, page-only `spans`): read through the Reader,
            # so the count has a recorded source like every number in a fact. None on every other day.
            n = card.get("spans")
            if isinstance(n, int) and not isinstance(n, bool) and n > 1:
                return int(r.get(card, base, "spans", "int"))
            return None

        def move(r):
            chg = r.get(card, base, f"{L}.vix_change_pct", "move1")
            lvl = r.get(card, base, f"{L}.vix", "num2")
            over = display.over_sessions(spans(r))
            if _zero(chg, 1):
                return f"the VIX was unchanged at {_num(lvl, 2)}{over}", frozenset({"VIX"})
            return f"the VIX {_move(chg, 1)} to {_num(lvl, 2)}{over}", frozenset({"VIX"})

        def expected(r):
            spy = r.get(card, base, f"{L}.spy_return", "abs_pct")
            x = r.get(card, base, f"{L}.expected_change_pct", "abs_pct1")
            lead = "an unchanged SPY" if _zero(spy) else f"SPY's {_p(spy)} {_noun(spy)}"
            if _zero(x, 1):
                return f"{lead} would usually leave the VIX about unchanged", frozenset({"SPY", "VIX"})
            verb = "lift" if x > 0 else "lower"
            return f"{lead} would usually {verb} the VIX by about {_p(x, 1)}", frozenset({"SPY", "VIX"})

        plain_rarity = rarity_of(lambda r: "a VIX move this far from what SPY's move implied")

        def rarity(r):
            text, own = plain_rarity(r)
            n = spans(r)
            return (text if n is None else text + VIX_RARITY_TAIL.format(n=f"{n:,}")), own

        out.update(move=move, expected=expected, rarity=rarity)
    elif kind == "under_surface":
        out.update(_under_surface(card, pack, base, subj))
        out["rarity"] = rarity_of(lambda r: f"a reading this extreme in {subj()[0]}")
    else:
        # A release's history counts its past releases and a topic's its days with coverage, not trading days.
        days = {"data_surprise": "the {n} earlier releases on record",
                "news_spike": "the {n} earlier days with news coverage on record"}.get(kind,
                                                                                    "the past {n} trading days")
        out["rarity"] = rarity_of(lambda r: f"a reading this extreme in {subj()[0]}", days=days)
    out["group"] = group
    return out


def _under_surface(card: dict, pack: dict, base: str, subj: Callable) -> dict[str, Callable]:
    """The facts of an under-the-surface card (asked only when SPY was calm): `calm` on every subject, then the
    subject's own. Each says what it measures, and has no fact when its number rounds to zero, a fund it names
    has no row in the pack, or the best or worst sector is a tie."""
    L = "lead.detail"
    part = str(card.get("subject") or "").partition(":")[2]
    out: dict[str, Callable] = {}

    def calm(r):
        # As size.multiple: z is measured from the median day on the usual daily swing.
        ret = r.get(card, base, f"{L}.spy_return", "dir")
        z = r.get(card, base, f"{L}.spy_z", "num1")
        if _zero(ret):
            raise NoFact(f"{base}.{L}.spy_return rounds to zero: no move to compare")
        if round(abs(z), 1) == 0 or (z > 0) != (ret > 0):
            raise NoFact(f"{base}.{L}.spy_z is zero or on the other side of the median from the return")
        r.used[-1] = {**r.used[-1], "value": abs(z)}
        return f"SPY {_move(ret)}, {_num(abs(z), 1)} usual daily swings from its median day", frozenset({"SPY"})

    out["calm"] = calm
    if part == "breadth":
        def shown(r):
            """The share, the expected share and the gap as shown, in percent: whole numbers when the shown
            gap is the shown share minus the shown expected share, else one decimal on all three."""
            m = r.get(card, base, f"{L}.share_up", "portion")
            e = r.get(card, base, f"{L}.expected_share_up", "portion")
            g = r.get(card, base, "lead.value", "num1")
            if not (0 <= e <= 1):
                raise NoFact(f"{base}.{L}.expected_share_up ({e}) is not a share")
            nd = 0 if f"{g * 100:.0f}" == f"{float(f'{m * 100:.0f}') - float(f'{e * 100:.0f}'):.0f}" else 1
            dm, de = f"{m * 100:.{nd}f}", f"{e * 100:.{nd}f}"
            return dm, de, f"{abs(float(dm) - float(de)):.{nd}f}", float(dm) - float(de), nd

        def measure(r):
            _, own = subj()
            dm = shown(r)[0]
            n = int(r.get(card, base, f"{L}.n_stocks", "int"))
            return f"{dm}% of the {n:,} stocks checked rose", own

        def expected(r):
            _, own = subj()
            de = shown(r)[1]
            ret = r.get(card, base, f"{L}.spy_return", "dir")
            lead = "an unchanged SPY" if _zero(ret) else f"SPY's {_p(ret)} {_noun(ret)}"
            return f"{lead} usually comes with about {de}% of the stocks checked rising", own | {"SPY"}

        def gap(r):
            _, own = subj()
            _, _, dg, signed, _ = shown(r)
            if float(dg) == 0:
                raise NoFact(f"{base}.lead.value rounds to zero")
            side = "above" if signed > 0 else "below"
            return (f"the share of stocks rising was {dg} percentage points {side} what SPY's move usually implies",
                    own | {"SPY"})

        out.update(measure=measure, expected=expected, gap=gap)
    elif part == "equal_weight_gap":
        def measure(r):
            x = r.get(card, base, f"{L}.gap", "abovebelow_pct")
            if _zero(x):
                raise NoFact(f"{base}.{L}.gap rounds to zero")
            return f"RSP {'beat' if x > 0 else 'lagged'} SPY by {_pp(x)} percentage points", frozenset({"RSP", "SPY"})

        out["measure"] = measure
    elif part == "sector_spread":
        def measure(r):
            x = r.get(card, base, f"{L}.spread", "num2")
            best = r.get(card, base, f"{L}.best", "text", number=False)
            worst = r.get(card, base, f"{L}.worst", "text", number=False)
            rows = _rows(pack, "sector_table")
            if best not in rows or worst not in rows:
                raise NoFact(f"{best if best not in rows else worst} has no row in pack.sector_table")
            rets = {t: row.get("return") for t, (row, _) in rows.items()}
            if any(not isinstance(v, (int, float)) for v in (rets[best], rets[worst])):
                raise NoFact("the best or worst sector fund has no return in pack.sector_table")
            for t, (row, path) in ((best, rows[best]), (worst, rows[worst])):
                r.used.append({"path": f"{path}.return", "value": row["return"], "format": "pct"})
            shown = {t: f"{v * 100:.2f}" for t, v in rets.items() if isinstance(v, (int, float))}
            if [t for t, v in shown.items() if v == shown[best]] != [best] or \
                    [t for t, v in shown.items() if v == shown[worst]] != [worst]:
                raise NoFact("a tie for the best or the worst sector fund")
            if _zero(x):
                raise NoFact(f"{base}.{L}.spread rounds to zero")
            return (f"the best sector fund, {best}, finished {_pp(x)} percentage points ahead of the worst, {worst}",
                    frozenset({best, worst}))

        out["measure"] = measure
    return out


# ------------------------------------------------------------------ the pack
def _rows(pack: dict, section: str) -> dict[str, tuple[dict, str]]:
    """A ranked list's rows by ticker, with the path of each; a ticker on two rows is left out (ambiguous)."""
    rows = [x for x in pack.get(section) or [] if isinstance(x, dict) and isinstance(x.get("ticker"), str)]
    seen: dict[str, int] = {}
    for x in rows:
        seen[x["ticker"]] = seen.get(x["ticker"], 0) + 1
    return {x["ticker"]: (x, f"pack.{section}[ticker={x['ticker']}]") for x in rows if seen[x["ticker"]] == 1}


def _events(pack: dict) -> dict[str, tuple[dict, str]]:
    """Today's and the prior session's events by event_key (today's first)."""
    out: dict[str, tuple[dict, str]] = {}
    for section in ("events_today", "events_prior"):
        for i, e in enumerate(pack.get(section) or []):
            k = e.get("event_key") if isinstance(e, dict) else None
            if isinstance(k, str) and k not in out:
                out[k] = (e, f"pack.{section}[{i}]")
    return out


# A next event our data lists with no time: what we hold, and no more (not "not yet announced", and never
# "before the open", "after the close" or "during the session"). The same words as the page's "Time not given".
UNTIMED = "(time not given)"


def _clock_time(day: Any, t: Any) -> str:
    """'08:30' on a day -> "8:30 a.m. ET"; bmo/amc in words."""
    s = str(t).strip().lower()
    if s in ("bmo", "before open", "pre"):
        return "before the open"
    if s in ("amc", "after close", "post"):
        return "after the close"
    ts = pd.Timestamp(f"{str(day)[:10]} {s}").tz_localize(clock.EASTERN)
    return FORMATS["time"](ts.isoformat(), "time")


def _value(x: float, unit: Any) -> str:
    u = str(unit or "").strip()
    v = _num(x, 2)
    if u.lower() in ("%", "percent"):
        return f"{v}%"
    return f"{v} {u}" if u else v


def _pack_builders(pack: dict) -> dict[str, Callable[[Reader], tuple[str, frozenset[str]]]]:
    out: dict[str, Callable] = {}
    ch = pack.get("chance")
    none: frozenset[str] = frozenset()

    def verdict(r):
        f = int(r.get(pack, "pack", "chance.flags", "int"))
        e = r.get(pack, "pack", "chance.expected", "about")
        return f"{_count(f, 'check', 'checks')} flagged, against {FORMATS['about'](e, 'about')} expected by chance", none

    def tests(r):
        return f"{_count(int(r.get(pack, 'pack', 'chance.tests', 'int')), 'check', 'checks')} ran", none

    out["pack.verdict"] = verdict
    out["pack.tests"] = tests
    for chk in ((ch or {}).get("by_check") or {}):
        def by_check(r, chk=chk):
            b = f"chance.by_check.{chk}"
            f = int(r.get(pack, "pack", f"{b}.flags", "int"))
            n = int(r.get(pack, "pack", f"{b}.tests", "int"))
            e = r.get(pack, "pack", f"{b}.expected", "about")
            return (f"{f:,} of the {_count(n, CHECK_NAMES.get(chk, chk) + ' check', CHECK_NAMES.get(chk, chk) + ' checks')} "
                    f"flagged, against {FORMATS['about'](e, 'about')} expected"), none
        out[f"pack.by_check.{chk}"] = by_check

    def move_of(row, base, t):
        return lambda r: (f"{t} {_move(r.get(row, base, 'return', 'move'))}", frozenset({t}))

    def rarity_row(row, base, t):
        return lambda r: (_rarity(r, row, base, "n_history", "n_as_extreme", "history_since",
                                  f"a move this large in {t}"), frozenset({t}))

    for t, (row, base) in _rows(pack, "glance").items():
        out[f"pack.glance.{t}.move"] = move_of(row, base, t)
        out[f"pack.glance.{t}.rarity"] = rarity_row(row, base, t)
    for t, (row, base) in _rows(pack, "movers_by_rarity").items():
        out[f"pack.mover.{t}.move"] = move_of(row, base, t)
        out[f"pack.mover.{t}.rarity"] = rarity_row(row, base, t)
    for t, (row, base) in _rows(pack, "sector_table").items():
        def sec_move(r, row=row, base=base, t=t):
            name = r.get(row, base, "sector", "text", number=False)
            return f"the {name} fund {t} {_move(r.get(row, base, 'return', 'move'))}", frozenset({t})

        def vs_spy(r, row=row, base=base, t=t):
            x = r.get(row, base, "vs_spy", "abs_pp")
            if _zero(x):
                return f"{t} matched SPY", frozenset({t, "SPY"}), t
            return (f"{t} {'beat' if x > 0 else 'lagged'} SPY by {_pp(x)} percentage points", frozenset({t, "SPY"}),
                    t)
        out[f"pack.sector.{t}.move"] = sec_move
        out[f"pack.sector.{t}.vs_spy"] = vs_spy
    for t, (row, base) in _rows(pack, "index_drivers").items():
        def driver(r, row=row, base=base, t=t):
            ret = r.get(row, base, "return", "move")
            w = r.get(row, base, "weight", "share")
            c = r.get(row, base, "contribution", "abs_pp")
            if _zero(c):
                eff = "made no difference to the S&P 500"
            elif c > 0:
                eff = f"added {_pp(c)} percentage points to the S&P 500"
            else:
                eff = f"took {_pp(c)} percentage points off the S&P 500"
            return f"{t} {_move(ret)} and, at {FORMATS['share'](w, 'share')} of the index, {eff}", frozenset({t})
        out[f"pack.index_driver.{t}"] = driver
    for t, (row, base) in _rows(pack, "edges").items():
        def edge(r, row=row, base=base, t=t):
            return f"{t} closed at a {r.get(row, base, 'edge', 'text', number=False)}", frozenset({t})
        out[f"pack.edge.{t}"] = edge

    mg = pack.get("macro_glance")
    if isinstance(mg, dict):
        def vix(r):
            lvl = r.get(pack, "pack", "macro_glance.vix", "num2")
            chg = r.get(pack, "pack", "macro_glance.vix_change", "num2")
            # A change over more than one session (a VIX close missing in between): the glance VIX row's count, read
            # through the Reader, on such a day only, card or no card (the planner, 2026-12-03).
            row = display.glance_row(pack, "VIX")
            over = display.over_sessions(int(r.get(row, "pack.display.glance.VIX", "spans", "int"))) if row else ""
            if round(chg, 2) == 0:
                return f"the VIX closed at {_num(lvl, 2)}, unchanged{over}", frozenset({"VIX"})
            return (f"the VIX closed at {_num(lvl, 2)}, {'up' if chg > 0 else 'down'} {abs(chg):,.2f} points"
                    f"{over}"), frozenset({"VIX"})
        out["pack.macro.vix"] = vix
        for k in sorted({"y2", "y10", "y30"} | {x for x in mg if re.fullmatch(r"y\d+", x)}, key=lambda x: int(x[1:])):
            def yld(r, k=k):
                lvl = r.get(pack, "pack", f"macro_glance.{k}", "yield")
                bp = r.get(pack, "pack", f"macro_glance.{k}_change_bp", "abs_bp")
                ch_ = "unchanged" if round(bp) == 0 else f"{'up' if bp > 0 else 'down'} {abs(bp):,.0f} bp"
                asof = mg.get(f"{k}_as_of")
                stale = asof is not None and str(asof)[:10] != str(pack.get("date"))[:10]
                # How many sessions the change covers (display.yield_count), read through the Reader only when the
                # sentence uses it: a count over 1, or a stale value's "that session" (the planner, 2026-12-03).
                src = display.yield_count(pack, k)
                n = display.raw_count(src)
                if n is not None and (n > 1 or stale):
                    n = int(r.get(*src, "int"))
                over = display.over_sessions(n)
                if not stale:
                    return f"the {k[1:]}-year Treasury yield ended at {_num(lvl, 2)}%, {ch_}{over}", frozenset()
                # Not the day's own value: the sentence names its day and pins the change to it, never to the day.
                on = _date(r.get(pack, "pack", f"macro_glance.{k}_as_of", "date", number=False))
                tail = over or (" that session" if n == 1 else " from the previous stored value")
                return f"the {k[1:]}-year Treasury yield ended at {_num(lvl, 2)}% on {on}, {ch_}{tail}", frozenset()
            out[f"pack.macro.{k}"] = yld

    feats = pack.get("features")
    if isinstance(feats, dict):
        # Fact names are fixed; the window each states comes from the feature's own key (spy_ret_5d: 5 sessions).
        for name, key in (("spy_5d", "spy_ret_5d"), ("spy_20d", "spy_ret_20d")):
            def spy_n(r, key=key):
                n = int(re.search(r"(\d+)d$", key).group(1))
                x = r.get(pack, "pack", f"features.{key}", "move")
                return f"SPY {_move(x)} over the past {_count(n, 'session', 'sessions')}", frozenset({"SPY"})
            out[f"pack.features.{name}"] = spy_n

        def spy_dist(r, key="spy_dist_200d"):
            n = int(re.search(r"(\d+)d$", key).group(1))
            x = r.get(pack, "pack", f"features.{key}", "abs_pct")
            if _zero(x):
                return f"SPY closed at its {n}-day average", frozenset({"SPY"})
            return f"SPY closed {_p(x)} {'above' if x > 0 else 'below'} its {n}-day average", frozenset({"SPY"})
        out["pack.features.spy_200d"] = spy_dist

        def curve(r, key="curve_2s10s"):
            lo, hi = re.match(r"curve_(\d+)s(\d+)s$", key).groups()
            # features carry each leg forward up to 3 sessions: the spread is the day's own only when both legs were
            # stored on the day (macro_glance's as-of dates). Both on one earlier day: that day's spread, named. On
            # different days: a spread no single day had, never stated (the planner, 2026-12-03).
            mgd = mg if isinstance(mg, dict) else {}
            day, hi_on = mgd.get(f"y{lo}_as_of"), mgd.get(f"y{hi}_as_of")
            if day is None:
                # No 2-year stored: features take the curve from FRED's T10Y2Y, whose day the pack does not hold
                # (the planner, 2026-12-03, with the hy_oas unit; until then the sentence as before). A 2-year without
                # its date (no stored pack; every pack has carried y2_as_of with y2) is withheld too.
                if f"y{lo}" in mgd:
                    raise NoFact(f"the pack holds no date for the {lo}-year yield")
                raise NoFact(f"the curve is taken from FRED's {lo}s{hi}s series, whose date the pack does not hold")
            if hi_on is not None and hi_on != day:
                raise NoFact(f"the {lo}-year and {hi}-year yields are last stored on different dates")
            if str(day)[:10] == str(pack.get("date"))[:10]:
                x = r.get(pack, "pack", f"features.{key}", "abs_num2")   # already in percentage points
                if round(x, 2) == 0:
                    return f"the {hi}-year yield sits level with the {lo}-year", frozenset()
                return (f"the {hi}-year yield sits {abs(x):,.2f} percentage points "
                        f"{'above' if x > 0 else 'below'} the {lo}-year"), frozenset()
            # An earlier common day: that day's own spread, from the two stored yields. features' curve is reindexed
            # to equity sessions, so on a day stocks were closed (a Saturday or Good Friday print) it holds the last
            # session's spread, not the named day's (the reviewer, 2026-12-03).
            # features.curve_2s10s here is a PRESENCE GATE ONLY, never the printed value: the curve is stated on the
            # days it was before (withheld once features no longer carry the legs, 3 sessions). Whether it should be
            # stated at any age, like the yields, is the method unit's question (the planner, 2026-12-03).
            r.gate(pack, "pack", f"features.{key}")
            x = r.get(pack, "pack", f"macro_glance.y{hi}", "yield") - r.get(pack, "pack", f"macro_glance.y{lo}", "yield")
            when = _date(r.get(pack, "pack", f"macro_glance.y{hi}_as_of", "date", number=False))
            if round(x, 2) == 0:
                return f"the {hi}-year yield sat level with the {lo}-year on {when}", frozenset()
            return (f"the {hi}-year yield sat {abs(x):,.2f} percentage points "
                    f"{'above' if x > 0 else 'below'} the {lo}-year on {when}"), frozenset()
        out["pack.features.curve"] = curve

    if isinstance(mg, dict) or isinstance(feats, dict):
        def hy(r):
            # The level and its day from one place, macro_glance (pipeline._macro_glance): the day's own level as
            # before; an earlier day's named; withheld when the pack does not date it or no longer carries it (the
            # planner, 2026-12-03). The fact keeps its name.
            m = mg if isinstance(mg, dict) else {}
            on = m.get("hy_oas_as_of")
            if on is None:
                raise NoFact("the pack holds no date for the high-yield spread")
            if m.get("hy_oas") is None:
                raise NoFact(f"the high-yield spread was last stored on {_date(on)}, more than 3 sessions before the day")
            x = r.get(pack, "pack", "macro_glance.hy_oas", "abs_bp")   # in percent: 3.77 -> 377 bp
            if str(on)[:10] == str(pack.get("date"))[:10]:
                return f"high-yield bond spreads stand at {x * 100:,.0f} bp", frozenset()
            when = _date(r.get(pack, "pack", "macro_glance.hy_oas_as_of", "date", number=False))
            return f"high-yield bond spreads stood at {x * 100:,.0f} bp on {when}", frozenset()
        out["pack.features.hy_oas"] = hy

    events = _events(pack)
    for k, (e, base) in events.items():
        def ev_time(r, e=e, base=base):
            name = r.get(e, base, "name", "text", number=False)
            t = r.get(e, base, "time_et", "time", number=False)
            d = r.get(e, base, "date", "date", number=False)
            text = f"{name} was scheduled for {_clock_time(d, t)}"
            if str(d)[:10] != str(pack.get("date"))[:10]:
                text += f" on {_date(d)}"
            return text, frozenset()
        out[f"pack.event.{k}.time"] = ev_time

        def ev_value(r, e=e, base=base, k=k):
            name = r.get(e, base, "name", "text", number=False)
            x = r.get(e, base, "actual", "num2")
            unit = e.get("unit")
            if unit is not None:
                r.get(e, base, "unit", "text", number=False)
            period = PERIOD.get(k.split(":")[0])
            if str(unit or "").upper() == "EPS":
                text = f"{name} reported earnings per share of {_num(x, 2)}"
            else:
                text = f"{name} came in at {_value(x, unit)}"
            if e.get("prior") is not None:
                p = r.get(e, base, "prior", "num2")
                pv = _num(p, 2) if str(unit or "").upper() == "EPS" else _value(p, unit)
                text += f", against {pv} " + (f"the {period} before" if period else "previously")
            return text, frozenset({e["ticker"]}) if isinstance(e.get("ticker"), str) else frozenset()
        out[f"pack.event.{k}.value"] = ev_value

    windows = {"30m": "r_30m", "day": "r_close", "next_day": "r_next_day"}
    for i, x in enumerate(pack.get("reactions") or []):
        k, t = x.get("event_key"), x.get("ticker")
        if not (isinstance(k, str) and isinstance(t, str)):
            continue
        name = events[k][0].get("name") if k in events and events[k][0].get("name") else k
        for w, col in windows.items():
            def react(r, x=x, base=f"pack.reactions[{i}]", col=col, w=w, t=t, name=name):
                v = r.get(x, base, col, "move")
                start = f"{t} {_move(v)} from the close before {name}"
                if w == "30m":
                    when = r.get(x, base, "timing", "text", number=False)
                    if when == "pre":
                        return f"{start} to 30 minutes into the session that followed it", frozenset({t})
                    if when != "during":
                        raise NoFact(f"{base}.timing is {when!r}: no 30-minute window")
                    return f"{start} to 30 minutes after it", frozenset({t})
                if w == "day":
                    return f"{start} to the close of the first session that traded on it", frozenset({t})
                return f"{start} to the close of the session after that", frozenset({t})
            out[f"pack.event.{k}.reaction.{t}.{w}"] = react

    def when(d, t) -> str:
        return f"{'at ' if ':' in str(t) else ''}{_clock_time(d, t)}"

    def on_day(d) -> str:
        return f"{pd.Timestamp(str(d)[:10]):%A}, {_date(d)}"

    nexts = [(i, e) for i, e in enumerate(pack.get("events_next") or [])
             if isinstance(e, dict) and isinstance(e.get("event_key"), str)]
    def at(r, e, base):
        # An event our data lists with no time (an earnings report whose hour the calendar does not give) is
        # still due that day: the clause says only that no time is given, and never goes through when().
        if e.get("time_et") in (None, ""):
            return None
        return str(r.get(e, base, "time_et", "time", number=False))

    for i, e in nexts:
        def nxt(r, e=e, base=f"pack.events_next[{i}]"):
            name = r.get(e, base, "name", "text", number=False)
            d = r.get(e, base, "date", "date", number=False)
            t = at(r, e, base)
            return (f"{name} is due on {on_day(d)}, {when(d, t)}" if t is not None
                    else f"{name} is due on {on_day(d)} {UNTIMED}"), frozenset()
        out[f"pack.next_event.{e['event_key']}"] = nxt

    def next_all(r):
        # Releases at the same time in one clause: "A, B and C are due on Wednesday, ..., at 8:30 a.m. ET; D is
        # due before the open the same day".
        # Events with no time given are grouped by their date like timed ones.
        groups: dict[tuple[str, str | None], list[str]] = {}
        for i, e in nexts:
            base = f"pack.events_next[{i}]"
            name = r.get(e, base, "name", "text", number=False)
            d = str(r.get(e, base, "date", "date", number=False))
            groups.setdefault((d, at(r, e, base)), []).append(name)
        if not groups:
            raise NoFact("pack.events_next is empty: nothing scheduled")
        # One date's clauses together, its untimed group last, so "the same day" always follows that date's
        # first clause (a stable sort: timed groups keep the order they were listed in).
        said, prev = [], None
        for (d, t), names in sorted(groups.items(), key=lambda g: (g[0][0][:10], g[0][1] is None)):
            verb = "is" if len(names) == 1 else "are"
            if t is None:
                said.append(f"{_series(names)} {verb} due the same day {UNTIMED}" if prev == d[:10]
                            else f"{_series(names)} {verb} due on {on_day(d)} {UNTIMED}")
            else:
                said.append(f"{_series(names)} {verb} due {when(d, t)} the same day" if prev == d[:10]
                            else f"{_series(names)} {verb} due on {on_day(d)}, {when(d, t)}")
            prev = d[:10]
        return "; ".join(said), frozenset()
    out["pack.next"] = next_all

    def early(r):
        if r.get(pack, "pack", "session.half_day", "text", number=False) is not True:
            raise NoFact("pack.session.half_day is not true: a full session")
        c = r.get(pack, "pack", "session.close", "time", number=False)
        return f"the market closed early, at {FORMATS['time'](c, 'time')}", frozenset()
    out["pack.session.early_close"] = early

    def coverage(r):
        if r.get(pack, "pack", "news.check", "text", number=False) == "ran":
            raise NoFact("pack.news.check is 'ran': coverage came back for every topic")
        got = int(r.get(pack, "pack", "news.with_data_today", "int"))
        n = int(r.get(pack, "pack", "news.topics", "int"))
        return f"news coverage came back for {got:,} of {_count(n, 'topic', 'topics')}", frozenset()
    out["pack.news.coverage"] = coverage

    def held(r):
        hb = pack.get("held_back")
        if not isinstance(hb, dict) or not hb:
            raise NoFact("pack.held_back is empty: nothing was held back")
        names = sorted(hb)
        r.used.append({"path": "pack.held_back", "value": len(names), "format": "count"})
        if len(names) == 1:
            return f"1 name was held back for a data problem: {names[0]}", frozenset()
        return f"{len(names):,} names were held back for data problems: {', '.join(names)}", frozenset()
    out["pack.held_back"] = held
    out.update(_release_builders(pack))
    return out


# The release-day facts (plan 5): shown to the writer only on the release-day path (writer.facts_text), written by
# code in the template on any release day. The surprises section and the explainers are not in a card day's request,
# so a card day's facts list leaves these out and its request body is unchanged.
RELEASE_FACTS = ("pack.surprise.", "pack.chain.", "pack.principle.")


def is_release_fact(name: str) -> bool:
    return name.startswith(RELEASE_FACTS)


def released_today(pack: dict) -> list[tuple[int, dict]]:
    """The pack's surprises items released on the pack's day, with their index, in pack order."""
    d = str(pack.get("date"))[:10]
    return [(i, it) for i, it in enumerate((pack.get("surprises") or {}).get("items") or [])
            if isinstance(it, dict) and isinstance(it.get("series"), str) and it.get("released") == d]


def release_items(pack: dict) -> list[tuple[int, dict]]:
    """The pack's release explainers for the pack's own day, built by code (status pass), with their index, in pack
    order: the explainers the release-day brief may be about (brief.release_day, writer.release_day_request)."""
    d = str(pack.get("date"))[:10]
    return [(j, x) for j, x in enumerate((pack.get("event_explainers") or {}).get("items") or [])
            if isinstance(x, dict) and x.get("kind") == "release" and x.get("status") == "pass"
            and x.get("date") == d and isinstance(x.get("event_key"), str)]


def _size_words(x: float) -> str:
    return f"{_num(x, 2)} typical surprise{'' if round(abs(x), 2) == 1 else 's'}"


def _release_builders(pack: dict) -> dict[str, Callable[[Reader], tuple[str, frozenset[str]]]]:
    out: dict[str, Callable] = {}
    for i, it in released_today(pack):
        base_i = f"pack.surprises.items[{i}]"

        def gap(r, it=it, base=base_i):
            name = r.get(it, base, "name", "text", number=False)
            s = r.get(it, base, "surprise", "num2")
            if round(abs(s), 2) == 0:
                return f"{name}'s first print was at the stand-in", frozenset()
            return (f"{name}'s first print was {_value(abs(s), it.get('surprise_units'))} "
                    f"{'above' if s > 0 else 'below'} the stand-in"), frozenset()

        def typical(r, it=it, base=base_i):
            name = r.get(it, base, "name", "text", number=False)
            t = r.get(it, base, "typical", "num2")
            n = int(r.get(it, base, "n_history", "int"))
            return (f"a typical {name} surprise is {_value(t, it.get('surprise_units'))}, the middle size of its "
                    f"{n:,} earlier surprises against the stand-in"), frozenset()
        if it.get("surprise") is not None:
            out[f"pack.surprise.{it['series']}.gap"] = gap
        if it.get("typical") is not None and it.get("n_history") is not None:
            out[f"pack.surprise.{it['series']}.typical"] = typical
        def surprise(r, it=it, base=f"pack.surprises.items[{i}]"):
            name = r.get(it, base, "name", "text", number=False)
            if it.get("size") is None:
                why = r.get(it, base, "size_reason", "text", number=False)
                return f"{name} was released today; its surprise is not sized: {why}", frozenset()
            unit = it.get("units")
            first = _value(r.get(it, base, "first_print", "num2"), unit)
            size = r.get(it, base, "size", "num2")
            if round(abs(size), 2) == 0:   # words follow the figure at the precision it prints with: 0.00 is "at"
                return f"{name} was released today; its first print was {first}, at the stand-in", frozenset()
            proxy = _value(r.get(it, base, "proxy", "num2"), unit)
            return (f"{name} was released today; its first print was {first} against a stand-in of {proxy}, a "
                    f"surprise of {_size_words(size)}"), frozenset()
        out[f"pack.surprise.{it['series']}"] = surprise

    seen: set[str] = set()
    for j, x in release_items(pack):
        base_x = f"pack.event_explainers.items[{j}]"
        for k, st in enumerate((x.get("chain") or {}).get("steps") or []):
            tk = st.get("instrument") if isinstance(st, dict) else None
            if not isinstance(tk, str):
                continue
            def chain(r, st=st, base=f"{base_x}.chain.steps[{k}]", x=x, tk=tk, base_x=base_x):
                label = r.get(st, base, "instrument_name", "text", number=False)
                mv = r.get(st, base, "observed.move", "num2")
                units = r.get(st, base, "observed.units", "text", number=False)
                swings = r.get(st, base, "observed.swings", "num2")
                amount = f"{abs(mv):,.0f} bp" if units == "bp" else f"{abs(mv):,.2f}%"
                words = "was unchanged" if round(abs(mv), 2) == 0 else f"{'rose' if mv > 0 else 'fell'} {amount}"
                rel = r.get(x, base_x, "name", "text", number=False)
                return (f"{label} {words} from the close before {rel} to the close of the session that traded on it, "
                        f"{_num(abs(swings), 1)} times its usual daily swing"), frozenset({tk})
            out[f"pack.chain.{x['event_key']}.{tk}"] = chain
        for k, pr in enumerate(x.get("principles") or []):
            pid = pr.get("id") if isinstance(pr, dict) else None
            if not isinstance(pid, str) or pid in seen:
                continue
            seen.add(pid)
            def statement(r, pr=pr, base=f"{base_x}.principles[{k}]"):
                # the stored statement word for word, its closing period kept, inside the quotes
                return f"the principle “{r.get(pr, base, 'statement', 'text', number=False)}”", frozenset()

            def met(r, pr=pr, base=f"{base_x}.principles[{k}]", x=x, base_x=base_x):
                if not isinstance(pr.get("fired"), bool):
                    raise NoFact(f"{base}.fired is not true or false")
                r.used.append({"path": f"{base}.fired", "value": pr["fired"], "format": "text"})
                rel = r.get(x, base_x, "name", "text", number=False)
                return (f"today's {rel} release met this principle's condition" if pr["fired"] else
                        f"today's {rel} release did not meet this principle's condition"), frozenset()
            out[f"pack.principle.{pid}"] = statement
            out[f"pack.principle.{pid}.met"] = met
    return out


# ------------------------------------------------------------------ resolving
def catalogue(pack: dict) -> dict[str, tuple[str | None, Callable]]:
    """Every fact name this pack could have -> (card id or None, builder). Some may not exist today."""
    out: dict[str, tuple[str | None, Callable]] = {}
    for c in pack.get("cards") or []:
        if not isinstance(c, dict) or not isinstance(c.get("id"), str):
            continue
        try:
            subject = _subject(c)[0]
        except NoFact:
            subject = None
        for name, b in _card_builders(c, pack).items():
            out[f"{c['id']}.{name}"] = (c["id"], _about(b, subject))
    for name, b in _pack_builders(pack).items():
        out[name] = (None, b)
    return out


def _about(b: Callable, subject: str | None) -> Callable:
    """A card's builder, returning the card's subject with its text and owners."""
    def built(r):
        text, owners = b(r)
        return text, owners, subject
    return built


def _build(name: str, cid: str | None, b: Callable) -> Fact:
    r = Reader()
    got = b(r)
    text, owners = got[0], frozenset(got[1])
    # A pack fact is about its one instrument, if it has exactly one.
    subject = got[2] if len(got) > 2 else (next(iter(owners)) if len(owners) == 1 else None)
    return Fact(name=name, text=text, facts=r.used, card_id=cid, owners=owners, subject=subject, gates=r.gates)


def resolve(name: str, pack: dict, cat: dict | None = None) -> Fact:
    """The fact, rendered. RefError, naming the fact, when it is unknown or does not exist today."""
    cat = cat if cat is not None else catalogue(pack)
    if name not in cat:
        cid = name.split(".", 1)[0]
        ids = [c.get("id") for c in pack.get("cards") or []]
        if not name.startswith("pack.") and cid not in ids:
            raise RefError(f"fact {name}: no card {cid!r} today")
        near = sorted(n for n in cat if n.startswith(name.rsplit(".", 1)[0] + "."))[:8]
        raise RefError(f"fact {name}: no such fact" + (f" (this has: {', '.join(near)})" if near else ""))
    cid, b = cat[name]
    try:
        return _build(name, cid, b)
    except NoFact as e:
        raise RefError(f"fact {name} does not exist today: {e.reason}") from None


def available(pack: dict) -> list[Fact]:
    """Every fact that exists for this pack, rendered, in catalogue order (cards in pack order, then the pack)."""
    out = []
    for name, (cid, b) in catalogue(pack).items():
        try:
            out.append(_build(name, cid, b))
        except (NoFact, RefError):
            continue
    return out


def missing(pack: dict, card_id: str) -> list[str]:
    """The card's catalogue facts that do not exist today, each with why ("<name>: <reason>")."""
    out = []
    for name, (cid, b) in catalogue(pack).items():
        if cid != card_id:
            continue
        try:
            _build(name, cid, b)
        except NoFact as e:
            out.append(f"{name}: {e.reason}")
        except RefError as e:
            out.append(f"{name}: {e}")
    return out


def lead_name(card: dict, pack: dict | None = None) -> str | None:
    """The card's lead fact, `<id>.<name>`, or None for a kind with no lead fact yet. Given the pack, a lead
    with no fact on this card falls back to its rarity (FALLBACK_LEAD)."""
    n = LEAD.get(card_kind(card))
    if n and pack is not None and n != FALLBACK_LEAD:
        b = _card_builders(card, pack).get(n)
        try:
            if b is None:
                raise NoFact(f"no {n} fact for this card")
            _build(n, card["id"], b)
        except (NoFact, RefError):
            n = FALLBACK_LEAD
    return f"{card['id']}.{n}" if n else None


__all__ = ["FACT_REF", "LEAD", "LONG_LINK", "MINUS", "Fact", "NoFact", "available", "card_kind", "catalogue",
           "lead_name", "missing", "resolve", "shorten"]
