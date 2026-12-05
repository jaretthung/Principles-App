"""The conditions panel: where growth, inflation, policy, the curve and credit stood on the pack's day (no model).

A pack section the owner reads beside the day, grouped so the regime reads in one glance (growth, inflation,
policy and pricing, curve, credit): each series' level, its change over about 3 and 12 months, the date it is
for (`observed`), the date that value became known (`known_from`), and where the level's meaning follows by
arithmetic or definition, one plain `reading` (never a forecast). Nothing here is scored, and the brief's
writer does not see it (writer.NOT_FOR_MODEL_TOP).

Two sources, so a re-analysis of an old day reads what was knowable that day:
- Revised series (payrolls, unemployment, claims, industrial production, retail sales, GDP, CPI, core CPI, core
  PCE, NFCI) are read from ALFRED as of the day: the vintage current at the day's close, one request a series.
  A release at 08:30 is known by that day's close. The ALFRED probe (run 46466596997) found FRED adds the new
  vintage on the release day for each of these except, once in twelve, GDP; `known_from` shows the truth.
- Market series (yields, breakevens, credit spreads, fed funds) are never revised: they come from the stored
  macro table, the value on or before the day, under the same lag rule as the features (carried at most 3
  sessions).

Changes: an index-like series (CPI, PCE, industrial production, retail sales) in % over the period; any other
in its own units (percentage points for rates, thousands for payrolls). Periods: 3 and 12 months for monthly
series, 1 and 4 quarters, 13 and 52 weeks, 63 and 252 sessions for daily ones.
"""

from __future__ import annotations

from collections.abc import Callable

import numpy as np
import pandas as pd

from .panel import Panel

LABEL = "Conditions on the day"
VERSION = "conditions/1"
LOOKBACK_DAYS = 460          # ALFRED observations far enough back for a 12-month (or 52-week) change
MAX_CARRY = 3                # sessions a market value is carried, as stats/features._macro

# series -> (block, name, units, kind, freq). kind: "pct" (change in %) or "diff" (change in units).
REVISED = {
    "PAYEMS": ("growth", "Nonfarm payrolls", "thousands", "diff", "m"),
    "UNRATE": ("growth", "Unemployment rate", "%", "diff", "m"),
    "ICSA": ("growth", "Initial jobless claims", "claims", "diff", "w"),
    "INDPRO": ("growth", "Industrial production", "index", "pct", "m"),
    "RSAFS": ("growth", "Retail sales", "$ millions", "pct", "m"),
    "A191RL1Q225SBEA": ("growth", "Real GDP, q/q annualised", "%", "diff", "q"),
    "CPIAUCSL": ("inflation", "CPI", "index", "pct", "m"),
    "CPILFESL": ("inflation", "Core CPI", "index", "pct", "m"),
    "PCEPILFE": ("inflation", "Core PCE prices", "index", "pct", "m"),
    "NFCI": ("credit", "Chicago Fed financial conditions", "index (0 = average)", "diff", "w"),
}
MARKET = {
    "T5YIE": ("inflation", "5-year breakeven inflation", "%", "diff"),
    "T10YIE": ("inflation", "10-year breakeven inflation", "%", "diff"),
    "T5YIFR": ("inflation", "5-year, 5-year forward inflation", "%", "diff"),
    "DFEDTARU": ("policy", "Fed funds target, upper", "%", "diff"),
    "DFEDTARL": ("policy", "Fed funds target, lower", "%", "diff"),
    "DFF": ("policy", "Effective fed funds", "%", "diff"),
    "SOFR": ("policy", "SOFR", "%", "diff"),
    "DGS3MO": ("policy", "3-month Treasury", "%", "diff"),
    "DGS2": ("policy", "2-year Treasury", "%", "diff"),
    "T10Y2Y": ("curve", "10-year minus 2-year", "% points", "diff"),
    "T10Y3M": ("curve", "10-year minus 3-month", "% points", "diff"),
    "BAMLH0A0HYM2": ("credit", "High-yield spread", "% points", "diff"),
    "BAMLC0A0CM": ("credit", "Investment-grade spread", "% points", "diff"),
    "BAMLC0A4CBBB": ("credit", "BBB spread", "% points", "diff"),
}
BLOCKS = {"growth": "Growth", "inflation": "Inflation", "policy": "Policy and pricing", "curve": "Curve",
          "credit": "Credit"}
PCE_GOAL = 2.0   # the Fed's inflation goal, in % over 12 months (core PCE is its usual gauge)
PERIODS = {"m": (3, 12), "q": (1, 4), "w": (13, 52), "d": (63, 252)}
UNITS = {"reading": "one line for what the level means, only where it follows by arithmetic or definition "
                    "(the curve's sign, what the 2-year prices against the policy rate); else null",
         "change_3m": "change over about 3 months: % for index-like series (kind pct), else in the series' units",
         "change_12m": "the same over about 12 months",
         "observed": "the date the value is for", "known_from": "the date that value became known"}
