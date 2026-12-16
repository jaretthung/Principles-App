"""The nine kinds of unusual.

Every check returns one CheckResult per test it ran, flagged or not, so the
pipeline can count tests and print how many flags chance alone would give.
A test flags only when the robust z-score and the ten-year percentile agree.
"""

from __future__ import annotations

import math
from dataclasses import dataclass

import numpy as np
import pandas as pd

from ..config import Thresholds, Windows
from ..panel import Panel
from ..universe import FOCUS_DRIVER, SECTOR_FUNDS, WATCHED_PAIRS
from . import robust
from .regression import rolling_ols
from .types import CheckResult

NON_EQUITY = {"rates", "credit", "commodity", "fx", "volatility", "crypto"}
NO_VOLUME = {"fx", "volatility"}


@dataclass(frozen=True)
class CheckSpec:
    """Thresholds for one check. alpha is the ordinary-day flag rate, 1 - percentile."""

    z: float
    percentile: float
    side: str = "abs"
    z_lookback: int = 252
    pct_lookback: int = 2520
    min_pct_history: int = 500
    min_z_history: int = 60

    @property
    def alpha(self) -> float:
        return 1.0 - self.percentile


def default_specs(th: Thresholds, w: Windows) -> dict[str, CheckSpec]:
    base = dict(z=th.z, percentile=th.percentile, z_lookback=w.z_lookback,
                pct_lookback=w.pct_lookback, min_pct_history=w.pct_min_history)
    return {
        "size": CheckSpec(**base),
        "volume": CheckSpec(**{**base, "side": "high"}),
        "own_way": CheckSpec(**base),
        "broken_pair": CheckSpec(**{**base, "side": "high"}),
        "under_surface": CheckSpec(**base),
        "under_surface_spread": CheckSpec(**{**base, "side": "high"}),
        "fear_gauge": CheckSpec(**base),
        "streak": CheckSpec(**{**base, "side": "high", "z": 2.0}),
        "streak_dist": CheckSpec(**base),
        # Monthly releases have ~100-300 past values, so the bar is set where
        # the history can support it, and alpha rises to match.
        "data_surprise": CheckSpec(z=2.5, percentile=0.95, min_pct_history=12, min_z_history=12,
                                   z_lookback=60, pct_lookback=400),
        # GDELT keeps about three months, so the norm is the last 30 days.
        "news_spike": CheckSpec(z=3.0, percentile=0.95, side="high", z_lookback=30,
                                pct_lookback=90, min_pct_history=30, min_z_history=20),
    }


def rate(
    check: str,
    subject: str,
    series: pd.Series,
    asof: pd.Timestamp,
    spec: CheckSpec,
    detail: dict | None = None,
    can_flag: bool = True,
) -> CheckResult | None:
    """Score `series` at `asof` against its own past and apply the two-test rule."""
    r = robust.score(series, asof, spec.z_lookback, spec.pct_lookback, spec.side, spec.min_z_history)
    if r is None or not math.isfinite(r.z):
        return None
    if spec.side == "abs":
        direction = 1 if r.value >= r.median else -1
        z_ok = abs(r.z) >= spec.z
    elif spec.side == "high":
        direction, z_ok = 1, r.z >= spec.z
    else:
        direction, z_ok = -1, r.z <= -spec.z
    enough = r.n_history >= spec.min_pct_history
    pct_ok = enough and r.percentile >= spec.percentile
    d = dict(detail or {})
    if not enough:
        d["short_history"] = True
    if r.history_since:
        d.setdefault("history_since", r.history_since)
    d.setdefault("typical", r.scale)
    # The z's centre and how many prior values it was measured over, so a fact can say what z measures.
    d.setdefault("median", r.median)
    d.setdefault("z_days", int(min(spec.z_lookback, len(series.dropna().loc[:asof]) - 1)))
    return CheckResult(
        check=check, subject=subject, value=r.value, z=r.z, percentile=r.percentile,
        n_history=r.n_history, direction=direction, alpha=spec.alpha,
        flagged=bool(z_ok and pct_ok and can_flag), detail=d, n_as_extreme=r.n_as_extreme,
    )


# --------------------------------------------------------------------- checks
def check_size(p: Panel, asof, spec: CheckSpec, rets: pd.DataFrame, skip: set[str]) -> list[CheckResult]:
    out = []
    for t in p.tickers():
        if t in skip or t not in rets.columns or not np.isfinite(rets[t].get(asof, np.nan)):
            continue
        res = rate("size", t, rets[t], asof, spec, {"return": float(rets.at[asof, t])})
        if res:
            out.append(res)
    return out


