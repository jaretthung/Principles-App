"""The industries & commodities board (schema/library_and_sectors.md, B.2 and C.2): returns, measured
co-movement and signal ratios for every sector, industry and commodity fund. No model; nothing here is scored.

It reads the panel with the industry funds (store.load_panel(industry=True)); the pack never does. Each figure is
from stored adjusted closes and FRED's 10-year yield as of the board's day only. A null always comes with a reason
or `too_few`; nothing is filled.
"""

from __future__ import annotations

import numpy as np
import pandas as pd

from .panel import Panel
from .stats.quality import SPLIT_RATIOS, SUSPECT_MOVE
from .universe import COMMODITIES, INDUSTRY_FUNDS, SECTOR_FUNDS, UNIVERSE

VERSION = "industries/1"
LABEL = "measured co-movement, not cause"
REFERENCE = "SPY"
HORIZONS = {"d1": 1, "d5": 5, "d20": 20}
WINDOWS = {"w60": (60, 40), "w250": (250, 150)}        # sessions, minimum n (planner's decision 2)
RATIO_YEAR, RATIO_MIN_N = 250, 200
DRIVERS = ("y10", "oil", "dollar", "credit")
RATIOS = [
    ("CPER", "GLD", "Copper over gold"),
    ("XLY", "XLP", "Consumer discretionary over consumer staples"),
    ("HYG", "IEF", "High-yield bonds over Treasuries"),
    ("SMH", "SPY", "Semiconductors over the S&P 500"),
    ("KRE", "SPY", "Regional banks over the S&P 500"),
    ("IWM", "SPY", "Small caps over the S&P 500"),
]
UNITS = {"ret": "%", "rel_spy": "pp", "y10": "% per +10 bp", "oil": "% per +1%", "dollar": "% per +1%",
         "credit": "% per +1 pp of HYG minus IEF", "level": "as of this snapshot", "chg_20d": "%",
         "pctile_1y": "0-100"}


def funds() -> list[dict]:
    """The board's rows, in display order: sector funds (the 11 SPDRs, then SOXX, SMH, IGV), industry, commodity."""
    sector = [*SECTOR_FUNDS.values(), *[i for i in UNIVERSE if i.asset_class == "sector"
                                        and i not in SECTOR_FUNDS.values()]]
    return ([{"inst": i, "group": "sector"} for i in sector]
            + [{"inst": i, "group": "industry"} for i in INDUSTRY_FUNDS]
            + [{"inst": i, "group": "commodity"} for i in COMMODITIES])


def _r(x, nd=2):
    return None if x is None or not np.isfinite(x) else round(float(x), nd)


def _ret(c: pd.Series, i: int, k: int) -> float | None:
    """% change over the k sessions ending at position i; None if either close is missing."""
    if i - k < 0:
        return None
    a, b = c.iloc[i - k], c.iloc[i]
    return (b / a - 1) * 100 if np.isfinite(a) and np.isfinite(b) and a else None


def _ytd(c: pd.Series, day: pd.Timestamp) -> float | None:
    """% change from the last close of the prior year; None for a fund with no close in that year."""
    prior = c[c.index.year < day.year].dropna()
    if prior.empty or not np.isfinite(c.at[day]):
        return None
    return (c.at[day] / prior.iloc[-1] - 1) * 100


def returns(c: pd.Series, day: pd.Timestamp) -> dict:
    i = c.index.get_loc(day)
    out = {k: _ret(c, i, n) for k, n in HORIZONS.items()}
    out["ytd"] = _ytd(c, day)
    return out


def drivers(p: Panel) -> pd.DataFrame:
    """Each driver's daily change on the panel's sessions: y10 in tens of bp (DGS10, no fill: a day FRED has no
    value is no observation), oil and dollar in % (USO, UUP), credit in pp (HYG return minus IEF return)."""
    r = p.returns() * 100
    col = (lambda t: r[t] if t in r.columns else pd.Series(np.nan, index=r.index))
    y10 = (p.macro["DGS10"].reindex(p.dates).diff() * 100 / 10 if "DGS10" in p.macro.columns
           else pd.Series(np.nan, index=p.dates))
    return pd.DataFrame({"y10": y10, "oil": col("USO"), "dollar": col("UUP"),
                         "credit": col("HYG") - col("IEF")}, index=p.dates)


def fit(y: pd.Series, x: pd.Series, min_n: int) -> dict:
    """Univariate least squares of y on x with an intercept: beta, r2 and n (days with both values)."""
    ok = np.isfinite(y.to_numpy(dtype=float)) & np.isfinite(x.to_numpy(dtype=float))
    n = int(ok.sum())
    if n < min_n:
        return {"beta": None, "r2": None, "n": n, "too_few": True}
    yv, xv = y.to_numpy(dtype=float)[ok], x.to_numpy(dtype=float)[ok]
    xd, yd = xv - xv.mean(), yv - yv.mean()
    sxx, syy = float(xd @ xd), float(yd @ yd)
    if sxx == 0:
        return {"beta": None, "r2": None, "n": n, "too_few": False, "reason": "the driver did not move"}
    beta = float(xd @ yd) / sxx
    r2 = (float(xd @ yd) ** 2 / (sxx * syy)) if syy else 0.0
    return {"beta": round(beta, 3), "r2": round(r2, 3), "n": n, "too_few": False}


