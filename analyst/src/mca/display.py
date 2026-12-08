"""The pack's `display` section: what the redesigned pages draw, for the page only (no model, not scored).

The writer never sees it (writer.NOT_FOR_MODEL_TOP), and the brief's number and name checks leave it out
(numbers.PAGE_ONLY), so a brief's request and its validation are the same with or without it.

- `glance`: a fixed cross-asset set, one row each: its name and `short` label (for a narrow strip), its level and
  unit, the day's change in its own unit (% for a fund, bp for a yield or the curve, points for VIX, percentage
  points for credit), and how unusual that change is by the pack's yardstick (stats/robust.score): the robust z over
  the prior 252 values and the percentile of its SIZE (its distance from the median, either direction) among up to
  the prior 2520. The page clamps z for drawing; the value stored is the raw one. A fund's `level` is its adjusted
  close (Panel.close, adjusted for dividends and splits), not the quoted price, so it can differ from a quote
  screen; its change is the same day's return.
  A FRED series is often not published by the run: such a row carries the date its value is for (`observed`) and
  `stale: true`. Credit is HYG's return minus IEF's (same day, long history), with the high-yield spread's level
  and its date as context.
- `surprise_history`: for each tracked release series read from ALFRED that day, its last 24 first prints, each
  against the naive proxy (never a consensus) and sized by the surprises of the releases before it
  (surprises.history), with `n_earlier`; the size is null with fewer than 12 earlier. Empty when nothing was read.
- `names`: a plain name for every id that can reach the page (tickers, FRED series, event keys, card subjects).
  An id with no name, or whose only "name" is the id itself, is listed under `unnamed`, never left to look named.
"""

from __future__ import annotations

import numpy as np
import pandas as pd

from . import conditions, surprises
from .data import fred
from .panel import HISTORY_ONLY_SERIES, MACRO_SERIES, Panel
from .stats import robust

VERSION = "display/2"           # /2: each glance row has `short` (the planner, 2026-12-03)
WINDOW = {"z": "robust z: the change minus the median, over 1.4826 × the median absolute deviation, of the "
               "prior 252 values",
          "percentile": "percentile of size: the share of up to the prior 2520 changes that were closer to "
                        "their median than this one, either direction"}
# id, kind, name. kind: fund (level: close, change: %), yield and curve (%, bp), vix (points), credit (pp).
GLANCE = [("SPY", "fund", "S&P 500 (SPY)"), ("QQQ", "fund", "Nasdaq 100 (QQQ)"),
          ("IWM", "fund", "Small caps (IWM)"), ("RSP", "fund", "S&P 500 equal weight (RSP)"),
          ("DGS2", "yield", "2-year Treasury yield"), ("DGS10", "yield", "10-year Treasury yield"),
          ("2s10s", "curve", "10-year minus 2-year Treasury yield"), ("UUP", "fund", "US dollar (UUP)"),
          ("HYG-IEF", "credit", "Credit: high-yield bonds (HYG) minus Treasuries (IEF)"),
          ("USO", "fund", "Oil (USO)"), ("GLD", "fund", "Gold (GLD)"),
          ("VIX", "vix", "VIX (CBOE Volatility Index)")]
# The strip's short label for each row (the planner, 2026-12-03); `name` stays the full one, and the names book uses it.
SHORT = {"SPY": "S&P 500", "QQQ": "Nasdaq 100", "IWM": "Small caps", "RSP": "Equal weight", "DGS2": "2-year yield",
         "DGS10": "10-year yield", "2s10s": "10y minus 2y", "UUP": "Dollar", "HYG-IEF": "Credit", "USO": "Oil",
         "GLD": "Gold", "VIX": "VIX"}
UNITS = {"fund": ("price", "%"), "yield": ("%", "bp"), "curve": ("% points", "bp"), "vix": ("index points", "points"),
         "credit": (None, "percentage points")}
CREDIT_CONTEXT = "BAMLH0A0HYM2"
HISTORY_RULE = ("Each release's first print against the simple stand-in (the previous first print for a level, the "
                "mean of the last 3 for a change), sized by the median absolute surprise of the releases before it in "
                "the trailing 8 years; no size with fewer than 12 earlier surprises.")
