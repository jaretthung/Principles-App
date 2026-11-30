"""References from prose into the data pack, and the formats code renders them in.

Phase 2's writer never types a number. Where a number belongs it writes a
reference, and code puts the value in:

    {{card:own-way-smh.lead.detail.residual|pct}}   a field of one card, by card id
    {{pack.glance[ticker=SPY].return}}                any field of the day's pack
    {{source:2}}                                      the second entry of `sources`
    {{source:2.published|date}}                       that source's publication date

A path is dot-separated keys. Into a list, `[N]` picks by position and
`[field=value]` picks the record whose field equals value (use it for ranked
lists such as glance, sector_table and movers_by_rarity, whose order can
change). A dict key may be digits (`outcomes.5.analogs.median`).

The format after `|` is optional where the field's kind is known (a return
is a signed percent, a percentile a share, a count an integer). Where it is
not (a card lead's `value` is a return for one check and a volume ratio for
another), the reference must name a format or it does not render.
"""

from __future__ import annotations

import math
import re
from dataclasses import dataclass
from datetime import date
from typing import Any

import pandas as pd

from .. import clock

MINUS = "−"  # a real minus sign, never a hyphen

REF = re.compile(r"\{\{\s*(?P<body>[^{}|]+?)\s*(?:\|\s*(?P<fmt>[a-z_0-9]+)\s*)?\}\}")
SEGMENT = re.compile(r"(?P<key>[A-Za-z0-9_]+)(?P<sel>(?:\[[^\]]+\])*)")
SELECTOR = re.compile(r"\[([^\]]+)\]")


# A card's raw subject ("SPY|TLT", "PEP:200d", "market:breadth") is an id; prose names it with .display.
RAW_ID = re.compile(r"^(card|pack\.cards\[\])\.(subject|lead\.subject|members\[\]|member_checks\[\]\.subject)$")


class RefError(ValueError):
    """A reference that does not resolve or cannot be formatted."""


# ------------------------------------------------------------------ formats
def _sign(x: float) -> str:
    return MINUS if x < 0 else "+"


def _pct(x: float, nd: int, signed: bool) -> str:
    s = f"{abs(x) * 100:,.{nd}f}%"
    if signed and round(abs(x) * 100, nd) != 0:
        return _sign(x) + s
    return s


def _num(x: float, nd: int, signed: bool = False) -> str:
    s = f"{abs(x):,.{nd}f}"
    if x < 0 and round(abs(x), nd) != 0:
        return MINUS + s
    return ("+" + s) if signed and round(x, nd) != 0 else s


def _time(v: Any, fmt: str) -> str:
    """An Eastern time with its zone (2026-03-09T10:35:00-04:00) as "10:35 a.m. ET"; "overnight" stays."""
    if v == "overnight":
        return "overnight"
    try:
        t = pd.Timestamp(str(v))
    except (ValueError, TypeError) as e:
        raise RefError(f"format 'time' needs a time, got {v!r}") from e
    if t.tzinfo is None:
        raise RefError(f"format 'time' needs a time with its zone, got {v!r}")
    t = clock.eastern(t)
    if (t.hour, t.minute) == (12, 0):
        return "noon ET"
    h = t.hour % 12 or 12
    return f"{h}:{t.minute:02d} {'a.m.' if t.hour < 12 else 'p.m.'} ET"


def _date(v: Any) -> str:
    d = date.fromisoformat(str(v)[:10])
    return f"{d:%B} {d.day}, {d.year}"


def _worded(x: float, nd: int, up: str, down: str, zero: str) -> str:
    if round(abs(x) * 100, nd) == 0:
        return zero
    return (up if x > 0 else down).format(_pct(x, nd, False))


def _num_or_raise(v: Any, fmt: str) -> float:
    if isinstance(v, bool) or not isinstance(v, (int, float)) or not math.isfinite(v):
        raise RefError(f"format {fmt!r} needs a number, got {v!r}")
    return float(v)


def _numeric(fn):
    def wrap(v, fmt):
        return fn(_num_or_raise(v, fmt))
    return wrap