def sensitivities(fund_ret: pd.Series, drv: pd.DataFrame, i: int) -> dict:
    out = {}
    for w, (size, min_n) in WINDOWS.items():
        lo = max(0, i - size + 1)
        y = fund_ret.iloc[lo:i + 1]
        out[w] = {d: fit(y, drv[d].iloc[lo:i + 1], min_n) for d in DRIVERS}
    return out


def _gap_reason(k: str) -> str:
    if k == "ytd":
        return "no close in the prior year"
    return f"no close {HORIZONS[k]} sessions back"


def _suspect(r: float | None, cls: str) -> str | None:
    """The pack's suspect-move screen (stats/quality.py), applied to a board fund's day."""
    if r is None:
        return None
    x = r / 100
    lim = SUSPECT_MOVE.get(cls, 0.45)
    why = []
    if abs(x) > lim:
        why.append(f"move beyond {lim:.0%} for {'an' if cls[:1] in 'aeiou' else 'a'} {cls} fund")
    if abs(x) > 0.3 and any(abs(1 + x - s) / s < 0.02 for s in SPLIT_RATIOS):
        why.append("price ratio matches a common split")
    return "; ".join(why) or None


def ratio(p: Panel, a: str, b: str, label: str, i: int) -> tuple[dict | None, str | None]:
    """A signal ratio's row, or (None, why) when an input is missing today. Never filled."""
    for t in (a, b):
        if t not in p.close.columns or not np.isfinite(p.close[t].iloc[i]):
            return None, f"no close for {t} on {p.dates[i].date()}"
    q = p.close[a] / p.close[b]
    lvl = float(q.iloc[i])
    year = q.iloc[max(0, i - RATIO_YEAR + 1):i + 1].dropna()
    n = len(year)
    pct = round(float((year <= lvl).mean()) * 100) if n >= RATIO_MIN_N else None
    return {"id": f"{a}/{b}", "label": label, "level": round(lvl, 4), "chg_20d": _r(_ret(q, i, 20)),
            "pctile_1y": pct, "n": n}, None


def board(panel: Panel, asof, pack_hash: str, held_back: dict[str, str] | None = None,
          basis_stale: dict[str, dict] | None = None) -> dict:
    """The C.2 board for `asof`. `panel` holds the industry funds (load_panel(industry=True)); `held_back` is the
    pack's held-back names with their reasons (such a fund is listed under `missing` with that reason);
    `basis_stale` is store.stale_funds(asof): a fund whose re-fetch after a split or dividend has failed is shown
    with `basis_stale` = {since, reason} (the planner, 2026-12-02)."""
    day = pd.Timestamp(asof).normalize()
    p = panel.asof(day)
    i = p.dates.get_loc(day)
    held_back = held_back or {}
    basis_stale = basis_stale or {}
    spy = p.close[REFERENCE] if REFERENCE in p.close.columns else pd.Series(np.nan, index=p.dates)
    spy_ret = returns(spy, day)
    drv = drivers(p)
    daily = p.returns() * 100
    rows, missing = [], []
    for f in funds():
        inst = f["inst"]
        t = inst.ticker
        if t not in p.close.columns or p.close[t].dropna().empty:
            missing.append({"ticker": t, "reason": "no stored closes"})
            continue
        c = p.close[t]
        if not np.isfinite(c.iloc[i]):
            missing.append({"ticker": t, "reason": f"no close for {day.date()}"})
            continue
        if t in held_back:
            missing.append({"ticker": t, "reason": held_back[t]})
            continue
        ret = returns(c, day)
        why = _suspect(ret["d1"], inst.asset_class)
        if why:
            missing.append({"ticker": t, "reason": f"held back: {why}"})
            continue
        rows.append({
            "ticker": t, "name": inst.name, "group": f["group"], "label": inst.stands_for,
            "close": _r(c.iloc[i]),
            "ret": {k: _r(v) for k, v in ret.items()},
            "rel_spy": {k: _r(v - spy_ret[k]) if v is not None and spy_ret[k] is not None else None
                        for k, v in ret.items()},
            "sens": sensitivities(daily[t], drv, i),
            # A split or dividend whose re-fetch failed: the stored closes are on the old basis since `since`, so
            # returns spanning it include the dividend drop or the split (the 30% screen misses a dividend).
            "basis_stale": basis_stale.get(t),
            "missing": [{"field": f"ret.{k}", "reason": _gap_reason(k)} for k, v in ret.items() if v is None],
        })
    ratios = []
    for a, b, label in RATIOS:
        row, why = ratio(p, a, b, label, i)
        if row is None:
            missing.append({"ratio": f"{a}/{b}", "reason": why})
        else:
            ratios.append(row)
    return {"asof": str(day.date()), "pack_hash": pack_hash, "version": VERSION, "label": LABEL,
            "funds": rows, "ratios": ratios, "units": UNITS, "missing": missing}
