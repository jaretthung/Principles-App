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


# The 2-year yield's daily noise with `rates_noise` (bp sd), from its own generator so every other series is
# unchanged: the synthetic DGS2 is a smooth wave, so over a stretch it only rises (or only falls) and a 2-year claim's
# base rate is exactly 1 (or 0) (the planner, 2026-12-03).
DGS2_NOISE_SD, DGS2_NOISE_SEED = 0.04, 9


def sample_panel(seed: int = 2, rates_noise: bool = False) -> Panel:
    """The library's synthetic market. `rates_noise` adds daily noise to DGS2 (and so T10Y2Y); off by default, so
    the tests' and the golden board's market is unchanged."""
    p, _ = make_panel()
    rng = np.random.default_rng(seed)
    idx = p.dates
    n = len(idx)
    m = p.macro.reindex(idx).copy()
    if rates_noise:
        m["DGS2"] = m["DGS2"] + np.random.default_rng(DGS2_NOISE_SEED).normal(0, DGS2_NOISE_SD, n)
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


def released_today(fps: dict[str, pd.DataFrame], p: Panel, sid: str, value: float) -> dict[str, pd.DataFrame]:
    """`fps` with a first print of `value` for `sid` released at the panel's last close."""
    day = p.dates[-1]
    rel = fps[sid]
    return dict(fps, **{sid: pd.concat([rel[rel["released"] < day], pd.DataFrame(
        {"observed": [day - pd.Timedelta(days=5)], "released": [day], "value": [value]})], ignore_index=True)})


# links_example(sides_differ=True): the pack's size for the day's core CPI print, in typical surprises.
SIDES_CPI_SIZE = 1.5
# links_example's stand-in for a pack's display.names (made up for the synthetic cards).
LINK_NAMES = {"USO": "Oil fund (synthetic)", "GLD": "Gold trust (synthetic)"}


def links_example(link_errors: bool = False, sides_differ: bool = False) -> dict:
    """A library/2 board with every kind of link, for the tests and web/fixtures/library-links-synthetic.json. At the
    last close: initial claims are released far above trend (claims_up_2y_down fires), core CPI a little above its
    trend (the CPI claims do not fire, with the size as the reason), and USO jumps 20% (the oil claims fire: XLE is a
    target, USO a condition); UUP jumped three sessions earlier (dollar_up_gold_down's window is open on GLD, not
    fired today). The four cards are made up; FOMC is a release no claim reads.

    `link_errors` (web/fixtures/library-links-error-synthetic.json): the same board when neither list could be
    built: a card list the board cannot read (AttributeError) and release keys that could not be read (KeyError),
    so both lists are null with their error; `cards` and `releases` are then None.

    `sides_differ` (web/fixtures/library-links-sides-synthetic.json): the same day with the pack's core CPI size
    (SIDES_CPI_SIZE) passed as today's: above the CPI claims' threshold of 1, while the stored first prints size the
    print below it, so both CPI claims fire today with sides_differ true on their release links and readings.

    `names` stands in for the pack's display.names: USO and GLD are named, SPY and XLE are not, so a card_links row
    shows both a stored name and the ticker in its place."""
    p = sample_panel()
    fps = sample_first_prints(p)
    entries = sample_entries()
    stored = {(e["id"], e["version"]): library.version_row(e, entries, p, fps) for e in library.current(entries)}
    day = p.dates[-1]
    fps = released_today(fps, p, "ICSA", float(fps["ICSA"]["value"].max() * 2))
    cpi = fps["CPILFESL"]
    fps = released_today(fps, p, "CPILFESL", float(cpi[cpi["released"] < day]["value"].tail(3).mean()) + 0.05)
    close = p.close.copy()
    close.loc[day, "USO"] *= 1.2
    close.loc[p.dates[-3], "UUP"] *= 1.1
    p = replace(p, close=close)
    cards = [{"id": f"synthetic-{t.lower()}", "ticker": t, "cause_candidates": {"items": [], "more": 0}}
             for t in ("SPY", "XLE", "USO", "GLD")]
    releases = ["JOBLESS_CLAIMS", "CPI", "FOMC"]
    if link_errors:
        return {"stored": stored, "cards": None, "releases": None, "names": None,
                "board": library.board(entries, p, "s" * 64, fps, stored=stored, cards=[None], release_error="KeyError")}
    today = ({"CPILFESL": {"series": "CPILFESL", "released": str(day.date()), "size": SIDES_CPI_SIZE,
                           "n_history": 40, "typical": 0.09}} if sides_differ else None)
    return {"stored": stored, "cards": cards, "releases": releases, "names": LINK_NAMES,
            "board": library.board(entries, p, "s" * 64, fps, stored=stored, cards=cards, releases=releases,
                                   names=LINK_NAMES, today_sizes=today)}
