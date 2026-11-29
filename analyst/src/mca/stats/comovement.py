"""How things move together: correlation, sensitivity, lead-lag and packs.

Each is measured over 20, 60 and 250 trading days so a relationship can be
seen strengthening or fading. Two things moving together does not mean one
causes the other, so everything here is labelled "Associated" downstream.
"""

from __future__ import annotations

import numpy as np
import pandas as pd
from scipy.cluster.hierarchy import fcluster, linkage
from scipy.spatial.distance import squareform

from ..universe import FOCUS_BENCHMARKS, FOCUS_GROUP, WATCHLIST

MAJOR_ASSETS = ["SPY", "QQQ", "IWM", "TLT", "HYG", "GLD", "USO", "UUP", "BTC-USD"]


def comovement_universe(available: list[str]) -> list[str]:
    seen, out = set(), []
    for t in FOCUS_GROUP + FOCUS_BENCHMARKS + WATCHLIST + MAJOR_ASSETS:
        if t in available and t not in seen:
            seen.add(t)
            out.append(t)
    return out


def _window(rets: pd.DataFrame, tickers: list[str], asof, window: int) -> pd.DataFrame:
    return rets.loc[:asof, tickers].iloc[-window:]


def correlation_matrix(rets: pd.DataFrame, tickers: list[str], asof, window: int) -> pd.DataFrame:
    return _window(rets, tickers, asof, window).corr(min_periods=max(10, window // 2))


def betas(rets: pd.DataFrame, tickers: list[str], benchmark: str, asof, window: int) -> pd.Series:
    w = _window(rets, list(dict.fromkeys(tickers + [benchmark])), asof, window)
    x = w[benchmark]
    var = x.var()
    return pd.Series({t: w[t].cov(x) / var if var > 0 else np.nan for t in tickers if t != benchmark})


def lead_lag(rets: pd.DataFrame, tickers: list[str], asof, window: int = 250, top: int = 10, alpha: float = 0.05) -> pd.DataFrame:
    """corr(leader yesterday, follower today), kept only where it clears a bar
    corrected for the number of pairs tried.

    With 40 tickers there are 1,560 ordered pairs; at a plain 5% bar about 78
    would pass by chance. The Bonferroni bar keeps the chance of even one
    false entry near `alpha`.

    Daily bars can only show next-day lead-lag. Intraday lead-lag (does TSM's
    morning say anything about SOXX by the close?) needs the intraday table.
    """
    w = _window(rets, tickers, asof, window + 1)
    lagged = w.shift(1).iloc[1:]
    now = w.iloc[1:]
    n = len(now)
    if n < 60:
        return pd.DataFrame(columns=["leader", "follower", "corr", "n"])
    a = (lagged - lagged.mean()) / lagged.std()
    b = (now - now.mean()) / now.std()
    m = (a.T @ b) / (n - 1)  # rows: leader, cols: follower
    rows = []
    from scipy.stats import norm

    pairs = max(1, len(m.index) * (len(m.columns) - 1))
    bar = norm.ppf(1 - alpha / (2 * pairs)) / np.sqrt(n)
    for leader in m.index:
        for follower in m.columns:
            if leader == follower:
                continue
            c = m.at[leader, follower]
            if np.isfinite(c) and abs(c) > bar:
                rows.append({"leader": leader, "follower": follower, "corr": float(c), "n": n})
    df = pd.DataFrame(rows, columns=["leader", "follower", "corr", "n"])
    if df.empty:
        return df
    return df.reindex(df["corr"].abs().sort_values(ascending=False).index).head(top).reset_index(drop=True)


def packs(rets: pd.DataFrame, tickers: list[str], asof, window: int = 60, min_corr: float = 0.5) -> list[list[str]]:
    """Groups that have been trading as one lately, whatever their official sector.

    Average-linkage clustering on distance 1 - correlation, cut where the
    average correlation inside a group falls below `min_corr`.
    """
    c = correlation_matrix(rets, tickers, asof, window).dropna(how="all").dropna(axis=1, how="all")
    keep = [t for t in c.index if t in c.columns]
    c = c.loc[keep, keep].fillna(0.0)
    if len(c) < 3:
        return []
    d = (1 - c).clip(lower=0).to_numpy(copy=True)
    np.fill_diagonal(d, 0.0)
    d = (d + d.T) / 2
    z = linkage(squareform(d, checks=False), method="average")
    labels = fcluster(z, t=1 - min_corr, criterion="distance")
    groups: dict[int, list[str]] = {}
    for t, lab in zip(c.index, labels):
        groups.setdefault(int(lab), []).append(t)
    out = [sorted(g) for g in groups.values() if len(g) >= 2]
    return sorted(out, key=len, reverse=True)


def correlation_changes(rets: pd.DataFrame, tickers: list[str], asof, window: int = 60, lag: int = 5, top: int = 5) -> pd.DataFrame:
    """Pairs whose 60-day correlation changed most over the past week."""
    idx = rets.loc[:asof].index
    if len(idx) <= window + lag:
        return pd.DataFrame(columns=["a", "b", "corr_now", "corr_before", "change"])
    then = idx[-1 - lag]
    now_c = correlation_matrix(rets, tickers, asof, window)
    then_c = correlation_matrix(rets, tickers, then, window)
    rows = []
    for i, a in enumerate(tickers):
        for b in tickers[i + 1:]:
            x, y = now_c.at[a, b], then_c.at[a, b]
            if np.isfinite(x) and np.isfinite(y):
                rows.append({"a": a, "b": b, "corr_now": float(x), "corr_before": float(y), "change": float(x - y)})
    df = pd.DataFrame(rows, columns=["a", "b", "corr_now", "corr_before", "change"])
    if df.empty:
        return df
    return df.reindex(df["change"].abs().sort_values(ascending=False).index).head(top).reset_index(drop=True)


def relationship_rows(rets: pd.DataFrame, pairs: list[tuple[str, str]], asof, windows=(20, 60, 250)) -> pd.DataFrame:
    """Long rows for the `relationships` table: one per tracked pair per window.

    Only tracked pairs are stored (each name against SPY and its usual driver,
    plus the watched pairs), about 300 rows a day. The full matrix is cheap to
    recompute and would cost ~600,000 rows a year.
    """
    rows = []
    tickers = sorted({t for pr in pairs for t in pr if t in rets.columns})
    for w in windows:
        c = correlation_matrix(rets, tickers, asof, w)
        win = _window(rets, tickers, asof, w)
        lag = win.shift(1)
        for a, b in pairs:
            if a not in c.index or b not in c.index:
                continue
            corr = c.at[a, b]
            if not np.isfinite(corr):
                continue
            va = win[a].var()
            beta = win[b].cov(win[a]) / va if va > 0 else np.nan  # b's move per 1% move in a
            rows.append({
                "date": pd.Timestamp(asof).date(), "a": a, "b": b, "window": w,
                "correlation": float(corr), "beta": float(beta),
                "lead_a_to_b": float(lag[a].corr(win[b])), "lead_b_to_a": float(lag[b].corr(win[a])),
            })
    return pd.DataFrame(rows)


def summary(rets: pd.DataFrame, available: list[str], asof) -> dict:
    tickers = [t for t in comovement_universe(available) if rets[t].loc[:asof].iloc[-60:].notna().sum() >= 40]
    if len(tickers) < 3:
        return {}
    out = {
        "tickers": tickers,
        "packs_60d": packs(rets, tickers, asof, 60),
        "changes_week": correlation_changes(rets, tickers, asof).to_dict("records"),
        "lead_lag_250d": lead_lag(rets, tickers, asof).to_dict("records"),
    }
    if "SPY" in rets.columns:
        out["beta_to_spy_60d"] = betas(rets, [t for t in tickers if t != "SPY"], "SPY", asof, 60).round(3).to_dict()
    if "SOXX" in rets.columns:
        chips = [t for t in tickers if t in FOCUS_GROUP[:15]]
        out["beta_to_soxx_60d"] = betas(rets, chips, "SOXX", asof, 60).round(3).to_dict()
    return out