RULE = ("Revised series as published by the day's close (ALFRED); market series as stored, on or before the day. "
        "Not scored and not a forecast.")


def _sign(x: float, below: str, above: str, at: str) -> str:
    return below if x < 0 else above if x > 0 else at


def reading(row: dict, rows: dict[str, dict]) -> str | None:
    """One plain line for what a level means, only where that follows by arithmetic or definition; never a
    forecast and never a judgement of size. None for every other series."""
    sid, x = row["series"], row["level"]
    if x is None:
        return None
    if sid == "T10Y2Y":
        return _sign(x, "10-year yield below 2-year: the curve is inverted",
                     "10-year yield above 2-year: the curve slopes up", "10-year yield equal to 2-year: flat")
    if sid == "T10Y3M":
        return _sign(x, "10-year yield below 3-month: the curve is inverted",
                     "10-year yield above 3-month: the curve slopes up", "10-year yield equal to 3-month: flat")
    if sid == "DGS2-target_mid":
        return _sign(x, "2-year yield below the policy rate: the market prices cuts over two years",
                     "2-year yield above the policy rate: the market prices hikes over two years",
                     "2-year yield at the policy rate: no change priced over two years")
    if sid == "DFF":
        lo, up = (rows.get("DFEDTARL") or {}).get("level"), (rows.get("DFEDTARU") or {}).get("level")
        if lo is None or up is None:
            return None
        return ("effective fed funds inside the target range" if lo <= x <= up
                else "effective fed funds outside the target range")
    if sid == "NFCI":
        return _sign(x, "financial conditions looser than average (index below 0)",
                     "financial conditions tighter than average (index above 0)", "financial conditions at average")
    if sid == "PCEPILFE" and row.get("change_12m") is not None:
        return _sign(row["change_12m"] - PCE_GOAL, "12-month rise below the Fed's 2% goal",
                     "12-month rise above the Fed's 2% goal", "12-month rise at the Fed's 2% goal")
    if sid == "A191RL1Q225SBEA":
        return _sign(x, "output shrank in the latest quarter", "output grew in the latest quarter",
                     "output unchanged in the latest quarter")
    return None


def _r(x) -> float | None:
    return None if x is None or not np.isfinite(x) else round(float(x), 4)


def _change(v: pd.Series, i: int, back: int, kind: str) -> float | None:
    if i - back < 0:
        return None
    a, b = float(v.iloc[i - back]), float(v.iloc[i])
    if not (np.isfinite(a) and np.isfinite(b)):
        return None
    if kind == "pct":
        return _r((b / a - 1) * 100) if a else None
    return _r(b - a)


def vintages(rows: list[dict]) -> pd.DataFrame:
    """ALFRED rows (date, value, realtime_start, realtime_end) as a frame; missing values ('.') dropped."""
    if not rows:
        return pd.DataFrame(columns=["date", "value", "rs", "re"])
    df = pd.DataFrame(rows)
    df = df[~df["value"].isin([".", ""])]
    return pd.DataFrame({"date": pd.to_datetime(df["date"]), "value": df["value"].astype(float),
                         "rs": pd.to_datetime(df["realtime_start"]),
                         "re": pd.to_datetime(df["realtime_end"].replace("9999-12-31", "2262-04-11"))})


def as_of(rows: list[dict] | pd.DataFrame, day: pd.Timestamp) -> pd.DataFrame:
    """The value current at `day` for each date, with the date it became current (`known_from`)."""
    df = rows if isinstance(rows, pd.DataFrame) else vintages(rows)
    live = df[(df["rs"] <= day) & (df["re"] >= day)]
    live = live.sort_values(["date", "rs"]).groupby("date").tail(1)
    return live.rename(columns={"rs": "known_from"})[["date", "value", "known_from"]].reset_index(drop=True)


def revised_row(sid: str, rows: list[dict], day: pd.Timestamp) -> dict:
    block, name, units, kind, freq = REVISED[sid]
    v = as_of(rows, day)
    v = v[v["date"] <= day]
    out = {"series": sid, "block": block, "name": name, "units": units, "kind": kind, "freq": freq,
           "source": "ALFRED", "level": None, "observed": None, "known_from": None,
           "change_3m": None, "change_12m": None}
    if v.empty:
        return out | {"missing": "no value known by this day"}
    i = len(v) - 1
    p3, p12 = PERIODS[freq]
    return out | {"level": _r(v["value"].iloc[i]), "observed": str(v["date"].iloc[i].date()),
                  "known_from": str(v["known_from"].iloc[i].date()),
                  "change_3m": _change(v["value"], i, p3, kind), "change_12m": _change(v["value"], i, p12, kind)}


