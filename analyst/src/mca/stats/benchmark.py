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

Each comparison is ok, gap or unchecked, twice: `state` over the last
`window` days and `state_today` for the day itself, so a brief never says
today's benchmark was off because of a gap three days ago. "unchecked" means
nothing was compared, so a brief never reads "benchmark fine" by default. Gaps anywhere in
the last `window` trading days are listed with their own dates, so a gap that
FRED confirms a day late still reaches a brief.
"""

from __future__ import annotations

from dataclasses import replace

import numpy as np
import pandas as pd

from ..panel import Panel
from .quality import index_from_members, member_coverage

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
    today = asof.date().isoformat()
    state_today = ("gap" if any(g["date"] == today for g in gaps) else "ok") if asof in compared else "unchecked"
    return {"fund": fund, "against": against, "index": index_name, "state": state, "state_today": state_today,
            "days_compared": len(compared), "last_compared": compared[-1].date().isoformat() if compared else None,
            "gaps": gaps}


def _covered(c: dict, day: str) -> str:
    w = (c.get("weight_covered") or {}).get(day)
    return f", {w:.0%} of the index weight" if w is not None else ""


def _line(c: dict, g: dict) -> str:
    way = "below" if g["gap"] < 0 else "above"
    src = ("rebuilt from its members" + _covered(c, g["date"]) if c["against"] == "members"
           else f"FRED {c['against']}")
    return (f"{c['fund']} closed {abs(g['gap']):.2%} {way} the {c['index']} on {g['date']} "
            f"({c['fund']} {g['fund_return']:+.2%}, index {g['index_return']:+.2%}, {src})")


def _members_coverage(p: Panel, members_from: Panel | None, asof, days) -> dict[str, float]:
    """Per day compared: the share of the index weight whose members had a return (the rebuild's base)."""
    src = members_from if members_from is not None else p
    cov = member_coverage(src)
    return {d.date().isoformat(): round(float(cov[d]), 4) for d in days if d in cov.index and np.isfinite(cov[d])}


def _members_return(p: Panel, members_from: Panel | None, asof, window: int) -> pd.Series:
    """The member rebuild for the days up to `asof`.

    The stored index weights are as of the panel's last day, and the rebuild
    drifts them back through prices. So it must run on the panel that ends on
    the weights' date (`members_from`), not on one cut at `asof`, or a replay
    of an old day treats today's weights as that day's. Later prices only
    place the weights; this check never feeds a score.
    """
    src = members_from if members_from is not None else p
    start = src.dates[src.dates <= asof][-(window + 2):]
    if not len(start):
        return pd.Series(dtype=float)
    tail = replace(src, close=src.close.loc[start[0]:], volume=pd.DataFrame())
    return index_from_members(tail).loc[:asof]


def check(p: Panel, asof, window: int = 5, tolerance: float = 0.005, members_from: Panel | None = None) -> dict:
    """The benchmark section of the data pack, for the `window` trading days ending `asof`.

    `members_from`: the uncut panel, whose last day is the date of the stored
    index weights. Leave it out when `p` already ends there (the live run).
    """
    asof = pd.Timestamp(asof).normalize()
    dates = p.dates[p.dates <= asof]
    days = dates[-window:]
    comparisons = []
    if p.has("SPY") and len(days):
        members = _members_return(p, members_from, asof, window)
        spy = p.close["SPY"].loc[:asof].dropna().pct_change(fill_method=None)
        c = _compare("SPY", spy, members, days, asof, "members", "S&P 500", tolerance)
        c["weight_covered"] = _members_coverage(p, members_from, asof, days)
        comparisons.append(c)
    for fund, (series, name) in TWINS.items():
        if not p.has(fund) or not len(days):
            continue
        px = p.close[fund].loc[:asof].dropna()
        lvl = p.macro_series(series)
        idx = lvl.reindex(px.index).pct_change(fill_method=None) if not lvl.empty else pd.Series(dtype=float)
        comparisons.append(_compare(fund, px.pct_change(fill_method=None), idx, days, asof, series, name, tolerance))

    lines = [_line(c, g) for c in comparisons for g in c["gaps"]]
    # SPY is the fund that matters (the market factor): checked if either comparison ran.
    spy = [c for c in comparisons if c["fund"] == "SPY"]
    if lines:
        state = "gap"
    elif any(c["state"] == "ok" for c in spy):
        state = "ok"
    else:
        state = "unchecked"
    today = asof.date().isoformat()
    if any(c["state_today"] == "gap" for c in comparisons):
        state_today = "gap"
    elif any(c["state_today"] == "ok" for c in spy):
        state_today = "ok"
    else:
        state_today = "unchecked"
    note = None
    if state == "unchecked":
        others = [f"{c['fund']} vs FRED {c['against']}" for c in comparisons if c["fund"] != "SPY" and c["state"] == "ok"]
        w = next(((c.get("weight_covered") or {}).get(today) for c in spy if c["against"] == "members"), None)
        lacked = (f"covered only {w:.0%} of the index weight (90% needed)" if w is not None
                  else "lacked coverage")
        note = (f"Benchmark not checked for this day: SPY's member rebuild {lacked} and FRED's S&P 500 "
                "level is not posted." + (f" Compared and in line: {', '.join(others)}." if others else ""))
    elif state == "ok":
        later = [f"{c['fund']} vs FRED {c['against']}" for c in comparisons if c["state"] == "unchecked"]
        if later:
            note = "Not yet compared (FRED posts late): " + ", ".join(later) + "."
    return {"state": state, "state_today": state_today, "lines_today": [l for l in lines if f" on {today} (" in l],
            "from": days[0].date().isoformat() if len(days) else None,
            "to": today, "tolerance": tolerance, "lines": lines, "note": note,
            "comparisons": comparisons}
