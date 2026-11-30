"""ALFRED probe (read-only, free): does each release's first print appear in FRED's vintages on the release day?

The surprise table would score a release against its first-published value, read from ALFRED as known on the
release day. That only works if FRED publishes the new vintage the same day as the release. For each series
this compares the last N release dates (FRED's release calendar) with the dates a new vintage appeared
(series/vintagedates), and counts the first prints (observations with output_type=4).
"""

from __future__ import annotations

from datetime import date

import pandas as pd

from . import fred

# event_key -> the FRED series whose first print the surprise table would use
SERIES = {
    "JOBS": ["PAYEMS", "UNRATE"],
    "CPI": ["CPIAUCSL", "CPILFESL"],
    "PPI": ["PPIFIS"],
    "GDP": ["A191RL1Q225SBEA"],
    "PCE": ["PCEPILFE"],
    "RETAIL_SALES": ["RSAFS"],
    "JOBLESS_CLAIMS": ["ICSA"],
    "JOLTS": ["JTSJOL"],
    "INDUSTRIAL_PRODUCTION": ["INDPRO"],
    "HOUSING_STARTS": ["HOUST"],
    "UMICH_SENTIMENT": ["UMCSENT"],
}


def vintage_dates(series_id: str, key: str, start) -> list[date]:
    data = fred._get("series/vintagedates", key, series_id=series_id, realtime_start=str(start), limit=10000)
    return sorted(pd.Timestamp(d).date() for d in data.get("vintage_dates", []))


def first_prints(series_id: str, key: str, start) -> int:
    """How many observations from `start` on have a first-published value (ALFRED output_type=4)."""
    data = fred._get("series/observations", key, series_id=series_id, observation_start=str(start),
                     realtime_start=str(start), realtime_end="9999-12-31", output_type=4)
    return sum(1 for o in data.get("observations", []) if o.get("value") not in (None, ".", ""))


def compare(releases: list[date], vintages: list[date]) -> dict:
    """For each release date: the days until the first vintage on or after it (0: the same day)."""
    lags = []
    for r in releases:
        later = [v for v in vintages if v >= r]
        lags.append((later[0] - r).days if later else None)
    known = [x for x in lags if x is not None]
    return {"releases": [str(r) for r in releases], "lag_days": lags,
            "same_day": sum(1 for x in known if x == 0), "checked": len(releases),
            "verdict": ("no release dates in FRED's calendar" if not releases
                        else "same day" if known and all(x == 0 for x in known) and len(known) == len(lags)
                        else "not always same day" if known else "no vintage found")}


def probe(key: str, today=None, n: int = 12) -> dict:
    today = pd.Timestamp(today or pd.Timestamp.now(tz="UTC")).date()
    start = (pd.Timestamp(today) - pd.DateOffset(years=2)).date()
    cal = fred.release_dates(key, start, today)
    out = {"asof": str(today), "n": n, "series": {}}
    for event, ids in SERIES.items():
        days = sorted(d.date() for d in pd.to_datetime(cal.loc[cal["event_key"] == event, "date"]) if d.date() <= today)
        recent = days[-n:]
        for sid in ids:
            row = {"event": event}
            try:
                row |= compare(recent, vintage_dates(sid, key, start))
                row["first_prints"] = first_prints(sid, key, start)
            except Exception as e:  # noqa: BLE001 - one series failing is a finding, not a stop
                row["error"] = f"{type(e).__name__}: {e}"[:200]
            out["series"][sid] = row
    return out


def render(res: dict) -> str:
    lines = [f"ALFRED probe as of {res['asof']}: last {res['n']} release dates vs the dates FRED added a vintage",
             f"{'series':<17}{'event':<23}{'same day':>9}  {'lags (days)':<40}{'first prints':>12}  verdict"]
    for sid, r in res["series"].items():
        if "error" in r:
            lines.append(f"{sid:<17}{r['event']:<23}  error: {r['error']}")
            continue
        lags = ",".join("-" if x is None else str(x) for x in r["lag_days"])
        lines.append(f"{sid:<17}{r['event']:<23}{r['same_day']:>4}/{r['checked']:<4}  {lags:<40}"
                     f"{r['first_prints']:>12}  {r['verdict']}")
        late = [f"{d} ({'none' if x is None else f'+{x}'})" for d, x in zip(r["releases"], r["lag_days"]) if x != 0]
        if late:   # which release dates had no vintage that day: a calendar or a FRED question, read the dates
            lines.append(f"{'':<17}not same day: {', '.join(late)}")
    return "\n".join(lines)
