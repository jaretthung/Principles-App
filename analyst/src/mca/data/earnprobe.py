"""Read-only probe: how far back EODHD and Finnhub serve EPS actuals and estimates for a few names.

Past cases show beat or miss only when the report's EPS and estimate are stored, and stored earnings go back
about two years. Before any backfill is built, this answers, per provider: the earliest report with both
numbers, the share of reports with an estimate by year, and whether the report's timing (before the open or
after the close) is given. Nothing is stored. `mca earnprobe` prints the report.
"""

from __future__ import annotations

from collections import defaultdict

import pandas as pd

NAMES = ("AAPL", "NVDA", "TXN", "UNH")
EODHD_FROM = "2000-01-01"
# Finnhub's calendar, one quarter at a few depths, asked one name at a time (symbol=): the whole market's
# calendar can come back cut short, which an empty answer for four names cannot tell from no history. The
# last two quarters are controls inside the ~2 years the daily job already stores: an empty control means the
# call, not the depth, is the problem. 4 names x 5 windows = 20 calls, under Finnhub's 60 a minute.
FINNHUB_WINDOWS = (("2015-01-01", "2015-03-31"), ("2020-01-01", "2020-03-31"), ("2023-01-01", "2023-03-31"),
                   ("2024-10-01", "2024-12-31"), ("2025-10-01", "2025-12-31"))
EODHD_TIMING = {"BeforeMarket": "bmo", "AfterMarket": "amc"}


def eodhd_rows(data) -> pd.DataFrame:
    """EODHD calendar/earnings rows as (ticker, date, actual, estimate, timing)."""
    rows = (data or {}).get("earnings") if isinstance(data, dict) else data
    out = []
    for r in rows or []:
        code = str(r.get("code") or "")
        out.append({"ticker": code.split(".")[0], "date": r.get("report_date") or r.get("date"),
                    "actual": r.get("actual"), "estimate": r.get("estimate"),
                    "timing": EODHD_TIMING.get(r.get("before_after_market") or "")})
    return pd.DataFrame(out, columns=["ticker", "date", "actual", "estimate", "timing"])


def finnhub_rows(df: pd.DataFrame) -> pd.DataFrame:
    """finnhub.earnings() rows in the same shape."""
    if df is None or df.empty:
        return pd.DataFrame(columns=["ticker", "date", "actual", "estimate", "timing"])
    return pd.DataFrame({"ticker": df["ticker"], "date": df["date"], "actual": df["actual"],
                         "estimate": df["expected"],
                         "timing": df["time_et"].where(df["time_et"].isin(["bmo", "amc"]), None)})


def num(s: pd.Series) -> pd.Series:
    return pd.to_numeric(s, errors="coerce")


def summarise(rows: pd.DataFrame) -> dict:
    """Per name: reports, the earliest with both numbers; by year: reports, share with an estimate, share timed."""
    if rows.empty:
        return {"reports": 0, "names": {}, "by_year": {}}
    r = rows.reset_index(drop=True)            # rows joined from several calls repeat index labels
    r["date"] = pd.to_datetime(r["date"], errors="coerce")
    r = r.dropna(subset=["date"]).reset_index(drop=True)
    both = num(r["actual"]).notna() & num(r["estimate"]).notna()
    names = {}
    for t, g in r.groupby("ticker"):
        b = g[both.loc[g.index]]
        names[t] = {"reports": len(g), "first": str(g["date"].min().date()),
                    "first_with_both": str(b["date"].min().date()) if len(b) else None}
    by_year: dict = defaultdict(dict)
    for y, g in r.groupby(r["date"].dt.year):
        by_year[int(y)] = {"reports": len(g), "with_estimate": round(float(num(g["estimate"]).notna().mean()), 2),
                           "with_both": round(float(both.loc[g.index].mean()), 2),
                           "timed": round(float(g["timing"].notna().mean()), 2)}
    return {"reports": len(r), "names": names, "by_year": dict(sorted(by_year.items()))}
