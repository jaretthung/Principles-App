"""Bad-data defenses: run before anything is flagged.

Free feeds carry occasional bad prices, late revisions and split errors.
A move that looks like a split error is held back from the checks and
listed in the brief instead, until a second source confirms it.
"""

from __future__ import annotations

import numpy as np
import pandas as pd

from ..panel import Panel

# A one-day move beyond these is treated as a possible data error unless confirmed.
SUSPECT_MOVE = {
    "equity_index": 0.15, "sector": 0.20, "international": 0.20, "rates": 0.12, "credit": 0.12,
    "commodity": 0.35, "fx": 0.10, "volatility": 1.50, "crypto": 0.40, "stock": 0.45,
}
SPLIT_RATIOS = (2, 3, 4, 5, 10, 20, 1 / 2, 1 / 3, 1 / 4, 1 / 5, 1 / 10, 1 / 20, 3 / 2, 2 / 3)


def suspect_moves(p: Panel, asof, confirmed: set[str] | None = None) -> pd.DataFrame:
    confirmed = confirmed or set()
    rets = p.returns()
    if asof not in rets.index:
        return pd.DataFrame(columns=["ticker", "return", "reason"])
    rows = []
    for t in p.tickers():
        r = rets.at[asof, t] if t in rets.columns else np.nan
        if not np.isfinite(r) or t in confirmed:
            continue
        cls = p.asset_class(t) or "stock"
        reasons = []
        if abs(r) > SUSPECT_MOVE.get(cls, 0.45):
            reasons.append(f"move beyond {SUSPECT_MOVE.get(cls, 0.45):.0%} for a {cls}")
        ratio = 1 + r
        if any(abs(ratio - s) / s < 0.02 for s in SPLIT_RATIOS) and abs(r) > 0.3:
            reasons.append("price ratio matches a common split")
        c = p.close[t].dropna()
        if len(c) >= 2 and c.index[-1] == asof and c.iloc[-1] == c.iloc[-2] and p.volume.get(t, pd.Series()).get(asof, 1) == 0:
            reasons.append("stale price with zero volume")
        if reasons:
            rows.append({"ticker": t, "return": float(r), "reason": "; ".join(reasons)})
    return pd.DataFrame(rows, columns=["ticker", "return", "reason"])


def compare_sources(primary: pd.Series, secondary: pd.Series, tolerance: float = 0.005) -> pd.DataFrame:
    """Daily returns from two sources, and the days they disagree by more than `tolerance`.

    Returns are compared instead of levels so different dividend-adjustment
    conventions do not show up as errors (except on ex-dividend days, which
    move by the dividend yield, well under 0.5% for broad funds).
    """
    a = primary.dropna().pct_change(fill_method=None)
    b = secondary.dropna().pct_change(fill_method=None)
    df = pd.concat({"primary": a, "secondary": b}, axis=1, join="inner").dropna()
    df["diff"] = df["primary"] - df["secondary"]
    return df[df["diff"].abs() > tolerance]


def index_from_members(p: Panel, min_coverage: float = 0.9) -> pd.Series:
    """The S&P 500's daily return rebuilt from the stored member stocks and their index weights.

    A third, independent vote when EODHD's SPY and FRED's index disagree,
    and a check on the member data as a whole: one bad member bar shows up
    here in proportion to its weight. Uses today's weights for the whole
    window, which drifts by a few hundredths of a percent a day at most.
    Days where the members with prices hold less than `min_coverage` of the
    weight are left out.
    """
    if p.meta.empty or "index_weight" not in p.meta.columns:
        return pd.Series(dtype=float)
    w = pd.to_numeric(p.meta["index_weight"], errors="coerce").dropna()
    w = w[w > 0]
    cols = [t for t in w.index if t in p.close.columns]
    if not cols:
        return pd.Series(dtype=float)
    rets = p.returns()[cols]
    w = w[cols]
    have = rets.notna().mul(w, axis=1).sum(axis=1)
    out = rets.mul(w, axis=1).sum(axis=1, min_count=1) / have
    return out[have >= min_coverage * w.sum()]
