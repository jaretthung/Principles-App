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
  `spans`: how many equity sessions the change covers, 1 + the sessions strictly between the two stored values it
  is the difference of (a fund's or credit's change is always 1: a missing prior close makes the row missing);
  null when the row has no change. When it is over 1 the row also carries `spans_reason` (which sessions have no
  value stored) and `spans_caveat`, both printed by the page as stored; neither key is there otherwise. A row stored
  before spans has no `spans` key: not recorded, never 1. The z and percentile are kept as computed.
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
# What `spans_reason` names as not stored, for the rows whose change is the difference of two stored values.
SPANS_WHAT = {"DGS2": "2-year Treasury yield", "DGS10": "10-year Treasury yield", "VIX": "VIX close"}
# Printed beside the z and the "N× typical" when a change covers more than one session (the planner, 2026-12-03).
SPANS_CAVEAT = "measured against a history of mostly one-session changes; this change covers {n} sessions"
# The fear_gauge card's model-visible marker on a day its VIX change covers more than one session: no number and no
# date (the brief's numbers rule), and it says where the gap is (the planner, 2026-12-03). Absent on every other day.
VIX_COVERS = "more than one session: no VIX close is stored for the {before}"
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


def spans_between(sessions: pd.DatetimeIndex, dates: pd.DatetimeIndex) -> np.ndarray:
    """For each change between consecutive stored `dates`: 1 + the equity sessions strictly between the two values
    (so 1 for adjacent sessions and for a value dated on a day that is not a session, 2 across one missing session,
    never 0). One entry per date after the first."""
    sessions = pd.DatetimeIndex(sessions)
    hi = sessions.searchsorted(dates[1:], side="left")
    lo = sessions.searchsorted(dates[:-1], side="right")
    return 1 + np.maximum(hi - lo, 0)


def _gap_days(sessions: pd.DatetimeIndex, prev: pd.Timestamp, at: pd.Timestamp) -> list[pd.Timestamp]:
    return [d for d in sessions if prev < d < at]


def _day_list(days: list[pd.Timestamp]) -> str:
    words = [f"{d:%b} {d.day}" for d in days]
    return words[0] if len(words) == 1 else ", ".join(words[:-1]) + " or " + words[-1]


def spans_fields(n: int | None, reason: str | None) -> dict:
    """`spans`, and when it is over 1 `spans_reason` and `spans_caveat`."""
    if n is None or n <= 1:
        return {"spans": n}
    return {"spans": n, "spans_reason": f"covers {n} sessions: {reason}", "spans_caveat": SPANS_CAVEAT.format(n=n)}


def _what_is_missing(rid: str, p: Panel, days: list[pd.Timestamp]) -> str:
    """Which stored value is absent on `days`, the sessions a change steps over (the store cannot tell a gap in the
    source from a late fill or a missed fetch, so it says what is stored, never what was published)."""
    when = _day_list(days)
    if rid != "2s10s":
        return f"no {SPANS_WHAT[rid]} is stored for {when}"
    has = {sid: p.macro_series(sid).dropna().index for sid in ("DGS2", "DGS10")}
    lacks = {sid: [d not in has[sid] for d in days] for sid in has}
    if all(lacks["DGS2"]) and all(lacks["DGS10"]):
        return f"neither the 2-year nor the 10-year Treasury yield is stored for {when}"
    for sid, other in (("DGS10", "DGS2"), ("DGS2", "DGS10")):
        if all(lacks[sid]) and not any(lacks[other]):
            return f"no {SPANS_WHAT[sid]} is stored for {when}"
    return f"the 2-year and 10-year Treasury yields are not both stored for {when}"


def vix_spans(p: Panel, asof) -> dict:
    """On a day whose stored VIX change (Panel.vix(), as fear_gauge and the glance VIX row read it) covers more
    than one session: `spans`, `spans_reason` and `spans_caveat`, as the glance VIX row has them. Otherwise {}:
    a one-session change, or no VIX close stored for `asof`."""
    asof = pd.Timestamp(asof)
    s = p.vix().loc[:asof].dropna()
    if len(s) < 2 or s.index[-1] != asof:
        return {}
    sessions = p.dates[p.dates <= asof]
    n = int(spans_between(sessions, s.index[-2:])[0])
    if n <= 1:
        return {}
    return spans_fields(n, _what_is_missing("VIX", p, _gap_days(sessions, s.index[-2], asof)))