# Keys whose string values are ids the page may print.
ID_KEYS = ("ticker", "subject", "fund", "benchmark", "driver", "instrument", "series", "event_key")
MARKET_SUBJECTS = {"market:breadth": "Market breadth", "market:equal_weight_gap": "Equal weight against the S&P 500",
                   "market:sector_spread": "Spread between the sectors"}


def _r(x, k: int = 4) -> float | None:
    """x to k dp; + 0.0 so a tiny negative that rounds to zero is stored as 0.0, never -0.0 (the planner, 2026-12-03)."""
    return round(float(x), k) + 0.0 if x is not None and np.isfinite(x) else None


def _scored(changes: pd.Series, at: pd.Timestamp) -> dict:
    sc = robust.score(changes.dropna(), at)
    return {"z": _r(sc.z, 3) if sc else None, "percentile": _r(sc.percentile, 4) if sc else None,
            **robust.counts(sc)}


def _dated(s: pd.Series, asof: pd.Timestamp, kind: str) -> dict:
    """A FRED-style row: the last value on or before `asof`, its date, and its change in bp (points for VIX)."""
    s = s.loc[:asof].dropna()
    if len(s) < 2:
        return {"missing": "not stored" if s.empty else "only one value stored"}
    at = s.index[-1]
    per = 1 if kind == "vix" else 100
    ch = s.diff() * per
    return {"level": _r(s.iloc[-1]), "change": _r(ch.iloc[-1], 2), "observed": str(at.date()),
            "stale": bool(at < asof), **_scored(ch, at)}


def _row(p: Panel, rets: pd.DataFrame, asof: pd.Timestamp, rid: str, kind: str, name: str) -> dict:
    level_units, change_units = UNITS[kind]
    out = {"id": rid, "name": name, "short": SHORT[rid], "kind": kind, "level": None, "level_units": level_units,
           "change": None, "change_units": change_units, "z": None, "percentile": None, "n_history": None,
           "n_as_extreme": None, "history_since": None, "observed": None, "stale": None}
    if kind == "fund":
        if rid not in rets.columns or asof not in rets.index or not np.isfinite(rets.at[asof, rid]):
            return out | {"missing": f"no return for {asof.date()}"}
        return out | {"level": _r(p.close.at[asof, rid]), "change": _r(rets.at[asof, rid] * 100, 3),
                      "observed": str(asof.date()), "stale": False, **_scored(rets[rid], asof)}
    if kind == "yield":
        return out | _dated(p.macro_series(rid), asof, kind)
    if kind == "curve":
        both = pd.concat([p.macro_series("DGS10"), p.macro_series("DGS2")], axis=1).dropna()
        return out | _dated(both.iloc[:, 0] - both.iloc[:, 1], asof, kind)
    if kind == "vix":
        return out | _dated(p.vix(), asof, kind)
    # credit: HYG's daily return minus IEF's, in percentage points; the spread's level is context only.
    if not {"HYG", "IEF"} <= set(rets.columns):
        return out | {"missing": "HYG or IEF not stored"}
    d = (rets["HYG"] - rets["IEF"]) * 100
    if asof not in d.index or not np.isfinite(d.get(asof, np.nan)):
        return out | {"missing": f"no HYG or IEF return for {asof.date()}"}
    ctx = p.macro_series(CREDIT_CONTEXT).loc[:asof].dropna()
    context = ({"series": CREDIT_CONTEXT, "name": "High-yield spread (option-adjusted)", "units": "% points",
                "level": _r(ctx.iloc[-1]), "observed": str(ctx.index[-1].date()),
                "stale": bool(ctx.index[-1] < asof)} if not ctx.empty else
               {"series": CREDIT_CONTEXT, "missing": "not stored"})
    return out | {"change": _r(d.at[asof], 3), "observed": str(asof.date()), "stale": False,
                  **_scored(d, asof), "context": context}


def glance(p: Panel, rets: pd.DataFrame, asof) -> dict:
    """The `display.glance` block for `asof` (the panel is cut at the day already)."""
    asof = pd.Timestamp(asof).normalize()
    return {"window": WINDOW, "rows": [_row(p, rets, asof, rid, kind, name) for rid, kind, name in GLANCE]}