FORMATS = {
    # Percent of a fraction (0.0123 -> +1.23%).
    "pct": _numeric(lambda x: _pct(x, 2, True)),
    "pct1": _numeric(lambda x: _pct(x, 1, True)),
    "abs_pct": _numeric(lambda x: _pct(x, 2, False)),
    "abs_pct1": _numeric(lambda x: _pct(x, 1, False)),
    "share": _numeric(lambda x: _pct(x, 1, False)),          # a share or percentile, 0..1
    # Part of a whole that can be negative (a stretch that went against the day's move): 0.62 -> 62%.
    "portion": _numeric(lambda x: f"{_num(x * 100, 0)}%"),
    # A value already in percent (yields): 4.25 -> 4.25%.
    "yield": _numeric(lambda x: f"{_num(x, 2)}%"),
    # A value already in basis points: 3.4 -> +3 bp.
    "bp": _numeric(lambda x: f"{_num(x, 0, True)} bp"),
    "abs_bp": _numeric(lambda x: f"{abs(x):,.0f} bp"),
    "int": _numeric(lambda x: _num(x, 0)),
    # A model's estimate, shown whole with "about": the expected count is itself off by about 10%.
    "about": _numeric(lambda x: f"about {_num(x, 0)}" if x >= 0.5 else "fewer than 1"),
    "abs_int": _numeric(lambda x: f"{abs(x):,.0f}"),
    "num1": _numeric(lambda x: _num(x, 1)),
    "num2": _numeric(lambda x: _num(x, 2)),
    "abs_num1": _numeric(lambda x: f"{abs(x):,.1f}"),
    "times": _numeric(lambda x: f"{_num(x, 1)}×"),     # a ratio: 3.2x
    # A probability as odds: 0.0004 -> 1 in 2,520.
    "one_in": _numeric(lambda x: f"1 in {1 / x:,.0f}" if x > 0 else "never"),
    # Words chosen by sign, so the writer cannot say "fell" over a rise.
    "dir": _numeric(lambda x: "rose" if x > 0 else ("fell" if x < 0 else "was unchanged")),
    "updown": _numeric(lambda x: "up" if x > 0 else ("down" if x < 0 else "flat")),
    "abovebelow": _numeric(lambda x: "above" if x > 0 else ("below" if x < 0 else "at")),
    # A signed percent with its direction word, chosen from the sign: the only way to show a change
    # without its sign, so no typed word can contradict it.
    "move": _numeric(lambda x: _worded(x, 2, "rose {}", "fell {}", "was unchanged")),
    "move1": _numeric(lambda x: _worded(x, 1, "rose {}", "fell {}", "was unchanged")),
    "updown_pct": _numeric(lambda x: _worded(x, 2, "up {}", "down {}", "flat")),
    "higherlower_pct": _numeric(lambda x: _worded(x, 2, "{} higher", "{} lower", "unchanged")),
    "abovebelow_pct": _numeric(lambda x: _worded(x, 2, "{} above", "{} below", "at")),
    "date": lambda v, fmt: _date(v),
    "time": _time,
    "year": lambda v, fmt: str(date.fromisoformat(str(v)[:10]).year),
    "text": lambda v, fmt: str(v),
}

# What each kind of field may be shown as. A field's kind is its default format (DEFAULTS).
WORDS = {"dir", "updown", "abovebelow"}           # a direction word alone, from the sign
COMBINED = {"move", "move1", "updown_pct", "higherlower_pct", "abovebelow_pct"}
ACCEPTS: dict[str, set[str]] = {
    # A signed change in percent: shown with its sign, or with a direction word code chooses.
    "pct": {"pct", "pct1"} | WORDS | COMBINED,
    # A magnitude that cannot be negative (the usual daily swing, realised volatility).
    "abs_pct": {"abs_pct", "abs_pct1", "pct", "pct1"},
    "share": {"share"},
    "portion": {"portion"} | WORDS,
    "yield": {"yield"},
    "bp": {"bp", "abs_bp"} | WORDS,
    "int": {"int", "abs_int"} | WORDS,
    "about": {"about"},
    "num1": {"num1", "num2", "abs_num1", "times"} | WORDS,
    "num2": {"num1", "num2", "abs_num1"} | WORDS,
    "one_in": {"one_in"},
    "date": {"date", "year"},
    "time": {"time"},
    "text": {"text"},
}
# A field with no default (a card lead's `value`) may be a return: no format that drops its sign.
AMBIGUOUS_REFUSES = {"abs_pct", "abs_pct1", "text", "date", "year", "time"}
# Kinds that are changes, whose sign a direction word describes; the others are levels and counts.
CHANGE_KINDS = {"pct", "bp", "portion", None}


def accepts(kind: str | None, fmt: str) -> bool:
    if kind is None:
        return fmt not in AMBIGUOUS_REFUSES
    return fmt in ACCEPTS.get(kind, {kind})


