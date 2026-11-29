"""Sector table, market/sector/company split, index drivers and movers.

Only the leftover after the market's share and the sector's share is about
the company itself. Index drivers rank by contribution (weight x return),
not by raw return, because a raw gainers list is mostly small jumpy stocks.
"""

from __future__ import annotations

import numpy as np
import pandas as pd

from ..panel import Panel
from ..universe import SECTOR_FUNDS
from . import robust
from .checks import driver_for
from .regression import rolling_ols


def sector_table(p: Panel, asof, rets: pd.DataFrame) -> pd.DataFrame:
    rows = []
    for sector, inst in SECTOR_FUNDS.items():
        t = inst.ticker
        if t not in rets.columns or not np.isfinite(rets[t].get(asof, np.nan)):
            continue
        r = robust.score(rets[t], asof)
        rows.append({
            "sector": sector, "ticker": t, "return": float(rets.at[asof, t]),
            "vs_spy": float(rets.at[asof, t] - rets["SPY"].get(asof, np.nan)) if "SPY" in rets else np.nan,
            "z": r.z if r else np.nan, "percentile": r.percentile if r else np.nan,
            **robust.counts(r),
        })
    return pd.DataFrame(rows).sort_values("return", ascending=False).reset_index(drop=True) if rows else pd.DataFrame()


def split_move(p: Panel, ticker: str, asof, rets: pd.DataFrame, window: int = 60) -> dict | None:
    """Split one day's return into market share + sector share + leftover.

    market  = beta_m * r_SPY                    (beta from the prior 60 days)
    sector  = beta_s * e_sector                 (e_sector: the sector fund's move not explained by SPY)
    leftover = r - market - sector              (the part about the company)
    The three parts add to the return exactly.
    """
    if ticker not in rets.columns or "SPY" not in rets.columns:
        return None
    r = rets[ticker]
    if not np.isfinite(r.get(asof, np.nan)):
        return None
    spy = rets["SPY"].rename("x")
    sec = driver_for(p, ticker)
    _, cm = rolling_ols(r, spy, window)
    beta_m = float(cm.at[asof, "x"])
    market = beta_m * float(spy.at[asof])
    sector_part, beta_s, sec_ticker = 0.0, np.nan, None
    if sec and sec != "SPY" and sec in rets.columns and np.isfinite(rets[sec].get(asof, np.nan)):
        sec_ticker = sec
        # The sector fund's own move net of the market (beta fitted on prior days).
        e_sec = rets[sec] - rolling_ols(rets[sec], spy, window)[1]["x"] * spy
        resid_after_mkt = r - cm["x"] * spy
        _, cs = rolling_ols(resid_after_mkt, e_sec.rename("x"), window)
        beta_s = float(cs.at[asof, "x"])
        sector_part = beta_s * float(e_sec.at[asof])
    total = float(r.at[asof])
    return {
        "ticker": ticker, "return": total, "market": market, "sector": sector_part,
        "leftover": total - market - sector_part, "beta_market": beta_m,
        "sector_fund": sec_ticker, "beta_sector": beta_s,
    }


def index_drivers(p: Panel, asof, rets: pd.DataFrame, top: int = 10, exclude=()) -> pd.DataFrame:
    """S&P 500 members ranked by contribution = index weight x return. `exclude`: names held
    back as suspect data (weights are still shares of the whole index)."""
    if p.meta.empty or "index_weight" not in p.meta.columns:
        return pd.DataFrame()
    w = pd.to_numeric(p.meta["index_weight"], errors="coerce").dropna()
    w = w[w.index.isin(rets.columns)]
    if w.empty or asof not in rets.index:
        return pd.DataFrame()
    w = w / w.sum()
    w = w[~w.index.isin(set(exclude))]
    r = rets.loc[asof, w.index]
    contrib = (w * r).dropna()
    df = pd.DataFrame({"weight": w, "return": r, "contribution": contrib}).dropna()
    df["sector"] = [p.sector_of(t) for t in df.index]
    df = df.reindex(df["contribution"].abs().sort_values(ascending=False).index)
    df.index.name = "ticker"
    return df.head(top).reset_index()


def movers_by_rarity(p: Panel, asof, rets: pd.DataFrame, members: list[str] | None = None, top: int = 10,
                     exclude=()) -> pd.DataFrame:
    """S&P 500 movers ranked by how rare the move was for that stock, not by raw size
    (`exclude`: names held back as suspect data)."""
    members = members if members is not None else p.sp500_members()
    rows = []
    for t in (m for m in members if m not in set(exclude)):
        if t not in rets.columns or not np.isfinite(rets[t].get(asof, np.nan)):
            continue
        sc = robust.score(rets[t], asof)
        if sc is None:
            continue
        rows.append({"ticker": t, "return": sc.value, "z": sc.z, "percentile": sc.percentile,
                     **robust.counts(sc), "sector": p.sector_of(t)})
    if not rows:
        return pd.DataFrame()
    df = pd.DataFrame(rows)
    df["abs_z"] = df["z"].abs()
    return df.sort_values(["percentile", "abs_z"], ascending=False).head(top).drop(columns="abs_z").reset_index(drop=True)


def edges(p: Panel, asof, tickers: list[str] | None = None, exclude=()) -> pd.DataFrame:
    """52-week highs and lows today (informational, not flags)."""
    rows = []
    for t in (x for x in (tickers or p.tickers()) if x not in set(exclude)):
        c = p.close[t].dropna() if t in p.close.columns else pd.Series(dtype=float)
        if len(c) < 253 or c.index[-1] != asof:
            continue
        prior = c.iloc[-253:-1]
        if c.iloc[-1] > prior.max():
            rows.append({"ticker": t, "edge": "52-week high", "close": float(c.iloc[-1])})
        elif c.iloc[-1] < prior.min():
            rows.append({"ticker": t, "edge": "52-week low", "close": float(c.iloc[-1])})
    return pd.DataFrame(rows)
