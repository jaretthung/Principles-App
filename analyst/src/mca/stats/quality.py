"""Bad-data defenses: run before anything is flagged.

Free feeds carry occasional bad prices, late revisions and split errors.
A move that looks like a split error is held back from the checks and
listed in the brief instead, until a second source confirms it.
"""

from __future__ import annotations

import re

import numpy as np
import pandas as pd

from ..panel import Panel

# A one-day move beyond these is treated as a possible data error unless confirmed.
SUSPECT_MOVE = {
    "equity_index": 0.15, "sector": 0.20, "international": 0.20, "rates": 0.12, "credit": 0.12,
    "commodity": 0.35, "fx": 0.10, "volatility": 1.50, "crypto": 0.40, "stock": 0.45,
    "industry": 0.30,   # the 16 industry funds (board only; the planner, 2026-12-02)
}
SPLIT_RATIOS = (2, 3, 4, 5, 10, 20, 1 / 2, 1 / 3, 1 / 4, 1 / 5, 1 / 10, 1 / 20, 3 / 2, 2 / 3)


# A data_quality row's `reason_keys` (the planner, 2026-12-05): one key per reason the row joins, in order, so the
# page groups rows without reading their words. Read from the phrases, not by splitting on "; " (a held-back
# reason holds "; " itself), so a re-analysis of a stored day keys its stored reasons too. The phrases are what the
# page matched before the keys; they never change.
# A payout the nightly guard did not apply (refetch, unit U-B1b): the fixed words every such reason starts with.
# One constant for the writer (refetch.reason) and every reader (store.stale_from_refetches, industries.held_drivers
# and the keys below): the planner's D5, 12-23, with a test that every reason the code can produce starts with one.
PAYOUT_PREFIX = "payout not applied"
CONFIRM_PREFIX = "payout not confirmed"
PAYOUT_PREFIXES = (PAYOUT_PREFIX, CONFIRM_PREFIX)
# A name held for one night because the re-fetched history revises its close on D-1 or D by more than the bound
# (refetch, unit U-B2b; the planner, 12-23, 17:42Z). Not a payout hold: never carried, and never kept over a later
# failure (refetch.is_payout_reason); a driver whose fund is held so is blanked as for one (industries.held_drivers).
PRICE_PREFIX = "close not confirmed"
HELD_PREFIXES = (*PAYOUT_PREFIXES, PRICE_PREFIX)

REASON_PHRASES = (
    (re.compile(r"move beyond \d+% for an? "), "suspect_move_size"),
    (re.compile(re.escape("price ratio matches a common split")), "suspect_split_ratio"),
    (re.compile(re.escape("stale price with zero volume")), "suspect_stale_volume"),
    (re.compile(re.escape("no close today")), "no_close"),
    (re.compile(re.escape("history not re-fetched after a split or dividend")), "refetch_failed"),
    (re.compile(re.escape("held back by the run that saved the day")), "held_back_by_saving_run"),
    (re.compile(re.escape(PAYOUT_PREFIX)), "payout_not_applied"),
    (re.compile(re.escape(CONFIRM_PREFIX)), "payout_not_confirmed"),
    (re.compile(re.escape(PRICE_PREFIX)), "close_not_confirmed"),
)


def reason_keys(reason: str) -> list[str]:
    """The keys of the phrases in a data_quality reason, in the order they appear; ["other"] when none is known."""
    found = sorted((m.start(), key) for rx, key in REASON_PHRASES for m in rx.finditer(str(reason or "")))
    return [key for _, key in found] or ["other"]


def suspect_moves(p: Panel, asof, confirmed: set[str] | None = None) -> pd.DataFrame:
    confirmed = confirmed or set()
    rets = p.returns()
    if asof not in rets.index:
        return pd.DataFrame(columns=["ticker", "return", "reason"])
    rows = []
    # Every name the day's tables rank: the universe and the S&P 500 members (index drivers and
    # movers rank all members, so a vendor split error on a non-universe member must be caught too).
    for t in dict.fromkeys([*p.tickers(), *p.sp500_members()]):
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

    Both returns are taken on the primary's calendar, so a day missing from
    the secondary leaves a gap instead of turning the next return into a
    two-day one. Returns are compared instead of levels so different
    dividend-adjustment conventions do not show up as errors (except on
    ex-dividend days, which move by the dividend yield, well under 0.5% for
    broad funds).
    """
    days = primary.dropna().index
    a = primary.reindex(days).pct_change(fill_method=None)
    b = secondary.reindex(days).pct_change(fill_method=None)
    df = pd.concat({"primary": a, "secondary": b}, axis=1).dropna()
    df["diff"] = df["primary"] - df["secondary"]
    return df[df["diff"].abs() > tolerance]


def index_from_members(p: Panel, min_coverage: float = 0.9) -> pd.Series:
    """The S&P 500's daily return rebuilt from the stored member stocks and their index weights.

    A third, independent vote when EODHD's SPY and FRED's index disagree,
    and a check on the member data as a whole: one bad member bar shows up
    here in proportion to its weight.

    Only today's weights are known, so each day's weights are drifted back
    with prices: w(t) is proportional to w(today) * P(t) / P(today). For a
    cap-weighted index that is exact apart from share-count and membership
    changes. The return on day t uses the weights at the close of t-1.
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
    close = p.close[cols]
    last = close.ffill().iloc[-1]
    drifted = (close.shift(1) / last) * w[cols]  # weight at the start of each day, unnormalised
    rets = close.pct_change(fill_method=None)
    live = drifted.where(rets.notna())
    out = (rets * live).sum(axis=1, min_count=1) / live.sum(axis=1)
    # Coverage judged by today's weights over the whole index, so a member missing on a day, or with no
    # price column at all, counts against it.
    have = rets.notna().mul(w[cols], axis=1).sum(axis=1)
    return out[have >= min_coverage * w.sum()]


def member_coverage(p: Panel) -> pd.Series:
    """The share of today's index weight held by members with a return each day: what index_from_members
    renormalises over (a held-back or missing name drops out of it). Measured against the whole index's
    weight, so a member with no price column counts as missing."""
    if p.meta.empty or "index_weight" not in p.meta.columns:
        return pd.Series(dtype=float)
    w = pd.to_numeric(p.meta["index_weight"], errors="coerce").dropna()
    w = w[w > 0]
    cols = [t for t in w.index if t in p.close.columns]
    if not cols:
        return pd.Series(dtype=float)
    rets = p.close[cols].pct_change(fill_method=None)
    return rets.notna().mul(w[cols], axis=1).sum(axis=1) / w.sum()
