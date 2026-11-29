"""`mca calibrate`: is "expected by chance" true, and where do quiet, busy and unusual sit?

Scores every trading day in a window exactly as replay does (each day sees
only data up to itself) and measures, without changing anything:

1. per check, the realised flag rate against its nominal rate;
2. per day, flags / expected, and its percentiles;
3. how clustered flags are (variance over mean of daily flags; 1 for Poisson);
4. the share of days under each current verdict;
5. where the known shock days fall.

Read-only: nothing is written to the database. Cut-offs suggested by the
data are set on the older days and checked on the most recent `holdout`
days, with the known shock days left out of both.
"""

from __future__ import annotations

import os
from concurrent.futures import ProcessPoolExecutor
from typing import Any

import numpy as np
import pandas as pd

from .config import Settings
from .pipeline import run_day

_PANEL = None  # each worker process holds one copy, set once by _init
_SETTINGS = None


def _init(panel, settings) -> None:
    global _PANEL, _SETTINGS
    _PANEL, _SETTINGS = panel, settings


def _score(d) -> dict:
    res = run_day(_PANEL, d, _SETTINGS)
    c = res.chance
    return {"date": pd.Timestamp(d).date().isoformat(), "tests": c.tests, "flags": c.flags,
            "expected": c.expected, "verdict": c.verdict,
            "by_check": {k: {"tests": int(v["tests"]), "flags": int(v["flags"]), "expected": float(v["expected"])}
                         for k, v in c.by_check.items()}}


def score_days(panel, dates, settings: Settings | None = None, workers: int | None = None, log_fn=print) -> list[dict]:
    """Score each day as replay does. Workers are fresh processes ("spawn": forking a process that
    already runs threads can deadlock), each sent the panel once."""
    workers = workers or os.cpu_count() or 1
    rows: list[dict] = []
    if workers == 1:
        _init(panel, settings)
        for i, d in enumerate(dates, 1):
            rows.append(_score(d))
            if i % 50 == 0:
                log_fn(f"  scored {i}/{len(dates)}")
        return rows
    import multiprocessing as mp

    with ProcessPoolExecutor(workers, mp_context=mp.get_context("spawn"), initializer=_init,
                             initargs=(panel, settings)) as pool:
        for i, row in enumerate(pool.map(_score, list(dates), chunksize=4), 1):
            rows.append(row)
            if i % 50 == 0:
                log_fn(f"  scored {i}/{len(dates)}")
    return rows


def _ratio(rows: list[dict]) -> np.ndarray:
    return np.array([r["flags"] / r["expected"] if r["expected"] else np.nan for r in rows])


QUANTILES = (0.5, 0.8, 0.9, 0.95, 0.99)


def report(rows: list[dict], known: list[dict], holdout: int = 250, n_boot: int = 2000, seed: int = 0) -> dict[str, Any]:
    """The calibration numbers, from per-day rows. `known` rows are placed but never used to fit."""
    known_dates = {r["date"] for r in known}
    rows = sorted(rows, key=lambda r: r["date"])
    ordinary = [r for r in rows if r["date"] not in known_dates]
    flags = np.array([r["flags"] for r in ordinary], dtype=float)
    ratio = _ratio(ordinary)

    # 1. Per check, with a day-block bootstrap so correlated tests on one day count as one draw.
    checks = sorted({k for r in ordinary for k in r["by_check"]})
    per_day = {k: np.array([[r["by_check"].get(k, {}).get(f, 0) for f in ("tests", "flags", "expected")]
                            for r in ordinary], dtype=float) for k in checks}
    rng = np.random.default_rng(seed)
    idx = rng.integers(0, len(ordinary), size=(n_boot, len(ordinary))) if ordinary else np.zeros((0, 0), int)
    by_check = {}
    for k, a in per_day.items():
        tests, fl, exp = a.sum(axis=0)
        if not tests:
            continue
        boot = a[idx]  # n_boot x days x 3
        with np.errstate(divide="ignore", invalid="ignore"):
            br = boot[:, :, 1].sum(axis=1) / boot[:, :, 2].sum(axis=1)
        lo, hi = np.nanpercentile(br, [2.5, 97.5]) if np.isfinite(br).any() else (np.nan, np.nan)
        by_check[k] = {"tests": int(tests), "flags": int(fl), "expected": float(exp),
                       "realised_rate": float(fl / tests), "nominal_rate": float(exp / tests),
                       "ratio": float(fl / exp) if exp else np.nan, "ratio_95ci": [float(lo), float(hi)],
                       "days_flagged": int((a[:, 1] > 0).sum())}

    # 2-4. Per day.
    q = {f"p{int(x * 100)}": float(np.nanquantile(ratio, x)) for x in QUANTILES} if len(ratio) else {}
    shares = pd.Series([r["verdict"] for r in ordinary]).value_counts(normalize=True).to_dict() if ordinary else {}
    total_flags, total_exp = flags.sum(), sum(r["expected"] for r in ordinary)
    out: dict[str, Any] = {
        "days": len(ordinary), "from": ordinary[0]["date"] if ordinary else None,
        "to": ordinary[-1]["date"] if ordinary else None,
        "overall": {"flags": int(total_flags), "expected": float(total_exp),
                    "ratio": float(total_flags / total_exp) if total_exp else np.nan},
        "by_check": by_check,
        "ratio_quantiles": q,
        "flags_mean": float(flags.mean()) if len(flags) else np.nan,
        "flags_var_over_mean": float(flags.var(ddof=1) / flags.mean()) if len(flags) > 1 and flags.mean() else np.nan,
        "verdict_shares": {k: float(shares.get(k, 0.0)) for k in ("quiet", "busy", "unusual")},
    }

    # 5. Known days against the ordinary distribution.
    out["known_days"] = [{"date": r["date"], "flags": r["flags"], "expected": r["expected"], "verdict": r["verdict"],
                          "ratio": r["flags"] / r["expected"] if r["expected"] else np.nan,
                          "share_of_ordinary_days_below": float(np.mean(ratio < r["flags"] / r["expected"]))
                          if len(ratio) and r["expected"] else np.nan} for r in known]

    # Cut-offs fitted on the older days, checked on the most recent `holdout`.
    if len(ordinary) > holdout + 50:
        fit, test = _ratio(ordinary[:-holdout]), _ratio(ordinary[-holdout:])
        cuts = {}
        for x in (0.8, 0.9, 0.95, 0.99):
            c = float(np.nanquantile(fit, x))
            cuts[f"p{int(x * 100)}"] = {"cutoff_ratio": c, "share_above_in_fit": float(np.mean(fit > c)),
                                        "share_above_in_holdout": float(np.mean(test > c)),
                                        "intended_share_above": round(1 - x, 2)}
        out["holdout_check"] = {"fit_days": len(fit), "holdout_days": len(test), "cutoffs": cuts}
    return out


