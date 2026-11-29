"""About twenty numbers that describe the state of the market each day.

Used to find past days whose conditions most resembled today. History
repeats in conditions, not headlines.
"""

from __future__ import annotations

import numpy as np
import pandas as pd

from ..panel import Panel
from .checks import breadth_series

FEATURES = {
    "spy_ret_1d": "S&P 500 (SPY) return today",
    "spy_ret_5d": "SPY return over 5 days",
    "spy_ret_20d": "SPY return over 20 days",
    "spy_dist_200d": "SPY distance from its 200-day average",
    "spy_rvol_20d": "SPY realized volatility, 20 days, annualized",
    "vix_level": "VIX level",
    "vix_chg_1d": "VIX change today (log)",
    "y10_chg_1d_bp": "10-year yield change today, basis points",
    "y10_chg_20d_bp": "10-year yield change over 20 days, basis points",
    "curve_2s10s": "10-year minus 2-year yield, percentage points",
    "curve_chg_20d_bp": "Change in 2s10s over 20 days, basis points",
    "hy_oas": "High-yield credit spread, percentage points",
    "hy_oas_chg_20d_bp": "High-yield spread change over 20 days, basis points",
    "dollar_ret_20d": "US dollar return over 20 days",
    "oil_ret_20d": "Oil return over 20 days",
    "gold_ret_20d": "Gold return over 20 days",
    "breadth_1d": "Share of S&P 500 stocks rising today",
    "breadth_10d": "Average share rising over 10 days",
    "rsp_spy_20d": "Equal-weight minus cap-weight S&P 500, 20 days",
    "iwm_spy_20d": "Small caps minus S&P 500, 20 days",
    "stock_bond_corr_60d": "60-day correlation of SPY and long Treasuries (TLT)",
}


def _price(p: Panel, ticker: str, macro_fallback: str | None = None) -> pd.Series:
    if p.has(ticker):
        return p.close[ticker]
    if macro_fallback:
        return p.macro_series(macro_fallback).reindex(p.dates).ffill(limit=3)
    return pd.Series(np.nan, index=p.dates)


def _macro(p: Panel, name: str) -> pd.Series:
    # FRED daily series can post a business day late; carry forward at most 3 days.
    return p.macro_series(name).reindex(p.dates).ffill(limit=3)


def compute(p: Panel) -> pd.DataFrame:
    idx = p.dates
    rets = p.returns()
    f = pd.DataFrame(index=idx)
    spy = _price(p, "SPY")
    f["spy_ret_1d"] = spy.pct_change(fill_method=None)
    f["spy_ret_5d"] = spy.pct_change(5, fill_method=None)
    f["spy_ret_20d"] = spy.pct_change(20, fill_method=None)
    f["spy_dist_200d"] = spy / spy.rolling(200, min_periods=200).mean() - 1
    f["spy_rvol_20d"] = f["spy_ret_1d"].rolling(20, min_periods=15).std() * np.sqrt(252)
    vix = p.vix().reindex(idx).ffill(limit=3)
    f["vix_level"] = vix
    f["vix_chg_1d"] = np.log(vix).diff()
    y10, y2 = _macro(p, "DGS10"), _macro(p, "DGS2")
    f["y10_chg_1d_bp"] = y10.diff() * 100
    f["y10_chg_20d_bp"] = y10.diff(20) * 100
    curve = (y10 - y2) if y2.notna().any() else _macro(p, "T10Y2Y")
    f["curve_2s10s"] = curve
    f["curve_chg_20d_bp"] = curve.diff(20) * 100
    hy = _macro(p, "BAMLH0A0HYM2")
    f["hy_oas"] = hy
    f["hy_oas_chg_20d_bp"] = hy.diff(20) * 100
    f["dollar_ret_20d"] = _price(p, "UUP", "DTWEXBGS").pct_change(20, fill_method=None)
    f["oil_ret_20d"] = _price(p, "USO", "DCOILWTICO").pct_change(20, fill_method=None)
    f["gold_ret_20d"] = _price(p, "GLD").pct_change(20, fill_method=None)
    br = breadth_series(p, rets).reindex(idx)
    f["breadth_1d"] = br
    f["breadth_10d"] = br.rolling(10, min_periods=7).mean()
    for t, col in (("RSP", "rsp_spy_20d"), ("IWM", "iwm_spy_20d")):
        x = _price(p, t)
        f[col] = x.pct_change(20, fill_method=None) - f["spy_ret_20d"]
    if p.has("TLT"):
        f["stock_bond_corr_60d"] = rets["SPY"].rolling(60, min_periods=40).corr(rets["TLT"])
    elif y10.notna().any():
        # Before TLT existed (2002): bonds rise when yields fall.
        f["stock_bond_corr_60d"] = f["spy_ret_1d"].rolling(60, min_periods=40).corr(-y10.diff())
    else:
        f["stock_bond_corr_60d"] = np.nan
    return f[list(FEATURES)]
