"""A synthetic market for the library's tests and the front end's fixtures (nothing here describes real markets).

The synthetic panel (mca.synthetic) lacks the series the library reads beyond prices and the core yields; they
are added here as made-up walks: T10Y2Y, T10Y3M, T10YIE, DFII10, the funds target, SAHMREALTIME, three
industry funds, and monthly and weekly first prints for the surprise series. `with_industries` adds all sixteen
industry funds with their lookup rows, for the industries board.
"""

from __future__ import annotations

from dataclasses import replace

import numpy as np
import pandas as pd

from . import library
from .panel import Panel
from .synthetic import make_panel
from .universe import INDUSTRY_FUNDS, industry_meta

SAMPLE_ADDED = "2022-06-30"


def sample_panel(seed: int = 2) -> Panel:
    p, _ = make_panel()
    rng = np.random.default_rng(seed)
    idx = p.dates
    n = len(idx)
    m = p.macro.reindex(idx).copy()
    m["T10Y2Y"] = m["DGS10"] - m["DGS2"]
    m["T10Y3M"] = m["DGS10"] - m["DGS3MO"]
    m["T10YIE"] = 2.3 + np.cumsum(rng.normal(0, 0.01, n))
    m["DFII10"] = 1 + np.cumsum(rng.normal(0, 0.03, n))
    m["DFEDTAR"] = np.where(idx < "2008-12-16", 2.0, np.nan)
    m["DFEDTARU"] = np.where(idx >= "2008-12-16", 0.25, np.nan)
    m["DFEDTARL"] = np.where(idx >= "2008-12-16", 0.0, np.nan)
    m["SAHMREALTIME"] = (0.2 + np.cumsum(rng.normal(0, 0.01, n))).round(2)
    close = p.close.copy()
    for t in ("JETS", "KRE", "XHB"):
        close[t] = 50 * np.cumprod(1 + rng.normal(0, 0.012, n))
    return replace(p, close=close, macro=m)


def sample_first_prints(p: Panel, seed: int = 4) -> dict[str, pd.DataFrame]:
    rng = np.random.default_rng(seed)
    idx = p.dates
    monthly, weekly = idx[10::21], idx[3::5]
    out = {s: pd.DataFrame({"observed": monthly, "released": monthly, "value": rng.normal(0.2, 0.15, len(monthly))})
           for s in ("CPILFESL", "PAYEMS", "RSAFS")}
    out["ICSA"] = pd.DataFrame({"observed": weekly, "released": weekly,
                                "value": rng.normal(220000, 15000, len(weekly)).round()})
    return out


def sample_entries(added=SAMPLE_ADDED) -> list[dict]:
    """library.toml's entries with `added` moved into the synthetic history, so both panels have cases."""
    return [dict(e, added=pd.Timestamp(added).date()) for e in library.load()]


def with_industries(p: Panel, seed: int = 5, listed: dict[str, str] | None = None) -> Panel:
    """`p` with every industry fund (a made-up walk tied loosely to SPY) and its lookup row. A fund already in `p`
    keeps its closes. `listed` (ticker -> first date) starts a fund later, as a newly listed one."""
    rng = np.random.default_rng(seed)
    idx = p.dates
    spy = p.close["SPY"].pct_change(fill_method=None).fillna(0).to_numpy()
    close, volume = p.close.copy(), p.volume.copy()
    for i in INDUSTRY_FUNDS:
        t = i.ticker
        if t not in close.columns:
            close[t] = 40 * np.cumprod(1 + 1.1 * spy + rng.normal(0, 0.012, len(idx)))
        if t not in volume.columns or volume[t].isna().all():
            volume[t] = rng.integers(200_000, 5_000_000, len(idx)).astype(float)
        if listed and t in listed:
            close.loc[close.index < pd.Timestamp(listed[t]), t] = np.nan
            volume.loc[volume.index < pd.Timestamp(listed[t]), t] = np.nan
    meta = pd.concat([p.meta.drop(index=[t for t in industry_meta().index if t in p.meta.index]), industry_meta()])
    return replace(p, close=close, volume=volume.reindex(close.index), meta=meta)


def board_panel(listed: dict[str, str] | None = None, seed: int = 6) -> Panel:
    """The industries board's sample market: sample_panel with all sixteen industry funds, and a 10-year yield that
    moves every day (the synthetic one sits at its 6% cap for long stretches, which leaves nothing to fit)."""
    p = with_industries(sample_panel(), listed=listed)
    rng = np.random.default_rng(seed)
    m = p.macro.copy()
    m["DGS10"] = (4 + np.cumsum(rng.normal(0, 0.05, len(m)))).round(2)
    return replace(p, macro=m)
