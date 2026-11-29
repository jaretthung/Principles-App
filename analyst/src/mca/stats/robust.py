"""The yardstick: how rare is a number, measured two ways that must agree.

1. Robust z-score: (x - median) / (1.4826 * MAD) over the prior year.
   The median and the median absolute deviation (MAD) replace the mean and
   standard deviation so one crash cannot stretch the ruler. The 1.4826
   factor makes the MAD equal the standard deviation when data is normal,
   so a robust z of 3 reads like an ordinary z of 3.
2. Percentile rank: the share of the prior ten years' values that were
   smaller in magnitude. Counted straight from history, assumes nothing.

The bell curve says |z| >= 3 should happen once in ~370 days. Real
returns have fat tails, which is why the percentile test exists.

Every function uses only values *before* the day being scored.
"""

from __future__ import annotations

from dataclasses import dataclass

import numpy as np
import pandas as pd

MAD_TO_SD = 1.4826


@dataclass(frozen=True)
class Rarity:
    value: float          # the raw measurement being scored
    z: float              # robust z-score against the prior `z_lookback` values
    percentile: float     # share of prior `pct_lookback` values smaller (see `side`)
    n_history: int        # how many prior values the percentile used
    median: float
    scale: float          # 1.4826 * MAD
    n_as_extreme: int = 0             # of those, how many were at least as extreme (ties counted whole)
    history_since: str | None = None  # date of the oldest value in that history

    @property
    def tail(self) -> float:
        """Empirical chance of a value at least this extreme: 1 - percentile."""
        return max(1.0 - self.percentile, 1.0 / (self.n_history + 1)) if self.n_history else 1.0


def counts(r: "Rarity | None") -> dict:
    """The integers a reader is shown, for rows that carry a percentile."""
    if r is None:
        return {"n_history": None, "n_as_extreme": None, "history_since": None}
    return {"n_history": r.n_history, "n_as_extreme": r.n_as_extreme, "history_since": r.history_since}


def robust_center_scale(history: np.ndarray) -> tuple[float, float]:
    h = history[np.isfinite(history)]
    if h.size == 0:
        return np.nan, np.nan
    med = float(np.median(h))
    mad = float(np.median(np.abs(h - med)))
    scale = MAD_TO_SD * mad
    if scale == 0.0:
        # A series that barely moves (a pegged rate, a stale price). Fall back
        # to the standard deviation so the ruler is never zero.
        sd = float(np.std(h))
        scale = sd if sd > 0 else np.nan
    return med, scale


def percentile_rank(history: np.ndarray, x: float, side: str = "abs",
                    center: float = 0.0) -> tuple[float, int, int]:
    """(share of history smaller than x with ties counted half, history size,
    count of history at least as extreme as x with ties counted whole).

    The count is what a reader is shown ("as large on 3 of the past 2,520
    days"), so it is stored as an integer, not worked back from the share.

    side="abs": compare |v - center| (a big move either way is rare).
    side="high": compare v (only large values are rare, e.g. volume).
    side="low": compare -v.
    """
    h = history[np.isfinite(history)]
    n = int(h.size)
    if n == 0 or not np.isfinite(x):
        return np.nan, n, 0
    if side == "abs":
        a, b = np.abs(h - center), abs(x - center)
    elif side == "high":
        a, b = h, x
    elif side == "low":
        a, b = -h, -x
    else:
        raise ValueError(side)
    below = np.count_nonzero(a < b)
    ties = np.count_nonzero(a == b)
    return (below + 0.5 * ties) / n, n, int(np.count_nonzero(a >= b))


def score(
    series: pd.Series,
    asof: pd.Timestamp | None = None,
    z_lookback: int = 252,
    pct_lookback: int = 2520,
    side: str = "abs",
    min_z_history: int = 60,
) -> Rarity | None:
    """Score the value at `asof` (default: last row) against prior values only."""
    s = series.dropna()
    if asof is not None:
        s = s.loc[:asof]
        if s.empty or s.index[-1] != asof:
            return None
    if len(s) < min_z_history + 1:
        return None
    x = float(s.iloc[-1])
    prior = s.iloc[:-1].to_numpy(dtype=float)
    med, scale = robust_center_scale(prior[-z_lookback:])
    z = (x - med) / scale if np.isfinite(scale) and scale > 0 else np.nan
    center = med if side == "abs" else 0.0
    # Percentile of |x - median| is measured around the same center the z uses,
    # so the two tests ask the same question.
    pct_hist = prior[-pct_lookback:]
    if side == "abs":
        pct_center = robust_center_scale(pct_hist)[0]
        pct, n, k = percentile_rank(pct_hist, x, "abs", pct_center)
    else:
        pct, n, k = percentile_rank(pct_hist, x, side)
    since = None
    if n and len(s) > n and hasattr(s.index[-n - 1], "date"):
        since = s.index[-n - 1].date().isoformat()
    return Rarity(value=x, z=float(z), percentile=float(pct), n_history=n, median=med, scale=scale,
                  n_as_extreme=k, history_since=since)


def _rolling_med_scale(x: np.ndarray, lookback: int, min_periods: int) -> tuple[np.ndarray, np.ndarray]:
    """Median and 1.4826*MAD of the `lookback` values strictly before each row."""
    n = len(x)
    xp = np.concatenate([np.full(lookback, np.nan), x])
    win = np.lib.stride_tricks.sliding_window_view(xp[:-1], lookback)  # row i = x[i-lookback:i]
    count = np.isfinite(win).sum(axis=1)
    with np.errstate(all="ignore"):
        import warnings

        with warnings.catch_warnings():
            warnings.simplefilter("ignore", RuntimeWarning)
            med = np.nanmedian(win, axis=1)
            mad = np.nanmedian(np.abs(win - med[:, None]), axis=1)
    scale = MAD_TO_SD * mad
    bad = (count < min_periods) | ~(scale > 0)
    med[bad] = np.nan
    scale[bad] = np.nan
    assert med.shape == (n,)
    return med, scale


def rolling_robust_z(series: pd.Series, lookback: int = 252, min_periods: int = 60) -> pd.Series:
    """Robust z of every value against the `lookback` values before it (no look-ahead)."""
    x = series.to_numpy(dtype=float)
    med, scale = _rolling_med_scale(x, lookback, min_periods)
    return pd.Series((x - med) / scale, index=series.index)


def rolling_scale(series: pd.Series, lookback: int = 252, min_periods: int = 60) -> pd.Series:
    """1.4826 * MAD of the `lookback` values before each row (no look-ahead)."""
    _, scale = _rolling_med_scale(series.to_numpy(dtype=float), lookback, min_periods)
    return pd.Series(scale, index=series.index)
