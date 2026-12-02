"""The surprise table: how far each of the day's releases landed from a naive proxy, in typical surprises.

A pack section beside the day's events and their stored reactions (no model, not scored). For each tracked
release on the day:
- First print: the value as published that day, read from ALFRED's vintage dated the release day. A change
  (payrolls, m/m %) is taken against the prior period as published that same day, so it is the number the
  release reported, not a later revision.
- Proxy: a naive stand-in for what was expected, labelled so: the previous first print for a level release
  (unemployment, claims, openings, housing starts, GDP's annualised rate), the mean of the last 3 first prints
  for a change release. It is not a consensus forecast.
- Size: (first print - proxy) / the median absolute surprise over earlier releases only (at least MIN_HISTORY),
  so it reads "1.8 typical surprises". Its sign reads only as above or below the proxy, never good or bad.

One ALFRED request per series, over YEARS of vintages. The ALFRED probe (run 46466596997) found FRED adds the
vintage on the release day for each series here; when it has not (GDP once in twelve), the release is listed
as missing, never filled from a later vintage. UMICH_SENTIMENT is left out: FRED does not always carry the
preliminary print on its day.
"""

from __future__ import annotations

from collections.abc import Callable

import numpy as np
import pandas as pd

from .conditions import as_of, vintages

LABEL = "Release surprises against a naive proxy"
VERSION = "surprises/1"
YEARS = 8
MIN_HISTORY = 12
TREND_N = 3
PROXY_NOTE = "naive proxy, not a consensus forecast"
RULE = ("First print as published on the release day (ALFRED); proxy: the previous first print for a level, the "
        "mean of the last 3 for a change; size: the surprise over the median absolute surprise of earlier releases.")

# event_key -> [(series, name, units, stat)]; stat: level, change (in units), mom (% m/m)
RELEASES = {
    "JOBS": [("PAYEMS", "Payrolls, monthly change", "thousands", "change"),
             ("UNRATE", "Unemployment rate", "%", "level")],
    "CPI": [("CPIAUCSL", "CPI, m/m", "%", "mom"), ("CPILFESL", "Core CPI, m/m", "%", "mom")],
    "PPI": [("PPIFIS", "PPI final demand, m/m", "%", "mom")],
    "GDP": [("A191RL1Q225SBEA", "Real GDP, q/q annualised", "%", "level")],
    "PCE": [("PCEPILFE", "Core PCE prices, m/m", "%", "mom")],
    "RETAIL_SALES": [("RSAFS", "Retail sales, m/m", "%", "mom")],
    "JOBLESS_CLAIMS": [("ICSA", "Initial jobless claims", "claims", "level")],
    "JOLTS": [("JTSJOL", "Job openings", "thousands", "level")],
    "INDUSTRIAL_PRODUCTION": [("INDPRO", "Industrial production, m/m", "%", "mom")],
    "HOUSING_STARTS": [("HOUST", "Housing starts", "thousands, annual rate", "level")],
}

Fetch = Callable[[str, pd.Timestamp], list[dict]]


def _stat(v: pd.DataFrame, stat: str) -> float | None:
    """The release's headline from one vintage (rows date, value sorted by date)."""
    if v.empty:
        return None
    x = float(v["value"].iloc[-1])
    if stat == "level":
        return x
    if len(v) < 2:
        return None
    prev = float(v["value"].iloc[-2])
    if stat == "change":
        return x - prev
    return (x / prev - 1) * 100 if prev else None


def first_prints(rows: list[dict], stat: str, window_start: pd.Timestamp) -> pd.DataFrame:
    """One row per observation: the day it was first published (`released`) and its headline then.

    A vintage that adds no new observation (a revision only) is skipped. Vintages starting on `window_start`
    are not releases: ALFRED clips earlier vintage periods to the query's start."""
    df = vintages(rows)
    if df.empty:
        return pd.DataFrame(columns=["observed", "released", "value"])
    starts = sorted(set(df["rs"]) - {window_start})
    out, latest = [], None
    for r in starts:
        v = as_of(df, r)
        if v.empty:
            continue
        v = v.sort_values("date")
        t = v["date"].iloc[-1]
        if latest is not None and t <= latest:
            continue
        latest = t
        s = _stat(v, stat)
        if s is not None and np.isfinite(s):
            out.append({"observed": t, "released": r, "value": s})
    return pd.DataFrame(out, columns=["observed", "released", "value"])


def _proxy(prior: pd.Series, stat: str) -> float | None:
    n = 1 if stat == "level" else TREND_N
    return float(prior.iloc[-n:].mean()) if len(prior) >= n else None