def render(rep: dict) -> str:
    L = [f"CALIBRATION  {rep['from']} to {rep['to']}, {rep['days']} ordinary days (known shock days excluded)", "=" * 72]
    o = rep["overall"]
    L.append(f"All checks: {o['flags']} flags against {o['expected']:.0f} expected by chance, "
             f"ratio {o['ratio']:.2f} (1.00 means the stated rates hold).")
    L.append("")
    L.append("1. PER CHECK: realised flag rate against its nominal rate (95% interval by resampling days)")
    L.append(f"   {'check':<16} {'tests':>8} {'flags':>6} {'expected':>8} {'ratio':>6}  {'95% interval':<13} days flagged")
    for k, v in sorted(rep["by_check"].items(), key=lambda kv: -(kv[1]["ratio"] if np.isfinite(kv[1]["ratio"]) else 0)):
        lo, hi = v["ratio_95ci"]
        L.append(f"   {k:<16} {v['tests']:>8,} {v['flags']:>6,} {v['expected']:>8.1f} {v['ratio']:>6.2f}  "
                 f"{lo:>5.2f} to {hi:<5.2f} {v['days_flagged']:>5}")
    L.append("")
    q = rep["ratio_quantiles"]
    L.append("2. PER DAY: flags / expected")
    L.append("   " + ", ".join(f"{k} {v:.2f}" for k, v in q.items()))
    L.append("")
    L.append(f"3. SPREAD: daily flags average {rep['flags_mean']:.1f}; variance over mean {rep['flags_var_over_mean']:.2f} "
             "(1 if flags were independent; above 1 means they cluster)")
    L.append("")
    s = rep["verdict_shares"]
    L.append("4. VERDICTS under the current cut-offs: " + ", ".join(f"{k} {v:.1%}" for k, v in s.items()))
    L.append("")
    L.append("5. KNOWN SHOCK DAYS")
    for k in rep["known_days"]:
        L.append(f"   {k['date']}: {k['flags']} flags, {k['expected']:.1f} expected, ratio {k['ratio']:.1f}, "
                 f"{k['verdict']}; above {k['share_of_ordinary_days_below']:.1%} of ordinary days")
    hc = rep.get("holdout_check")
    if hc:
        L.append("")
        L.append(f"CUT-OFFS FITTED ON THE OLDER {hc['fit_days']} DAYS, CHECKED ON THE LATEST {hc['holdout_days']}")
        L.append(f"   {'percentile':<10} {'ratio cut-off':>13} {'above, fit':>11} {'above, holdout':>15} {'intended':>9}")
        for k, v in hc["cutoffs"].items():
            L.append(f"   {k:<10} {v['cutoff_ratio']:>13.2f} {v['share_above_in_fit']:>11.1%} "
                     f"{v['share_above_in_holdout']:>15.1%} {v['intended_share_above']:>9.0%}")
    L.append("")
    L.append("Nothing was changed: thresholds, per-check rates and the replay gate are as they were.")
    return "\n".join(L)