# The default format by field, matched against the normalised path
# (`card.lead.detail.residual`, `pack.glance[].return`); first match wins.
# Ambiguous fields (a lead's `value`, a bare `expected`) have no default.
DEFAULTS: list[tuple[re.Pattern, str]] = [(re.compile(p), f) for p, f in [
    (r"^pack\.chance\.expected$", "about"),
    (r"^card\.timing\.(reached\.p\d+|path\.(low|high)_at|session\.(open|close))$", "time"),
    (r"^card\.timing\.(shares\.\w+|path\.(against|giveback))$", "portion"),
    (r"^card\.timing\.move$", "pct"),
    (r"^card\.timing\.(bars|bars_expected)$", "int"),
    (r"^pack\.chance\.(tests|flags)$", "int"),
    (r"^pack\.chance\.by_check\.\w+\.expected$", "about"),
    (r"^pack\.analogs\.days\[\]\.distance$", "num2"),
    (r"(^|\.)(date|first_date|last_compared|history_since|from|to|asof|y\d+_as_of)$", "date"),
    (r"\.(p_at_least|tail|alpha)$", "one_in"),
    (r"\.(percentile|share_up|weight|share_of_coverage|tolerance)$", "share"),
    (r"(_bp)$", "bp"),
    (r"^pack\.macro_glance\.y\d+$", "yield"),
    (r"^pack\.macro_glance\.vix(_change)?$", "num2"),
    (r"\.(n_history|n_as_extreme|n_matches|n|tests|flags|days_compared|run|ended_run|features_used)$", "int"),
    (r"\.(z|ratio_to_20d|distance_z)$", "num1"),
    (r"\.(beta|beta_market|beta_sector|rho_60d|corr_before|corr_now|stock_bond_corr_60d)$", "num2"),
    (r"^pack\.comovement\.beta_to_\w+\.[\w.-]+$", "num2"),
    (r"^pack\.comovement\.changes_week\[\]\.change$", "num2"),
    (r"^pack\.edges\[\]\.close$", "num2"),
    (r"^pack\.features\.(vix_level)$", "num2"),
    (r"^pack\.features\.(hy_oas)$", "yield"),
    (r"^pack\.features\.(breadth_\w+)$", "share"),
    (r"^pack\.features\.(spy_rvol_20d)$", "abs_pct"),
    (r"^pack\.features\.(vix_chg_1d|iwm_spy_20d|rsp_spy_20d)$", "pct"),
    (r"^card\.lead\.detail\.typical$", "abs_pct"),   # the usual daily swing (1.4826 x MAD, a robust SD): never negative
    (r"^card\.lead\.detail\.expected$", "pct"),
    (r"\.(return|market|sector|leftover|gap|fund_return|index_return|vs_spy|residual|actual|contribution"
     r"|median|p10|p90|distance|return_a|return_b)$", "pct"),
    (r"\.returns\.\d+$", "pct"),
    (r"^pack\.features\.\w*(ret|dist)\w*$", "pct"),
]]


@dataclass
class Ref:
    raw: str          # the reference as written
    scope: str        # "fact", "card", "pack" or "source"
    card_id: str | None
    path: str         # dotted path after the scope
    fmt: str | None


def parse(raw: str) -> Ref:
    m = REF.fullmatch(raw.strip())
    if not m:
        raise RefError(f"not a reference: {raw!r}")
    body, fmt = m["body"].strip(), m["fmt"]
    if body.startswith("source:"):
        return Ref(raw, "source", None, body[len("source:"):], fmt)
    if body.startswith("fact:"):
        if not body[len("fact:"):]:
            raise RefError(f"{raw}: write fact:<name>")
        return Ref(raw, "fact", None, body[len("fact:"):], fmt)
    if body.startswith("card:"):
        cid, _, path = body[len("card:"):].partition(".")
        if not cid or not path:
            raise RefError(f"{raw}: write card:<id>.<field>")
        return Ref(raw, "card", cid, path, fmt)
    if body.startswith("pack."):
        return Ref(raw, "pack", None, body[len("pack."):], fmt)
    raise RefError(f"{raw}: a reference starts with fact:, card:<id>., pack. or source:")


