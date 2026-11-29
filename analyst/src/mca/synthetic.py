"""A synthetic market for tests and the offline demo.

Returns come from a factor model with fat tails and volatility clustering,
so the statistics behave roughly as they would on real data. Known shocks
are planted on chosen dates, so a test can ask: did the engine flag what
we planted, and did it stay quiet on ordinary days?

This is not market data. Nothing learned from it applies to real markets.
"""

from __future__ import annotations

from dataclasses import dataclass, field

import numpy as np
import pandas as pd

from .panel import Panel
from .universe import FOCUS_DRIVER, SECTOR_FUNDS, UNIVERSE, universe_meta

CHIPS = [t for t, d in FOCUS_DRIVER.items() if d == "SOXX"] + ["SOXX", "SMH"]


@dataclass
class Plants:
    chip_crash: pd.Timestamp       # chips fall together ~8 typical days
    stock_bond_break: pd.Timestamp  # stocks and bonds fall together, hard
    volume_spike: pd.Timestamp     # one stock trades 8x volume on a normal price day
    volume_ticker: str = "KTOS"
    quiet: list[pd.Timestamp] = field(default_factory=list)  # untouched days
    # Not planted: an ordinary day that scores "busy" by chance (a currency cluster, 10 flags
    # against 5.2 expected). For fixtures that need the verdict between quiet and unusual.
    busy: pd.Timestamp | None = None
    # The benchmark check's three states other than ok. SPY otherwise tracks its members to a few
    # basis points, so every other day reads ok.
    spy_gap: pd.Timestamp | None = None          # SPY closes 0.6% below its members (state_today gap)
    spy_gap_earlier: pd.Timestamp | None = None  # a gap two trading days before this day, none on it
    spy_unchecked: pd.Timestamp | None = None    # the largest members have no close, so no rebuild
    missing_members: list[str] = field(default_factory=list)


def _garch(n: int, rng: np.random.Generator, omega=0.02, a=0.08, b=0.90, df=4, scale=1.0) -> np.ndarray:
    """GARCH(1,1) with Student-t shocks, unit long-run variance, times `scale`."""
    t = rng.standard_t(df, n) / np.sqrt(df / (df - 2))
    var = np.empty(n)
    out = np.empty(n)
    var[0] = omega / (1 - a - b)
    for i in range(n):
        if i:
            var[i] = omega + a * out[i - 1] ** 2 + b * var[i - 1]
        out[i] = np.sqrt(var[i]) * t[i]
    return out / np.sqrt(omega / (1 - a - b)) * scale