def over_sessions(n) -> str:
    """" over N sessions" for a change covering N > 1 sessions, else "": the one wording the brief's facts and the
    saved text report add to a VIX move (the planner, 2026-12-03)."""
    return f" over {n:,} sessions" if isinstance(n, int) and not isinstance(n, bool) and n > 1 else ""


def dated_row(pack: dict, rid: str, observed: str | None = None) -> dict | None:
    """The pack's display.glance row `rid` when it was observed on `observed` (default: the pack's date) and carries
    an integer `spans`; else None (missing, observed on another day, or a pack stored without display)."""
    rows = (((pack.get("display") or {}).get("glance") or {}).get("rows")) or []
    row = next((r for r in rows if isinstance(r, dict) and r.get("id") == rid), None)
    n = row.get("spans") if row else None
    if row is None or row.get("observed") != (observed or pack.get("date")) or not isinstance(n, int) \
            or isinstance(n, bool):
        return None
    return row


def glance_row(pack: dict, rid: str) -> dict | None:
    """The pack's display.glance row `rid` when its change is the day's own (observed on the pack's date) and covers
    more than one session; else None (one session, stale, missing, or a pack stored without display)."""
    row = dated_row(pack, rid)
    return row if row and over_sessions(row["spans"]) else None


# macro_glance's yields with a display.glance row, whose `spans` counts the sessions their change covers. A yield
# without one (y30) carries its own count in macro_glance (`<key>_spans`, pipeline._macro_glance).
YIELD_ROWS = {"y2": "DGS2", "y10": "DGS10"}


def yield_count(pack: dict, k: str) -> tuple[dict, str, str] | None:
    """Where the pack holds how many sessions macro_glance yield `k`'s change covers, as (object, base, path) for
    the facts' Reader: macro_glance.<k>_spans when present, else the yield's display.glance row observed on the day
    of the yield's value (<k>_as_of). None when the pack does not say (a pack stored before either existed)."""
    mg = pack.get("macro_glance") or {}
    if f"{k}_spans" in mg:
        return pack, "pack", f"macro_glance.{k}_spans"
    rid = YIELD_ROWS.get(k)
    row = dated_row(pack, rid, str(mg.get(f"{k}_as_of") or pack.get("date"))[:10]) if rid else None
    return (row, f"pack.display.glance.{rid}", "spans") if row else None


def raw_count(src: tuple[dict, str, str] | None) -> int | None:
    """The count at yield_count's source, read as stored (for the saved report, which has no Reader)."""
    if src is None:
        return None
    v: object = src[0]
    for part in src[2].split("."):
        v = v.get(part) if isinstance(v, dict) else None
    return v if isinstance(v, int) and not isinstance(v, bool) else None


def short_day(d) -> str:
    """"Dec 2": the saved report's date beside a stale figure."""
    d = pd.Timestamp(d)
    return f"{d:%b} {d.day}"


def vix_covers(n: int) -> str:
    """The model-visible marker for a VIX change over `n` > 1 sessions (VIX_COVERS)."""
    return VIX_COVERS.format(before="session before" if n == 2 else "sessions before")


def _dated(s: pd.Series, asof: pd.Timestamp, kind: str, p: Panel | None = None, rid: str | None = None) -> dict:
    """A FRED-style row: the last value on or before `asof`, its date, its change in bp (points for VIX), and how
    many equity sessions that change covers (`spans`)."""
    s = s.loc[:asof].dropna()
    if len(s) < 2:
        return {"missing": "not stored" if s.empty else "only one value stored"}
    at = s.index[-1]
    per = 1 if kind == "vix" else 100
    ch = s.diff() * per
    out = {"level": _r(s.iloc[-1]), "change": _r(ch.iloc[-1], 2), "observed": str(at.date()),
           "stale": bool(at < asof), **_scored(ch, at)}
    if p is None:
        return out
    sessions = p.dates[p.dates <= asof]
    n = int(spans_between(sessions, s.index[-2:])[0])
    return out | spans_fields(n, _what_is_missing(rid, p, _gap_days(sessions, s.index[-2], at)) if n > 1 else None)