def _walk(obj: Any, path: str, where: str) -> tuple[Any, str]:
    """Follow `path` from `obj`. Returns the value and the path with list positions blanked (for DEFAULTS)."""
    norm = []
    for part in path.split("."):
        m = SEGMENT.fullmatch(part)
        if not m:
            raise RefError(f"{where}: bad path segment {part!r}")
        key = m["key"]
        if isinstance(obj, dict) and key in obj:
            obj = obj[key]
        elif isinstance(obj, list) and key.isdigit():
            raise RefError(f"{where}: use [{key}] for a list position, not .{key}")
        else:
            raise RefError(f"{where}: no field {key!r}")
        norm.append(key)
        for sel in SELECTOR.findall(m["sel"]):
            if not isinstance(obj, list):
                raise RefError(f"{where}: [{sel}] needs a list at {key!r}")
            if sel.isdigit():
                i = int(sel)
                if i >= len(obj):
                    raise RefError(f"{where}: {key} has {len(obj)} entries, no [{i}]")
                obj = obj[i]
            elif "=" in sel:
                f, _, val = sel.partition("=")
                hits = [r for r in obj if isinstance(r, dict) and str(r.get(f.strip())) == val.strip()]
                if len(hits) != 1:
                    raise RefError(f"{where}: {len(hits)} entries of {key} have {f.strip()}={val.strip()}")
                obj = hits[0]
            else:
                raise RefError(f"{where}: selector [{sel}] must be a position or field=value")
            norm[-1] += "[]"
    return obj, ".".join(norm)


def default_format(norm_path: str, value: Any) -> str | None:
    if isinstance(value, str):
        # A date or time field reads as words by default; any other string as itself.
        fmt = next((f for pat, f in DEFAULTS if pat.search(norm_path)), None)
        return fmt if fmt in ("date", "time") else "text"
    for pat, fmt in DEFAULTS:
        if pat.search(norm_path):
            return fmt
    return None


@dataclass
class Resolved:
    ref: Ref
    value: Any
    fmt: str
    display: str
    path: str  # normalised, e.g. card.lead.detail.residual


def resolve(ref: Ref, pack: dict, sources: list[dict] | None = None) -> Resolved:
    """The value a reference points at, formatted. Raises RefError with the reason. Facts resolve in facts.py."""
    if ref.scope == "fact":
        raise RefError(f"{ref.raw}: a fact resolves through facts.resolve, not as a value")
    if ref.scope == "source":
        num, _, field = ref.path.partition(".")
        if not num.isdigit() or not 1 <= int(num) <= len(sources or []):
            raise RefError(f"{ref.raw}: no source {num} (there are {len(sources or [])})")
        if not field:
            return Resolved(ref, int(num), "source", f"[{int(num)}]", "source")
        if field != "published":
            raise RefError(f"{ref.raw}: a source offers only .published")
        value = (sources or [])[int(num) - 1].get("published")
        if not value:
            raise RefError(f"{ref.raw}: source {num} has no published date")
        fmt = ref.fmt or "date"
        if fmt not in ("date", "year"):
            raise RefError(f"{ref.raw}: a published date takes |date or |year")
        return Resolved(ref, value, fmt, FORMATS[fmt](value, fmt), "source.published")
    if ref.scope == "card":
        cards = [c for c in pack.get("cards", []) if c.get("id") == ref.card_id]
        if not cards:
            raise RefError(f"{ref.raw}: no card {ref.card_id!r} today")
        value, norm = _walk(cards[0], ref.path, ref.raw)
        norm = "card." + norm
    else:
        value, norm = _walk(pack, ref.path, ref.raw)
        norm = "pack." + norm
    if value is None:
        raise RefError(f"{ref.raw}: the value is missing (null) today")
    if isinstance(value, (dict, list)):
        raise RefError(f"{ref.raw}: points at a {'record' if isinstance(value, dict) else 'list'}, not a value")
    if RAW_ID.search(norm) or (isinstance(value, str) and "|" in value):
        raise RefError(f"{ref.raw}: {value!r} is an id, not a name; reference the card's .display (or .ticker)")
    kind = default_format(norm, value)
    fmt = ref.fmt or kind
    if ref.fmt and ref.fmt in FORMATS and not accepts(kind, ref.fmt):
        allowed = sorted(ACCEPTS.get(kind, {kind})) if kind else sorted(set(FORMATS) - AMBIGUOUS_REFUSES)
        raise RefError(f"{ref.raw}: {norm} is a {kind or 'field with no default format'} kind and does not take "
                       f"|{ref.fmt}; it takes {', '.join('|' + a for a in allowed)}")
    if fmt is None:
        raise RefError(f"{ref.raw}: {norm} has no default format; add one, e.g. |pct or |times")
    if fmt not in FORMATS:
        raise RefError(f"{ref.raw}: unknown format {fmt!r} (formats: {', '.join(FORMATS)})")
    return Resolved(ref, value, fmt, FORMATS[fmt](value, fmt), norm)