def make_panel(start="2010-01-04", end="2025-06-30", seed: int = 7) -> tuple[Panel, Plants]:
    rng = np.random.default_rng(seed)
    dates = pd.bdate_range(start, end)
    n = len(dates)
    tick = [i.ticker for i in UNIVERSE]
    meta = universe_meta()

    mkt = _garch(n, rng, scale=0.010) + 0.0003
    # Daily 10-year yield change in percentage points (~5 bp typical). Yields
    # rise with stocks on ordinary days, so stocks and long bonds usually move
    # opposite ways, as they did for most of 2000-2020.
    rates = 0.05 * (0.5 * mkt / 0.010 + np.sqrt(0.75) * _garch(n, rng))
    sec_f = {s: _garch(n, rng, scale=0.006) for s in SECTOR_FUNDS}
    chip_f = _garch(n, rng, scale=0.010)
    dollar = _garch(n, rng, scale=0.004)
    gold = _garch(n, rng, scale=0.009)
    oil = _garch(n, rng, scale=0.020)

    plants = Plants(
        chip_crash=dates[-400],
        stock_bond_break=dates[-250],
        volume_spike=dates[-150],
        quiet=[dates[-300], dates[-200], dates[-100], dates[-50]],
        busy=pd.Timestamp("2024-06-04"),
        spy_gap=pd.Timestamp("2024-10-11"),
        spy_gap_earlier=dates[-150],
        spy_unchecked=dates[-300],
    )
    # Plant 1: the chip factor alone falls ~7%; the rest of the market is ordinary.
    chip_f[n - 400] = -0.07
    # Plant 2: stocks fall 4% while yields jump 25 bp, so long bonds fall too.
    mkt[n - 250] = -0.04
    rates[n - 250] = 0.25

    R = pd.DataFrame(index=dates, columns=tick, dtype=float)
    for t in tick:
        cls = meta.at[t, "asset_class"]
        sec = meta.at[t, "sector"]
        idio = _garch(n, rng, scale=0.004 if cls != "stock" else 0.015)
        if t in ("SPY", "DIA"):
            r = mkt + 0.1 * idio
        elif t in ("QQQ",):
            r = 1.15 * mkt + 0.5 * sec_f["Information Technology"] - 0.02 * rates + 0.2 * idio
        elif t in ("IWM",):
            r = 1.2 * mkt + 0.6 * idio
        elif t == "RSP":
            r = 0.98 * mkt + 0.3 * idio
        elif t in CHIPS:
            r = 1.4 * mkt + 0.5 * sec_f["Information Technology"] + chip_f - 0.03 * rates + (0.2 if cls == "sector" else 0.6) * idio
        elif cls == "sector" and t in {f.ticker for f in SECTOR_FUNDS.values()}:
            r = rng.uniform(0.7, 1.2) * mkt + sec_f[meta.at[t, "sector"]] + 0.2 * idio
        elif t == "IGV":
            r = 1.2 * mkt + 0.8 * sec_f["Information Technology"] - 0.03 * rates + 0.4 * idio
        elif cls == "international":
            r = rng.uniform(0.6, 0.9) * mkt - 0.4 * dollar + 1.5 * idio
        elif cls == "rates":
            dur = {"TLT": 17, "IEF": 8, "SHY": 2, "TIP": 7}.get(t, 8)
            r = -dur * rates / 100 + 0.0005 * idio / 0.004 * 0.1
        elif cls == "credit":
            r = (0.25 if t == "HYG" else 0.05) * mkt - (4 if t == "HYG" else 8) * rates / 100 + 0.3 * idio
        elif t in ("GLD", "SLV"):
            r = gold * (1.6 if t == "SLV" else 1) - 0.3 * dollar + 0.3 * idio
        elif t in ("USO",):
            r = oil + 0.2 * idio
        elif cls == "commodity":
            r = 0.3 * mkt + 0.5 * oil * (t == "UNG") + 3 * idio
        elif t == "UUP":
            r = dollar
        elif cls == "fx":
            r = -0.8 * dollar + 0.5 * idio
        elif cls == "crypto":
            r = 1.5 * mkt + 8 * idio
        elif cls == "volatility":
            continue
        else:  # stock
            beta = rng.uniform(0.7, 1.5)
            sf = sec_f.get(sec, 0.0) if isinstance(sec, str) else 0.0
            r = beta * mkt + sf + idio
        R[t] = r

    # SPY holds the stocks: its return is the cap-weighted members' return plus a few basis points of
    # tracking noise, so the member rebuild agrees with it as the real one does. Weights and noise come
    # from their own generator, leaving every other series' draws unchanged.
    stocks = [t for t in tick if meta.at[t, "asset_class"] == "stock"]
    wrng = np.random.default_rng(seed + 1)
    weights = pd.Series(wrng.pareto(1.2, len(stocks)) + 0.2, index=stocks)
    px = (1 + R[stocks]).cumprod()
    cap = (px.shift(1).fillna(1.0) / px.iloc[-1]) * weights  # weight at the start of each day
    R["SPY"] = (R[stocks] * cap).sum(axis=1) / cap.sum(axis=1) + 0.0002 * wrng.standard_normal(n)
    # Plant: SPY trades 0.6% below its holdings for a day and stays there (a 2026-06-26-style gap).
    R.loc[plants.spy_gap, "SPY"] -= 0.006
    R.loc[dates[dates.get_loc(plants.spy_gap_earlier) - 2], "SPY"] -= 0.006

    close = 100 * (1 + R.fillna(0)).cumprod()
    # VIX: mean-reverting log level that jumps when the market falls.
    lv = np.empty(n)
    lv[0] = np.log(18)
    spy = R["SPY"].to_numpy()
    for i in range(1, n):
        lv[i] = lv[i - 1] + 0.03 * (np.log(18) - lv[i - 1]) - 4.0 * min(spy[i], 0) - 1.0 * max(spy[i], 0) + 0.04 * rng.standard_normal()
    close["VIX"] = np.exp(lv)
    # Plant: no close for the largest members on one day (over 10% of the weight), so the member
    # rebuild lacks coverage there and the benchmark is unchecked.
    order = weights.sort_values(ascending=False)
    plants.missing_members = list(order.index[: int((order.cumsum() / order.sum() < 0.1).sum()) + 1])
    close.loc[plants.spy_unchecked, plants.missing_members] = np.nan

    vol = pd.DataFrame(index=dates, columns=close.columns, dtype=float)
    for t in close.columns:
        base = 1e6 * rng.uniform(1, 50)
        scale_t = R[t].abs().rolling(250, min_periods=20).median().bfill().fillna(0.01) if t in R else 0.01
        shock = (R[t].abs() / scale_t).clip(upper=10).fillna(0) if t in R else 0
        vol[t] = base * np.exp(0.35 * rng.standard_normal(n) + 0.12 * shock)
    vol.loc[plants.volume_spike, plants.volume_ticker] *= 8

    y10 = 2.5 + np.cumsum(rates)
    y10 = np.clip(y10, 0.5, 6.0)
    y2 = y10 - 0.8 + 0.3 * np.sin(np.arange(n) / 500)
    macro = pd.DataFrame({
        "DGS10": y10, "DGS2": y2, "DGS3MO": y2 - 0.3, "DGS30": y10 + 0.4,
        "VIXCLS": close["VIX"].to_numpy(),
        "BAMLH0A0HYM2": 4 + np.cumsum(-0.01 * mkt / 0.01 * 0.02 + 0.005 * rng.standard_normal(n)).clip(-2, 6),
        "DTWEXBGS": 100 * np.cumprod(1 + dollar),
        "DCOILWTICO": 70 * np.cumprod(1 + oil),
    }, index=dates)

    # Every stock in the universe stands in for an S&P member, weighted by a made-up size.
    meta.loc[stocks, "is_sp500"] = True
    meta.loc[stocks, "index_weight"] = weights

    # FRED's index levels, as the live panel has them, so the benchmark's FRED comparisons run too:
    # the S&P 500 is the member rebuild itself (so it agrees with the member check, gaps and the
    # unchecked day included), the Nasdaq-100 and the Dow are QQQ and DIA's own levels.
    from .stats.quality import index_from_members

    panel = Panel(close=close, volume=vol, macro=macro, meta=meta)
    rebuilt = index_from_members(panel).reindex(dates)
    level = 4000 * (1 + rebuilt.fillna(0)).cumprod()
    panel.macro["SP500"] = level.where(rebuilt.notna() | (level.index == dates[0]))
    panel.macro["NASDAQ100"] = close["QQQ"] * 150
    panel.macro["DJIA"] = close["DIA"] * 330
    return panel, plants