def market_row(p: Panel, sid: str, day: pd.Timestamp) -> dict:
    block, name, units, kind = MARKET[sid]
    out = {"series": sid, "block": block, "name": name, "units": units, "kind": kind, "freq": "d",
           "source": "stored", "level": None, "observed": None, "known_from": None,
           "change_3m": None, "change_12m": None}
    raw = p.macro_series(sid).loc[:day]
    if raw.empty:
        return out | {"missing": "not stored"}
    dates = p.dates[p.dates <= day]
    on_days = raw.reindex(dates)
    aligned = on_days.ffill(limit=MAX_CARRY)
    if not len(dates) or not np.isfinite(aligned.iloc[-1]):
        return out | {"missing": f"no value within {MAX_CARRY} sessions of the day"}
    last = on_days.dropna().index[-1]
    p3, p12 = PERIODS["d"]
    i = len(aligned) - 1
    return out | {"level": _r(aligned.iloc[-1]), "observed": str(last.date()), "known_from": str(last.date()),
                  "change_3m": _change(aligned, i, p3, kind), "change_12m": _change(aligned, i, p12, kind)}


def _priced(rows: dict[str, dict], p: Panel, day: pd.Timestamp) -> dict | None:
    """The 2-year yield minus the target range's midpoint: what is priced for policy over two years."""
    up, lo = p.macro_series("DFEDTARU").loc[:day], p.macro_series("DFEDTARL").loc[:day]
    y2 = rows.get("DGS2") or {}
    if up.empty or lo.empty or y2.get("level") is None:
        return None
    mid = (float(up.iloc[-1]) + float(lo.iloc[-1])) / 2
    return {"series": "DGS2-target_mid", "block": "policy", "name": "2-year minus the target midpoint",
            "units": "% points", "kind": "diff", "freq": "d", "source": "stored", "level": _r(y2["level"] - mid),
            "observed": y2["observed"], "known_from": y2["known_from"], "change_3m": None, "change_12m": None}


Fetch = Callable[[str, pd.Timestamp], list[dict]]


def alfred_fetch(key: str) -> Fetch:
    """One ALFRED request per series: every vintage period from LOOKBACK_DAYS before the day to the day."""
    from .data import fred

    def get(sid: str, day: pd.Timestamp) -> list[dict]:
        start = (day - pd.Timedelta(days=LOOKBACK_DAYS)).date()
        data = fred._get("series/observations", key, series_id=sid, observation_start=str(start),
                         realtime_start=str(start), realtime_end=str(day.date()))
        return data.get("observations", [])

    return get


# A revised series whose fetch failed: plain words, the exception to the run log (the planner, 2026-12-05). The
# "fetch failed" prefix is what jobs.attach_alfred selects on for this section, which has no `kind`.
FETCH_FAILED = "fetch failed tonight"


def build(p: Panel, day, fetch: Fetch | None, log_fn=print) -> dict:
    """The pack's `conditions` section. `fetch` None: revised series not fetched (an analysis from stored
    data only); each is listed as missing. A series whose fetch fails is listed with the reason."""
    day = pd.Timestamp(day).normalize()
    rows: dict[str, dict] = {}
    for sid, (block, name, units, kind, freq) in REVISED.items():
        if fetch is None:
            rows[sid] = {"series": sid, "block": block, "name": name, "units": units, "kind": kind, "freq": freq,
                         "source": "ALFRED", "level": None, "observed": None, "known_from": None,
                         "change_3m": None, "change_12m": None, "missing": "not fetched (stored data only)"}
            continue
        try:
            rows[sid] = revised_row(sid, fetch(sid, day), day)
        except Exception as e:  # noqa: BLE001 - one series failing is a gap in the panel, not a stop
            log_fn(f"  conditions {sid}: fetch failed: {type(e).__name__}: {e}"[:300])
            rows[sid] = revised_row(sid, [], day) | {"missing": FETCH_FAILED}
    for sid in MARKET:
        rows[sid] = market_row(p, sid, day)
    pr = _priced(rows, p, day)
    if pr:
        rows[pr["series"]] = pr
    for r in rows.values():
        r["reading"] = reading(r, rows)
    blocks = [{"block": b, "label": label, "rows": [r for r in rows.values() if r["block"] == b and "missing" not in r]}
              for b, label in BLOCKS.items()]
    missing = [{"series": r["series"], "name": r["name"], "reason": r["missing"]} for r in rows.values()
               if "missing" in r]
    return {"version": VERSION, "label": LABEL, "asof": str(day.date()), "rule": RULE, "units": UNITS,
            "blocks": blocks, "missing": missing}