def curve_levels(p: Panel) -> pd.DataFrame:
    """DGS10 and DGS2 side by side on the dates both are stored, in date order: the 2s10s row's two levels. sort=True
    is the order pandas gave by default before it deprecated sorting a DatetimeIndex union (the planner, 2026-12-05)."""
    return pd.concat([p.macro_series("DGS10"), p.macro_series("DGS2")], axis=1, sort=True).dropna()


def _row(p: Panel, rets: pd.DataFrame, asof: pd.Timestamp, rid: str, kind: str, name: str) -> dict:
    level_units, change_units = UNITS[kind]
    out = {"id": rid, "name": name, "short": SHORT[rid], "kind": kind, "level": None, "level_units": level_units,
           "change": None, "change_units": change_units, "z": None, "percentile": None, "n_history": None,
           "n_as_extreme": None, "history_since": None, "observed": None, "stale": None, "spans": None}
    if kind == "fund":
        if rid not in rets.columns or asof not in rets.index or not np.isfinite(rets.at[asof, rid]):
            return out | {"missing": f"no return for {asof.date()}"}
        return out | {"level": _r(p.close.at[asof, rid]), "change": _r(rets.at[asof, rid] * 100, 3),
                      "observed": str(asof.date()), "stale": False, **_scored(rets[rid], asof), "spans": 1}
    if kind == "yield":
        return out | _dated(p.macro_series(rid), asof, kind, p, rid)
    if kind == "curve":
        both = curve_levels(p)
        return out | _dated(both.iloc[:, 0] - both.iloc[:, 1], asof, kind, p, rid)
    if kind == "vix":
        return out | _dated(p.vix(), asof, kind, p, rid)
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
                  **_scored(d, asof), "spans": 1, "context": context}


def glance(p: Panel, rets: pd.DataFrame, asof) -> dict:
    """The `display.glance` block for `asof` (the panel is cut at the day already)."""
    asof = pd.Timestamp(asof).normalize()
    return {"window": WINDOW, "rows": [_row(p, rets, asof, rid, kind, name) for rid, kind, name in GLANCE]}


def multi_session_counts(p: Panel, asof, z_lookback: int = 252, pct_lookback: int = 2520) -> dict[str, tuple]:
    """For each row whose change is the difference of two stored values (DGS2, DGS10, 2s10s, VIX): how many of the
    changes its z and its percentile are measured against cover more than one session, as (in the z window, its
    size, in the percentile window, its size). Fund and credit changes never do. For the run's log only (the
    planner, 2026-12-03): nothing of it is stored."""
    asof = pd.Timestamp(asof).normalize()
    sessions = p.dates[p.dates <= asof]
    both = curve_levels(p)
    series = {"DGS2": p.macro_series("DGS2"), "DGS10": p.macro_series("DGS10"),
              "2s10s": both.iloc[:, 0] - both.iloc[:, 1] if not both.empty else pd.Series(dtype=float),
              "VIX": p.vix()}
    out = {}
    for rid, s in series.items():
        idx = s.loc[:asof].dropna().index
        if len(idx) < 3:
            out[rid] = (0, 0, 0, 0)
            continue
        multi = spans_between(sessions, idx)[:-1] > 1   # the changes before the latest one: its history
        z, pct = multi[-z_lookback:], multi[-pct_lookback:]
        out[rid] = (int(z.sum()), len(z), int(pct.sum()), len(pct))
    return out


def multi_session_line(counts: dict[str, tuple]) -> str:
    parts = [f"{rid} {a}/{n} and {b}/{m}" for rid, (a, n, b, m) in counts.items()]
    return ("glance changes covering more than one session, in the z window and the percentile window: "
            + ", ".join(parts))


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
