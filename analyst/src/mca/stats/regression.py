"""Rolling least squares fitted only on the days *before* each day.

Each day's residual is out of sample: the fit that judges today never saw
today. Vectorised with cumulative sums, so fitting 7,500 days for 150
instruments takes well under a second each.
"""

from __future__ import annotations

import numpy as np
import pandas as pd


def rolling_ols(
    y: pd.Series,
    X: pd.DataFrame | pd.Series,
    window: int,
    min_periods: int | None = None,
) -> tuple[pd.Series, pd.DataFrame]:
    """Return (residual, coefficients) with an intercept; coefficient columns are 'const' + X's columns."""
    if isinstance(X, pd.Series):
        X = X.to_frame(X.name or "x")
    df = pd.concat([y.rename("__y"), X], axis=1, join="inner")
    min_periods = min_periods or max(20, window // 2)
    yv = df["__y"].to_numpy(dtype=float)
    Xv = df.drop(columns="__y").to_numpy(dtype=float)
    n, k = Xv.shape
    Z = np.column_stack([np.ones(n), Xv])
    ok = np.isfinite(yv) & np.isfinite(Z).all(axis=1)
    Zc = np.where(ok[:, None], Z, 0.0)
    yc = np.where(ok, yv, 0.0)

    zz = np.einsum("ni,nj->nij", Zc, Zc)
    zy = Zc * yc[:, None]
    C_zz = np.concatenate([np.zeros((1, k + 1, k + 1)), np.cumsum(zz, axis=0)])
    C_zy = np.concatenate([np.zeros((1, k + 1)), np.cumsum(zy, axis=0)])
    C_n = np.concatenate([[0], np.cumsum(ok)])

    t = np.arange(n)
    lo = np.maximum(0, t - window)
    S_zz = C_zz[t] - C_zz[lo]          # sum over rows [t-window, t)
    S_zy = C_zy[t] - C_zy[lo]
    cnt = C_n[t] - C_n[lo]

    coef = np.full((n, k + 1), np.nan)
    good = cnt >= min_periods
    if good.any():
        A = S_zz[good]
        b = S_zy[good]
        # Guard against a singular design (a regressor that never moved).
        det = np.linalg.det(A)
        solvable = np.abs(det) > 1e-18
        sol = np.full((A.shape[0], k + 1), np.nan)
        if solvable.any():
            sol[solvable] = np.linalg.solve(A[solvable], b[solvable][..., None])[..., 0]
        coef[good] = sol

    fitted = np.einsum("ni,ni->n", Z, coef)
    resid = yv - fitted
    resid[~ok] = np.nan
    cols = ["const"] + list(df.columns.drop("__y"))
    return pd.Series(resid, index=df.index), pd.DataFrame(coef, index=df.index, columns=cols)


def rolling_beta(y: pd.Series, x: pd.Series, window: int, min_periods: int | None = None) -> pd.Series:
    """Slope of y on x over the `window` days before each day."""
    _, coef = rolling_ols(y, x.rename("x"), window, min_periods)
    return coef["x"]
