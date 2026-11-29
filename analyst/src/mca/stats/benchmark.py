"""Is the benchmark tracking its index? A reporting check that never changes a score.

SPY is the market factor behind every stock's split and regression. On a day
SPY trades away from its holdings (2026-06-26, Russell reconstitution day:
SPY -0.72%, the S&P 500 -0.05%), the brief should say so. A replay of that day
with SPY swapped for its index changed no flags, so the engine keeps using
SPY as traded; this module only reports.

Two comparisons:
- SPY against the S&P 500 rebuilt from its members. Needs no outside data, so
  it covers the day being scored.
- SPY, QQQ and DIA against FRED's index levels. FRED posts in the evening or
  the next morning, so the latest day is often not there yet.

Each comparison is ok, gap or unchecked. "unchecked" means nothing was
compared, so a brief never reads "benchmark fine" by default. Gaps anywhere in
the last `window` trading days are listed with their own dates, so a gap that
FRED confirms a day late still reaches a brief.
"""

from __future__ import annotations

from dataclasses import replace

import numpy as np
import pandas as pd

from ..panel import Panel
from .quality import index_from_members

# fund -> (FRED series, index name)
TWINS = {"SPY": ("SP500", "S&P 500"), "QQQ": ("NASDAQ100", "Nasdaq-100"), "DIA": ("DJIA", "Dow Jones Industrial Average")}


def _compare(fund: str, fund_ret: pd.Series, index_ret: pd.Series, days: pd.DatetimeIndex, asof,
             against: str, index_name: str, tolerance: float) -> dict:
    gaps, compared = [], []
    for d in days:
        a, b = fund_ret.get(d, np.nan), index_ret.get(d, np.nan)
        if not (np.isfinite(a) and np.isfinite(b)):
            continue
        compared.append(d)
        if abs(a - b) > tolerance:
            gaps.append({"date": d.date().isoformat(), "fund_return": float(a), "index_return": float(b),
                         "gap": float(a - b)})
    state = "gap" if gaps else ("ok" if asof in compared else "unchecked")
    return {"fund": fund, "against": against, "index": index_name, "state": state,
            "days_compared": len(compared), "last_compared": compared[-1].date().isoformat() if compared else None,
            "gaps": gaps}


def _line(c: dict, g: dict) -> str:
    way = "below" if g["gap"] < 0 else "above"
    src = "rebuilt from its members" if c["against"] == "members" else f"FRED {c['against']}"
    return (f"{c['fund']} closed {abs(g['gap']):.2%} {way} the {c['index']} on {g['date']} "
            f"({c['fund']} {g['fund_return']:+.2%}, index {g['index_return']:+.2%}, {src})")


def check(p: Panel, asof, window: int = 5, tolerance: float = 0.005) -> dict:
    """The benchmark section of the data pack, for the `window` trading days ending `asof`."""
    asof = pd.Timestamp(asof).normalize()
    dates = p.dates[p.dates <= asof]
    days = dates[-window:]
    comparisons = []
    if p.has("SPY") and len(days):
        # Only the last few days matter, so rebuild the index from a short slice.
        tail = replace(p, close=p.close.loc[:asof].iloc[-(window + 2):], volume=pd.DataFrame())
        members = index_from_members(tail)
        comparisons.append(_compare("SPY", tail.returns()["SPY"], members, days, asof,
                                    "members", "S&P 500", tolerance))
    for fund, (series, name) in TWINS.items():
        if not p.has(fund) or not len(days):
            continue
        px = p.close[fund].loc[:asof].dropna()
        lvl = p.macro_series(series)
        idx = lvl.reindex(px.index).pct_change(fill_method=None) if not lvl.empty else pd.Series(dtype=float)
        comparisons.append(_compare(fund, px.pct_change(fill_method=None), idx, days, asof, series, name, tolerance))

    lines = [_line(c, g) for c in comparisons for g in c["gaps"]]
    spy_members = next((c for c in comparisons if c["fund"] == "SPY" and c["against"] == "members"), None)
    if lines:
        state = "gap"
    elif spy_members and spy_members["state"] == "ok":
        state = "ok"
    else:
        state = "unchecked"
    note = None
    if state == "unchecked":
        note = "Benchmark not checked for this day: the member rebuild lacked coverage and no index level was posted."
    elif state == "ok":
        later = [f"{c['fund']} vs FRED {c['against']}" for c in comparisons if c["state"] == "unchecked"]
        if later:
            note = "Not yet compared (FRED posts late): " + ", ".join(later) + "."
    return {"state": state, "from": days[0].date().isoformat() if len(days) else None,
            "to": asof.date().isoformat(), "tolerance": tolerance, "lines": lines, "note": note,
            "comparisons": comparisons}