def check_volume(p: Panel, asof, spec: CheckSpec, skip: set[str], avg_window: int = 20) -> list[CheckResult]:
    out = []
    if p.volume.empty:
        return out
    for t in p.tickers():
        if t in skip or t not in p.volume.columns or p.asset_class(t) in NO_VOLUME:
            continue
        v = p.volume[t].where(p.volume[t] > 0)
        if not np.isfinite(v.get(asof, np.nan)):
            continue
        avg = v.shift(1).rolling(avg_window, min_periods=avg_window // 2).mean()
        ratio = v / avg
        lr = np.log(ratio)
        res = rate("volume", t, lr, asof, spec, {"ratio_to_20d": float(ratio.get(asof, np.nan)),
                                                                  "avg_days": avg_window})
        if res:
            out.append(res)
    return out


def driver_for(p: Panel, t: str) -> str | None:
    """The usual driver an instrument is measured against."""
    if t == "SPY":
        return None
    if t in FOCUS_DRIVER:
        return FOCUS_DRIVER[t]
    if t in ("SOXX", "SMH", "IGV", "XLK"):
        return "QQQ"
    sec = p.sector_of(t)
    if sec and sec in SECTOR_FUNDS and SECTOR_FUNDS[sec].ticker != t:
        return SECTOR_FUNDS[sec].ticker
    return "SPY"


def check_own_way(p: Panel, asof, spec: CheckSpec, rets: pd.DataFrame, skip: set[str], window: int = 60) -> list[CheckResult]:
    out = []
    for t in p.tickers():
        if t in skip or p.asset_class(t) in NON_EQUITY or t not in rets.columns:
            continue
        drv = driver_for(p, t)
        if not drv or drv not in rets.columns or not np.isfinite(rets[t].get(asof, np.nan)):
            continue
        resid, coef = rolling_ols(rets[t], rets[drv].rename("x"), window)
        if asof not in coef.index:
            continue
        beta = float(coef.at[asof, "x"])
        expected = float(coef.at[asof, "const"] + beta * rets.at[asof, drv])
        res = rate("own_way", t, resid, asof, spec, {
            "driver": drv, "beta": beta, "expected": expected,
            "actual": float(rets.at[asof, t]), "residual": float(resid.get(asof, np.nan)),
        })
        if res:
            out.append(res)
    return out


def pair_break_series(ra: pd.Series, rb: pd.Series, window: int = 60, min_rho: float = 0.3) -> tuple[pd.Series, pd.Series]:
    """How hard today's pair of moves cut against their usual relationship.

    With za, zb each move in robust-z units and rho their correlation over the
    prior `window` days, za*zb has mean rho and variance 1 + rho^2 when the
    relationship holds. The break score is that product standardized and
    signed so that a high value means "moved against the relationship".
    """
    za = robust.rolling_robust_z(ra)
    zb = robust.rolling_robust_z(rb)
    rho = ra.rolling(window, min_periods=window // 2).corr(rb).shift(1)
    s = (za * zb - rho) / np.sqrt(1 + rho**2)
    brk = -np.sign(rho) * s
    brk = brk.where(rho.abs() >= min_rho)
    return brk, rho


def check_broken_pairs(p: Panel, asof, spec: CheckSpec, rets: pd.DataFrame, skip: set[str], window: int = 60) -> list[CheckResult]:
    out = []
    for a, b in WATCHED_PAIRS:
        if a in skip or b in skip or a not in rets.columns or b not in rets.columns:
            continue
        ra, rb = rets[a], rets[b]
        if not (np.isfinite(ra.get(asof, np.nan)) and np.isfinite(rb.get(asof, np.nan))):
            continue
        brk, rho = pair_break_series(ra, rb, window)
        if not np.isfinite(brk.get(asof, np.nan)):
            continue  # no relationship worth breaking right now; not a test
        r_rho = float(rho.at[asof])
        res = rate("broken_pair", f"{a}|{b}", brk, asof, spec, {
            "a": a, "b": b, "rho_60d": r_rho, "return_a": float(ra.at[asof]), "return_b": float(rb.at[asof]),
            "usually": "together" if r_rho > 0 else "opposite", "corr_days": window,
        })
        if res:
            out.append(res)
    return out


def breadth_series(p: Panel, rets: pd.DataFrame, min_coverage: float = 0.5, counts: bool = False):
    """The share of stocks that rose each day (None where under `min_coverage` of the members had a return).
    With `counts`, also how many stocks had a return each day: (share, count)."""
    members = p.sp500_members() or [t for t in p.tickers() if p.asset_class(t) == "stock"]
    members = [m for m in members if m in rets.columns]
    if len(members) < 20:
        empty = pd.Series(dtype=float)
        return (empty, empty) if counts else empty
    r = rets[members]
    have = r.notna().sum(axis=1)
    up = (r > 0).sum(axis=1)
    b = (up / have).where(have >= min_coverage * len(members))
    return (b, have) if counts else b


def breadth_coverage(p: Panel, rets: pd.DataFrame, asof) -> dict | None:
    """How many of the members breadth counts had a return on `asof`: {"stocks", "members"}; None without
    breadth (under 20 members)."""
    members = p.sp500_members() or [t for t in p.tickers() if p.asset_class(t) == "stock"]
    members = [m for m in members if m in rets.columns]
    if len(members) < 20 or asof not in rets.index:
        return None
    return {"stocks": int(rets.loc[asof, members].notna().sum()), "members": len(members)}


def check_under_surface(p: Panel, asof, specs: dict[str, CheckSpec], rets: pd.DataFrame, calm_z: float = 2.0) -> list[CheckResult]:
    """Only asked when the index itself was calm: a 4% selloff always has wide insides."""
    if "SPY" not in rets.columns:
        return []
    spy = robust.score(rets["SPY"], asof)
    if spy is None or abs(spy.z) >= calm_z:
        return []
    out: list[CheckResult] = []
    calm = {"spy_return": float(rets.at[asof, "SPY"]), "spy_z": spy.z}

    br, have = breadth_series(p, rets, counts=True)
    if np.isfinite(br.get(asof, np.nan)):
        resid, coef = rolling_ols(br, rets["SPY"].rename("x"), 250)
        expected = float(coef.at[asof, "const"] + coef.at[asof, "x"] * rets.at[asof, "SPY"])
        res = rate("under_surface", "market:breadth", resid, asof, specs["under_surface"],
                   {**calm, "measure": "share of stocks rising", "share_up": float(br.at[asof]),
                    "expected_share_up": expected, "n_stocks": int(have.at[asof])})
        if res:
            out.append(res)

    if "RSP" in rets.columns and np.isfinite(rets["RSP"].get(asof, np.nan)):
        gap = rets["RSP"] - rets["SPY"]
        res = rate("under_surface", "market:equal_weight_gap", gap, asof, specs["under_surface"],
                   {**calm, "measure": "equal-weight minus cap-weight S&P 500", "gap": float(gap.at[asof])})
        if res:
            out.append(res)

    secs = [f.ticker for f in SECTOR_FUNDS.values() if f.ticker in rets.columns]
    if len(secs) >= 8:
        sr = rets[secs]
        spread = (sr.max(axis=1) - sr.min(axis=1)).where(sr.notna().sum(axis=1) >= 8)
        if np.isfinite(spread.get(asof, np.nan)):
            row = sr.loc[asof].dropna()
            res = rate("under_surface", "market:sector_spread", spread, asof, specs["under_surface_spread"],
                       {**calm, "measure": "best minus worst sector", "spread": float(spread.at[asof]),
                        "best": row.idxmax(), "worst": row.idxmin()})
            if res:
                out.append(res)
    return out


def check_fear_gauge(p: Panel, asof, spec: CheckSpec, rets: pd.DataFrame, window: int = 250) -> list[CheckResult]:
    """Did the VIX move the way the S&P move normally implies?

    VIX reacts more to falls than to rises, so the fit has separate slopes
    for up and down days: dlog(VIX) = a + b_up * max(r, 0) + b_down * min(r, 0).
    """
    vix = p.vix()
    if vix.empty or "SPY" not in rets.columns or asof not in vix.index:
        return []
    dv = np.log(vix).diff().reindex(rets.index)
    r = rets["SPY"]
    X = pd.DataFrame({"up": r.clip(lower=0), "down": r.clip(upper=0)})
    resid, coef = rolling_ols(dv, X, window)
    if not np.isfinite(resid.get(asof, np.nan)):
        return []
    c = coef.loc[asof]
    expected = float(c["const"] + c["up"] * max(r.at[asof], 0) + c["down"] * min(r.at[asof], 0))
    res = rate("fear_gauge", "VIX", resid, asof, spec, {
        "vix": float(vix.at[asof]), "vix_change_pct": float(np.expm1(dv.at[asof])),
        "expected_change_pct": float(np.expm1(expected)), "spy_return": float(r.at[asof]),
    })
    return [res] if res else []


MA_DAYS = 200  # the moving average a close is measured from (the streak check's distance)


def run_lengths(r: pd.Series) -> pd.Series:
    """Signed length of the current run of up (+) or down (-) days. Flat days end a run."""
    sgn = np.sign(r.fillna(0.0)).to_numpy()
    out = np.zeros(len(sgn))
    for i, s in enumerate(sgn):
        if s == 0:
            out[i] = 0
        elif i > 0 and np.sign(out[i - 1]) == s:
            out[i] = out[i - 1] + s
        else:
            out[i] = s
    return pd.Series(out, index=r.index)


def check_streaks(p: Panel, asof, specs: dict[str, CheckSpec], rets: pd.DataFrame, skip: set[str]) -> list[CheckResult]:
    out = []
    for t in p.tickers():
        if t in skip or t not in rets.columns or not np.isfinite(rets[t].get(asof, np.nan)):
            continue
        runs = run_lengths(rets[t].dropna())
        if asof not in runs.index:
            continue
        cur = float(runs.at[asof])
        # A name's first return has no run before it: 0, not NaN (NaN is truthy, so "or 0.0" kept it, and int()
        # raised; a name with one return, such as a new listing, stopped the whole run: the reviewer, 2026-12-16).
        prev = runs.shift(1).get(asof, np.nan)
        prev = float(prev) if np.isfinite(prev) else 0.0
        ended = abs(prev) if np.sign(prev) != np.sign(cur) and prev != 0 else 0
        res = rate("streak", t, runs.abs(), asof, specs["streak"], {
            "measure": "run length", "run": int(cur), "ended_run": int(ended),
        })
        if res:
            res.direction = int(np.sign(cur)) or 1
            out.append(res)
        close = p.close[t].dropna()
        ma = close.rolling(MA_DAYS, min_periods=MA_DAYS).mean()
        dist = close / ma - 1
        res2 = rate("streak", f"{t}:{MA_DAYS}d", dist, asof, specs["streak_dist"], {
            "measure": f"distance from {MA_DAYS}-day average", "distance": float(dist.get(asof, np.nan)),
            "ma_days": MA_DAYS,
        })
        if res2:
            out.append(res2)
    return out


def check_data_surprises(p: Panel, asof, spec: CheckSpec) -> list[CheckResult]:
    """Actual minus consensus, scaled by that release's past misses.

    Needs calendar_events rows with `event_key`, `actual` and `expected`.
    The feeds carry no consensus, so `expected` is filled from cited news
    coverage in Phase 2; until then this check runs on whatever is there.
    """
    ev = p.events
    if ev.empty or not {"event_key", "actual", "expected", "date"} <= set(ev.columns):
        return []
    ev = ev.dropna(subset=["actual", "expected"]).copy()
    ev["date"] = pd.to_datetime(ev["date"]).dt.normalize()
    ev["surprise"] = ev["actual"].astype(float) - ev["expected"].astype(float)
    out = []
    for key, g in ev.groupby("event_key"):
        g = g.sort_values("date")
        today = g[g["date"] == asof]
        if today.empty:
            continue
        s = pd.Series(g["surprise"].to_numpy(), index=g["date"]).groupby(level=0).last()
        res = rate("data_surprise", f"event:{key}", s, asof, spec, {
            "actual": float(today["actual"].iloc[-1]), "expected": float(today["expected"].iloc[-1]),
            "name": str(today.get("name", pd.Series([key])).iloc[-1]), "event_key": str(key),
            "unit": (str(today["unit"].iloc[-1]) if "unit" in today.columns and pd.notna(today["unit"].iloc[-1])
                     else None),
        })
        if res:
            out.append(res)
    return out


def check_news_spikes(p: Panel, asof, spec: CheckSpec) -> list[CheckResult]:
    nv = p.news_volume
    if nv.empty or asof not in nv.index:
        return []
    out = []
    for topic in nv.columns:
        res = rate("news_spike", f"topic:{topic}", nv[topic], asof, spec,
                   {"share_of_coverage": float(nv.at[asof, topic])})
        if res:
            out.append(res)
    return out


def run_all(p: Panel, asof: pd.Timestamp, th: Thresholds, w: Windows, skip: set[str] | None = None) -> list[CheckResult]:
    skip = skip or set()
    specs = default_specs(th, w)
    rets = p.returns()
    results: list[CheckResult] = []
    results += check_size(p, asof, specs["size"], rets, skip)
    results += check_volume(p, asof, specs["volume"], skip, w.volume_avg)
    results += check_own_way(p, asof, specs["own_way"], rets, skip, w.driver_fit)
    results += check_broken_pairs(p, asof, specs["broken_pair"], rets, skip, w.corr)
    results += check_under_surface(p, asof, specs, rets)
    results += check_fear_gauge(p, asof, specs["fear_gauge"], rets)
    results += check_streaks(p, asof, specs, rets, skip)
    results += check_data_surprises(p, asof, specs["data_surprise"])
    results += check_news_spikes(p, asof, specs["news_spike"])
    return results