def intraday_sessions(panel: Panel, day, tickers: list[str], gap_share: float, missing: tuple[str, ...] = (),
                      wiggle: float = 0.15) -> dict[str, dict]:
    """Synthetic 5-minute bars for `tickers` on `day`, for fixtures and the offline demo.

    Every path has the same shape: `gap_share` of the day's move in place at the open, the rest
    added through the session with a swing of `wiggle` (zero at both ends), so the last bar
    closes at the day's close. Tickers in `missing` get no bars (a vendor that served none).
    Not market data.
    """
    from . import clock

    d = pd.Timestamp(day).normalize()
    o, c = clock.session(d)
    starts = pd.date_range(o, c - pd.Timedelta(minutes=5), freq="5min")
    k = np.arange(1, len(starts) + 1) / len(starts)
    share = gap_share + (1 - gap_share) * k + wiggle * np.sin(2 * np.pi * k)
    out = {}
    for t in tickers:
        if t in missing or t not in panel.close.columns or d not in panel.close.index:
            continue
        px = panel.close[t].loc[:d].dropna()
        if len(px) < 2 or px.index[-1] != d:
            continue
        prior, close = float(px.iloc[-2]), float(px.iloc[-1])
        path = prior + (close - prior) * share
        opens = np.r_[prior + (close - prior) * gap_share, path[:-1]]
        bars = pd.DataFrame({"open": opens, "high": np.maximum(opens, path), "low": np.minimum(opens, path),
                             "close": path, "volume": 1000.0}, index=starts)
        out[t] = {"bars": bars, "open": float(opens[0]), "close": close}
    return out