def name_book(p: Panel, held_back_names: dict | None = None) -> dict[str, str]:
    """Names known before the pack is assembled: the stored instruments, FRED series and release keys. A later
    source overrides an earlier one, except with a "name" that is only the id (conditions labels SOFR "SOFR")."""
    book: dict[str, str] = {}

    def add(names) -> None:
        book.update({str(i): str(n) for i, n in names if isinstance(n, str) and n and n != i})

    if p.meta is not None and not p.meta.empty and "name" in p.meta.columns:
        add(p.meta["name"].items())
    add((held_back_names or {}).items())
    add((MACRO_SERIES | HISTORY_ONLY_SERIES).items())
    for table in (conditions.REVISED, conditions.MARKET):
        add((sid, spec[1]) for sid, spec in table.items())
    for rels in surprises.RELEASES.values():
        add((sid, name) for sid, name, _units, _stat in rels)
    from .library import SERIES_LABELS
    add(SERIES_LABELS.items())
    add((key, release) for release, (key, _time) in fred.KEY_RELEASES.items())
    add([("FOMC", "Fed rate decision (FOMC)")])
    add((rid, name) for rid, _kind, name in GLANCE)
    return book


def name_of(i: str, book: dict[str, str]) -> str | None:
    """The plain name for an id, from `book`, or None."""
    if i in book:
        return book[i]
    if i in MARKET_SUBJECTS:
        return MARKET_SUBJECTS[i]
    kind, sep, rest = i.partition(":")
    if sep and kind == "event":
        return name_of(rest, book)
    if sep and kind == "EARNINGS":
        n = book.get(rest)
        return f"{n} ({rest}) results" if n else None
    if sep and kind == "topic":
        return f"News volume: {rest}"
    if sep and rest.endswith("d") and rest[:-1].isdigit() and kind in book:
        return f"{book[kind]}, distance from its {rest[:-1]}-day average"
    if "|" in i:
        a, _, b = i.partition("|")
        na, nb = name_of(a, book), name_of(b, book)
        return f"{na} against {nb}" if na and nb else None
    return None


def ids_in(pack: dict) -> set[str]:
    """Every id (ID_KEYS) in the pack, outside `display`."""
    out: set[str] = set()

    def walk(o):
        if isinstance(o, dict):
            for k, v in o.items():
                if k in ID_KEYS and isinstance(v, str) and v:
                    out.add(v)
                else:
                    walk(v)
        elif isinstance(o, list):
            for v in o:
                walk(v)

    walk({k: v for k, v in pack.items() if k != "display"})
    return out


def surprise_history(histories: dict | None) -> dict:
    """The `display.surprise_history` block: surprises.build's histories, keyed by series."""
    return {"rule": HISTORY_RULE, "proxy_note": surprises.PROXY_NOTE, "n": surprises.HISTORY_N,
            "min_earlier": surprises.MIN_HISTORY, "series": dict(sorted((histories or {}).items()))}


def section(glance_block: dict, book: dict[str, str], pack: dict, histories: dict | None = None) -> dict:
    """The pack's `display` section: the glance, the surprise history, and a name for every id in `pack` (or the
    id under `unnamed`). Series rows in the pack that carry their own name (conditions, surprises) name their
    series."""
    book = dict(book) | {str(t): str(n) for t, n in (pack.get("held_back_names") or {}).items() if n and n != t}

    def harvest(o):
        if isinstance(o, dict):
            if (isinstance(o.get("series"), str) and isinstance(o.get("name"), str) and o["series"] not in book
                    and o["name"] != o["series"]):
                book[o["series"]] = o["name"]
            for v in o.values():
                harvest(v)
        elif isinstance(o, list):
            for v in o:
                harvest(v)

    harvest({k: pack.get(k) for k in ("conditions", "surprises")})
    ids = ids_in(pack) | {r["id"] for r in glance_block.get("rows", [])}
    names, unnamed = {}, []
    for i in sorted(ids):
        n = name_of(i, book)
        if n and n != i:  # a "name" that is the id itself names nothing
            names[i] = n
        else:
            unnamed.append(i)
    return {"version": VERSION, "glance": glance_block, "surprise_history": surprise_history(histories),
            "names": names, "unnamed": unnamed}
