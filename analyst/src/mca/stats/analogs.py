"""Finding similar days in history and what followed them.

Two methods live here (the third, "similar story", is Claude's job in Phase 2):
- Similar conditions: nearest past days on the ~20 daily features.
- Similar trigger: every past day matching a plain rule (an event study).

Outcomes are always printed beside the same figures for an ordinary day,
and the 10th-90th percentile range beside the median, because fifteen
cases is a small sample and the range says more than the middle.
"""

from __future__ import annotations

import numpy as np
import pandas as pd

from . import robust

HORIZONS = (1, 5, 20, 60)


def similar_conditions(
    features: pd.DataFrame,
    asof,
    k: int = 15,
    min_gap: int = 20,
    exclude_recent: int = 20,
    min_overlap: float = 0.6,
    clip: float = 5.0,
) -> pd.DataFrame:
    """The k past days closest to `asof`, at least `min_gap` trading days apart.

    Each feature is put in robust-z units using history up to `asof` only,
    and clipped at +/-5 so one wild number cannot decide the match. Distance
    is the root-mean-square gap over the features both days have, and a
    candidate must share at least 60% of today's available features.
    """
    F = features.loc[:asof]
    if len(F) <= exclude_recent + 1:
        return pd.DataFrame(columns=["date", "distance", "features_used"])
    Z = pd.DataFrame(index=F.index)
    for c in F.columns:
        med, sc = robust.robust_center_scale(F[c].to_numpy(dtype=float))
        Z[c] = ((F[c] - med) / sc).clip(-clip, clip) if np.isfinite(sc) and sc > 0 else np.nan
    q = Z.iloc[-1]
    have = q.notna()
    if have.sum() < 3:
        return pd.DataFrame(columns=["date", "distance", "features_used"])
    cand = Z.iloc[: -(exclude_recent + 1)].loc[:, have]
    diff2 = (cand - q[have]) ** 2
    used = diff2.notna().sum(axis=1)
    dist = np.sqrt(diff2.sum(axis=1, min_count=1) / used.replace(0, np.nan))
    dist = dist[used >= min_overlap * have.sum()].dropna().sort_values()

    pos = {d: i for i, d in enumerate(F.index)}
    picked: list[pd.Timestamp] = []
    for d in dist.index:
        if all(abs(pos[d] - pos[p]) >= min_gap for p in picked):
            picked.append(d)
            if len(picked) == k:
                break
    return pd.DataFrame({
        "date": picked,
        "distance": [float(dist[d]) for d in picked],
        "features_used": [int(used[d]) for d in picked],
    })


def forward_returns(close: pd.Series, horizon: int, asof=None) -> pd.Series:
    """Return from each day's close to the close `horizon` trading days later.

    Only windows that ended on or before `asof` are known; later ones are NaN.
    """
    c = close.dropna()
    if asof is not None:
        c = c.loc[:asof]
    return c.shift(-horizon) / c - 1


def outcome_stats(values: pd.Series) -> dict:
    v = values.dropna()
    if v.empty:
        return {"n": 0, "median": None, "p10": None, "p90": None, "share_up": None}
    return {
        "n": int(v.size),
        "median": float(v.median()),
        "p10": float(v.quantile(0.10)),
        "p90": float(v.quantile(0.90)),
        "share_up": float((v > 0).mean()),
    }


def outcomes(close: pd.Series, dates, asof, horizons=HORIZONS, benchmark: pd.Series | None = None) -> dict:
    """What followed `dates`, beside the same figures for every ordinary day up to `asof`.

    With a benchmark, returns are relative (target minus benchmark).
    """
    out = {}
    for h in horizons:
        fr = forward_returns(close, h, asof)
        if benchmark is not None:
            fr = fr - forward_returns(benchmark, h, asof)
        sel = fr.reindex(pd.DatetimeIndex(dates))
        out[str(h)] = {"analogs": outcome_stats(sel), "ordinary": outcome_stats(fr)}
    return out


def cases(close: pd.Series, dates, asof, horizons=HORIZONS) -> list[dict]:
    """What followed each date, one row per case; None where the window had not ended by `asof`."""
    fwd = {str(h): forward_returns(close, h, asof) for h in horizons}
    out = []
    for d in pd.DatetimeIndex(dates):
        rets = {}
        for h, fr in fwd.items():
            v = fr.get(d, np.nan)
            rets[h] = float(v) if np.isfinite(v) else None
        out.append({"date": d.date().isoformat(), "returns": rets})
    return out


def trigger_dates(mask: pd.Series, min_gap: int = 0) -> pd.DatetimeIndex:
    """Dates where `mask` is true, keeping the first of any run closer than `min_gap` days."""
    m = mask.fillna(False).astype(bool)
    idx = m.index
    hits = np.flatnonzero(m.to_numpy())
    keep, last = [], -10**9
    for i in hits:
        if i - last >= max(min_gap, 1):
            keep.append(i)
            last = i
    return idx[keep]


def similar_move(rets: pd.Series, asof, z_cut: float = 3.0, min_gap: int = 20, min_today: float = 2.0) -> tuple[pd.DatetimeIndex, str]:
    """Past days when this instrument moved as far, in its own usual-daily-swing units, in the same direction.

    Asked only when today's move was itself big (|z| >= `min_today`); a
    volume spike on a flat price day has no price trigger to compare.
    """
    return similar_move_z(robust.rolling_robust_z(rets), asof, z_cut, min_gap, min_today)


def move_cut(today: float, z_cut: float = 3.0) -> float:
    """The size (in usual daily swings) a past move needs to count as similar to `today`'s."""
    return min(max(z_cut, 0.8 * abs(today)), abs(today)) if abs(today) >= z_cut else 0.8 * abs(today)


def similar_move_z(z: pd.Series, asof, z_cut: float = 3.0, min_gap: int = 20,
                   min_today: float = 2.0) -> tuple[pd.DatetimeIndex, str]:
    """similar_move on robust z computed once for many days: rolling_robust_z is causal, so
    slicing it at `asof` gives the same values as computing it on the history up to `asof`."""
    z = z.loc[:asof]
    today = z.iloc[-1]
    if not np.isfinite(today) or abs(today) < min_today:
        return pd.DatetimeIndex([]), ""
    cut = move_cut(today, z_cut)
    mask = (z <= -cut) if today < 0 else (z >= cut)
    mask.iloc[-1] = False
    rule = f"{'fell' if today < 0 else 'rose'} at least {cut:.1f} usual daily swings"
    return trigger_dates(mask, min_gap), rule