def score(fp: pd.DataFrame, day: pd.Timestamp, stat: str) -> dict:
    """The release on `day` against its proxy, sized by earlier surprises only."""
    today = fp[fp["released"] == day]
    if today.empty:
        return {"missing": "no vintage dated the release day"}
    i = int(today.index[-1])
    vals = fp["value"]
    proxy = _proxy(vals.iloc[:i], stat)
    if proxy is None:
        return {"missing": "too few earlier prints for the proxy"}
    past = []
    for k in range(i):
        pk = _proxy(vals.iloc[:k], stat)
        if pk is not None:
            past.append(float(vals.iloc[k]) - pk)
    typical = float(np.median(np.abs(past))) if len(past) >= MIN_HISTORY else None
    first = float(vals.iloc[i])
    surprise = first - proxy
    previous = float(vals.iloc[i - 1]) if i > 0 else None
    return {"observed": str(fp["observed"].iloc[i].date()), "released": str(day.date()),
            "first_print": round(first, 4), "previous": round(previous, 4) if previous is not None else None,
            "proxy": round(proxy, 4), "surprise": round(surprise, 4),
            "direction": ("above the proxy" if surprise > 0 else "below the proxy" if surprise < 0
                          else "at the proxy"),
            "typical": round(typical, 4) if typical is not None else None,
            "size": round(surprise / typical, 2) if typical else None, "n_history": len(past)}


SERIES_STAT = {sid: stat for rels in RELEASES.values() for sid, _name, _units, stat in rels}


def sizes(fp: pd.DataFrame, stat: str, years: int = YEARS) -> pd.Series:
    """Every release's size in typical surprises, point-in-time: each one scored as `score` scores it on its own
    release day, from the first prints released in the `years` before it only (a trailing window, at least
    MIN_HISTORY earlier surprises), so a library value equals the pack's for the same day. Indexed by release
    date; NaN where `score` would give no size. `fp` has the columns `first_prints` returns."""
    if fp.empty:
        return pd.Series(dtype=float)
    fp = fp.sort_values("released", kind="stable").reset_index(drop=True)
    rel = pd.to_datetime(fp["released"]).dt.normalize()
    v = fp["value"].to_numpy(dtype=float)
    n = 1 if stat == "level" else TREND_N
    surprise = np.full(len(v), np.nan)
    for j in range(n, len(v)):
        surprise[j] = v[j] - float(np.mean(v[j - n:j]))
    out = pd.Series(np.nan, index=pd.DatetimeIndex(rel))
    for i in range(len(v)):
        lo = int(np.searchsorted(rel.to_numpy(), np.datetime64(rel.iloc[i] - pd.DateOffset(years=years)), side="right"))
        if i < lo + n:
            continue                                   # no proxy inside the window
        past = surprise[lo + n:i]
        if len(past) < MIN_HISTORY:
            continue
        typical = float(np.median(np.abs(past)))
        if typical:
            out.iloc[i] = round(surprise[i] / typical, 2)
    return out[~out.index.duplicated(keep="last")]


def previous_now(rows: list[dict], day: pd.Timestamp, stat: str) -> float | None:
    """The prior period's headline as published on `day`: the release's own revision of it."""
    v = as_of(vintages(rows), day)
    if len(v) < 2:
        return None
    s = _stat(v.sort_values("date").iloc[:-1], stat)
    return round(s, 4) if s is not None and np.isfinite(s) else None


def _revision(got: dict, now: float | None) -> dict:
    prev = got.get("previous")
    return {"previous_now": now,
            "revision": round(now - prev, 4) if now is not None and prev is not None else None}


def alfred_fetch(key: str) -> Fetch:
    """One ALFRED request per series: every vintage period from YEARS before the day to the day."""
    from .data import fred

    def get(sid: str, day: pd.Timestamp) -> list[dict]:
        start = (day - pd.DateOffset(years=YEARS)).date()
        data = fred._get("series/observations", key, series_id=sid, observation_start=str(start),
                         realtime_start=str(start), realtime_end=str(day.date()))
        return data.get("observations", [])

    return get


def build(day, events_today: list[dict], fetch: Fetch | None) -> dict:
    """The pack's `surprises` section for the tracked releases among `events_today`."""
    day = pd.Timestamp(day).normalize()
    start = pd.Timestamp((day - pd.DateOffset(years=YEARS)).date())
    keys = list(dict.fromkeys(e.get("event_key") for e in events_today if e.get("event_key") in RELEASES))
    items, missing = [], []
    for key in keys:
        for sid, name, units, stat in RELEASES[key]:
            base = {"event_key": key, "series": sid, "name": name, "units": units, "stat": stat,
                    "proxy_rule": "previous first print" if stat == "level" else f"mean of the last {TREND_N} first prints"}
            if fetch is None:
                missing.append(base | {"reason": "not fetched (stored data only)"})
                continue
            try:
                rows = fetch(sid, day)
                got = score(first_prints(rows, stat, start), day, stat)
                if "missing" not in got:
                    got |= _revision(got, previous_now(rows, day, stat))
            except Exception as e:  # noqa: BLE001 - one series failing is a gap in the table, not a stop
                got = {"missing": f"fetch failed: {type(e).__name__}"[:120]}
            if "missing" in got:
                missing.append(base | {"reason": got["missing"]})
            else:
                items.append(base | got)
    return {"version": VERSION, "label": LABEL, "asof": str(day.date()), "rule": RULE, "proxy_note": PROXY_NOTE,
            "items": items, "missing": missing,
            "note": None if keys else "no tracked release today"}
