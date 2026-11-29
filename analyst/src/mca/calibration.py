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
from .stats import robust
from .stats.checks import NON_EQUITY, default_specs, driver_for
from .stats.flags import verdict
from .stats.regression import rolling_ols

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
                         for k, v in c.by_check.items()},
            "flagged": [[r.check, r.subject, round(float(r.z), 2), round(float(r.percentile), 4)]
                        for r in res.results if r.flagged]}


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


HINDSIGHT = ("Caveat: every day is scored on today's universe (today's S&P 500 members, today's largest stocks, "
             "today's weights drifted back). Companies that left the index, failed or were bought are missing, "
             "and today's winners are over-represented in the past, so these rates describe the engine on the "
             "stocks that survived, not exactly what it would have said at the time.")


def render(rep: dict) -> str:
    L = [f"CALIBRATION  {rep['from']} to {rep['to']}, {rep['days']} ordinary days (known shock days excluded)", "=" * 72]
    o = rep["overall"]
    L.append(f"All checks: {o['flags']} flags against {o['expected']:.0f} expected by chance, "
             f"ratio {o['ratio']:.2f} (1.00 means the stated rates hold).")
    L.append(HINDSIGHT)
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


# ------------------------------------------------------------ follow-up detail
def without(rows: list[dict], check: str) -> list[dict]:
    """The same days with one check's tests taken out, verdicts recomputed by the same rule."""
    out = []
    for r in rows:
        b = r["by_check"].get(check, {"tests": 0, "flags": 0, "expected": 0.0})
        fl, ex = r["flags"] - b["flags"], r["expected"] - b["expected"]
        out.append({**r, "tests": r["tests"] - b["tests"], "flags": fl, "expected": ex, "verdict": verdict(fl, ex),
                    "by_check": {k: v for k, v in r["by_check"].items() if k != check}})
    return out


def detail_report(rows: list[dict], known: list[dict], holdout: int = 250, drop: str = "own_way",
                  n_boot: int = 1000) -> dict[str, Any]:
    """Per check and per day, the older days against the latest `holdout`, with and without `drop`."""
    known_dates = {r["date"] for r in known}
    ordinary = sorted((r for r in rows if r["date"] not in known_dates), key=lambda r: r["date"])
    periods = {"older": ordinary[:-holdout], "latest": ordinary[-holdout:]}
    out: dict[str, Any] = {"holdout": holdout, "dropped": drop, "periods": {}}
    for name, days in periods.items():
        if not days:
            continue
        full = report(days, [], holdout=10**9, n_boot=n_boot)
        less = report(without(days, drop), [], holdout=10**9, n_boot=n_boot)
        out["periods"][name] = {
            "from": days[0]["date"], "to": days[-1]["date"], "days": len(days),
            "by_check": {k: {f: v[f] for f in ("ratio", "ratio_95ci", "flags", "expected")} for k, v in full["by_check"].items()},
            "overall_ratio": full["overall"]["ratio"],
            "verdict_shares": full["verdict_shares"], "ratio_quantiles": full["ratio_quantiles"],
            f"without_{drop}": {"overall_ratio": less["overall"]["ratio"], "verdict_shares": less["verdict_shares"],
                                "ratio_quantiles": less["ratio_quantiles"]},
        }
    out["known_days"] = []
    for r in known:
        by = {k: v["flags"] for k, v in sorted(r["by_check"].items(), key=lambda kv: -kv[1]["flags"]) if v["flags"]}
        less = without([r], drop)[0]
        out["known_days"].append({
            "date": r["date"], "flags": r["flags"], "expected": r["expected"], "verdict": r["verdict"],
            "unusual_line": 3 * r["expected"] + 2, "flags_by_check": by,
            f"verdict_without_{drop}": less["verdict"], f"flags_without_{drop}": less["flags"],
            f"unusual_line_without_{drop}": 3 * less["expected"] + 2,
            "flagged": r.get("flagged", []),
        })
    return out


def own_way_variants(panel, dates, settings: Settings | None = None, windows=(60, 120, 250)) -> dict[str, Any]:
    """own_way's realised rate with betas fitted on other windows, and for each half of the two-test rule.

    The regression is fitted on the days before each day only, so one residual
    series over the whole history gives each day exactly what a replay of that
    day sees. The same loop on raw returns (the size check's measure, for the
    same names) is the control: a check that holds its stated rate. Suspect-move
    skips are not applied; they remove a handful of tests.
    """
    s = settings or Settings()
    spec = default_specs(s.thresholds, s.windows)["own_way"]
    rets = panel.returns()
    dates = pd.DatetimeIndex(dates)
    names = [t for t in panel.tickers() if panel.asset_class(t) not in NON_EQUITY and t in rets.columns]
    series: dict[str, list[pd.Series]] = {f"own_way_{w}": [] for w in windows}
    series["size_control"] = []
    for t in names:
        drv = driver_for(panel, t)
        if not drv or drv not in rets.columns:
            continue
        for w in windows:
            series[f"own_way_{w}"].append(rolling_ols(rets[t], rets[drv].rename("x"), w)[0].rename(t))
        series["size_control"].append(rets[t].rename(t))
    out: dict[str, Any] = {"names": len(series["size_control"]), "days": len(dates),
                           "rule": f"|z| >= {spec.z} and percentile >= {spec.percentile}", "nominal_rate": spec.alpha,
                           "variants": {}}
    for key, group in series.items():
        n = both = z_only = p_only = 0
        for sr in group:
            live = rets[sr.name]
            for d in dates:
                if not np.isfinite(live.get(d, np.nan)):
                    continue
                r = robust.score(sr, d, spec.z_lookback, spec.pct_lookback, spec.side, spec.min_z_history)
                if r is None or not np.isfinite(r.z):
                    continue
                n += 1
                zk = abs(r.z) >= spec.z
                pk = r.n_history >= spec.min_pct_history and r.percentile >= spec.percentile
                both += zk and pk
                z_only += zk
                p_only += pk
        out["variants"][key] = {"tests": n, "rate_both": both / n if n else np.nan,
                                "rate_z_only": z_only / n if n else np.nan,
                                "rate_percentile_only": p_only / n if n else np.nan,
                                "ratio_both": both / n / spec.alpha if n else np.nan}
    return out


def render_detail(det: dict, ow: dict | None) -> str:
    L = ["CALIBRATION FOLLOW-UP (read-only; nothing changed)", "=" * 72]
    drop = det["dropped"]
    for name, p in det["periods"].items():
        L.append(f"{name.upper()}: {p['from']} to {p['to']}, {p['days']} days. All checks ratio {p['overall_ratio']:.2f}; "
                 f"without {drop} {p[f'without_{drop}']['overall_ratio']:.2f}")
        for k, v in sorted(p["by_check"].items(), key=lambda kv: -(kv[1]["ratio"] if np.isfinite(kv[1]["ratio"]) else 0)):
            lo, hi = v["ratio_95ci"]
            L.append(f"   {k:<16} ratio {v['ratio']:>5.2f}  ({lo:.2f} to {hi:.2f})  {v['flags']:>5} flags, {v['expected']:>7.1f} expected")
        vs, vw = p["verdict_shares"], p[f"without_{drop}"]["verdict_shares"]
        L.append("   verdicts:          " + ", ".join(f"{k} {v:.1%}" for k, v in vs.items()))
        L.append(f"   verdicts w/o {drop}: " + ", ".join(f"{k} {v:.1%}" for k, v in vw.items()))
        L.append("   flags/expected:    " + ", ".join(f"{k} {v:.2f}" for k, v in p["ratio_quantiles"].items()))
        L.append(f"   ... w/o {drop}:   " + ", ".join(f"{k} {v:.2f}" for k, v in p[f"without_{drop}"]["ratio_quantiles"].items()))
        L.append("")
    L.append("KNOWN DAYS, flags by check")
    for k in det["known_days"]:
        L.append(f"   {k['date']}: {k['flags']} flags, unusual above {k['unusual_line']:.1f}, {k['verdict']}; "
                 + ", ".join(f"{c} {n}" for c, n in k["flags_by_check"].items()))
        L.append(f"      without {drop}: {k[f'flags_without_{drop}']} flags, unusual above "
                 f"{k[f'unusual_line_without_{drop}']:.1f}, {k[f'verdict_without_{drop}']}")
        if len(k["flagged"]) <= 40:
            L.append("      flagged: " + "; ".join(f"{c} {s} (z {z:+.1f})" for c, s, z, _ in k["flagged"]))
    if ow:
        L.append("")
        L.append(f"OWN_WAY DIAGNOSIS: {ow['names']} names x {ow['days']} days; rule {ow['rule']}; "
                 f"nominal rate {ow['nominal_rate']:.2%}")
        L.append(f"   {'variant':<14} {'tests':>8} {'both':>7} {'ratio':>6} {'z only':>8} {'pct only':>9}")
        for k, v in ow["variants"].items():
            L.append(f"   {k:<14} {v['tests']:>8,} {v['rate_both']:>7.2%} {v['ratio_both']:>6.2f} "
                     f"{v['rate_z_only']:>8.2%} {v['rate_percentile_only']:>9.2%}")
        L.append("   size_control is the same rule on the same names' raw returns.")
    L.append("")
    L.append("Caveat: the universe is today's members, so older days score names chosen with hindsight (not measured).")
    return "\n".join(L)


# ------------------------------------------------------------- magnitude route
# Index funds and the VIX: a size or streak flag on one of these is about the market as a whole.
MARKET_SUBJECTS = {"SPY", "QQQ", "DIA", "IWM", "RSP", "VIX"}
MARKET_CHECKS = {"under_surface", "fear_gauge"}


def _market_wide(check: str, subject: str) -> bool:
    return check in MARKET_CHECKS or str(subject).startswith("market:") or str(subject).split(":")[0] in MARKET_SUBJECTS


def magnitude_report(rows: list[dict], known: list[dict], bars=(6, 8, 10, 12, 15)) -> dict[str, Any]:
    """What a second route to "unusual" would do: a day is also unusual when one flag, market-wide
    only or any, has |z| at least `bar`. Replayed over stored calibration rows; nothing is re-scored."""
    known_dates = {k["date"] for k in known}
    rows = [r for r in rows if r["date"] not in known_dates]  # known shock days are scored apart, never "ordinary"
    out: dict[str, Any] = {"days": len(rows), "known": [k["date"] for k in known], "routes": {}}
    for scope in ("market_wide", "any"):
        for bar in bars:
            def fires(r):
                return any(abs(z) >= bar and (scope == "any" or _market_wide(c, s)) for c, s, z, _ in r["flagged"])
            extra = [r for r in rows if r["verdict"] != "unusual" and fires(r)]
            out["routes"][f"{scope}>={bar}"] = {
                "extra_unusual_days": len(extra),
                "from_quiet": sum(r["verdict"] == "quiet" for r in extra),
                "from_busy": sum(r["verdict"] == "busy" for r in extra),
                "extra_dates": [r["date"] for r in extra][:30],
                "known_unusual": {k["date"]: (k["verdict"] == "unusual" or fires(k)) for k in known},
                "known_by_route_alone": {k["date"]: fires(k) for k in known},
            }
    base = sum(r["verdict"] == "unusual" for r in rows)
    out["unusual_now"] = base
    out["top_market_z"] = sorted(
        ([r["date"], c, s, z] for r in rows for c, s, z, _ in r["flagged"] if _market_wide(c, s)),
        key=lambda x: -abs(x[3]))[:25]
    out["known_flags"] = {k["date"]: sorted(([c, s, z] for c, s, z, _ in k["flagged"]), key=lambda x: -abs(x[2]))[:12]
                          for k in known}
    return out


def render_magnitude(m: dict) -> str:
    L = [f"MAGNITUDE ROUTE over {m['days']} stored ordinary days ({m['unusual_now']} unusual now); "
         f"known days {', '.join(m['known'])}",
         f"   {'route':<18} {'extra unusual':>13} {'from quiet':>10} {'from busy':>9}  known days unusual"]
    for k, v in m["routes"].items():
        kn = ", ".join(f"{d} {'yes' if ok else 'no'}" for d, ok in v["known_unusual"].items())
        L.append(f"   {k:<18} {v['extra_unusual_days']:>13} {v['from_quiet']:>10} {v['from_busy']:>9}  {kn}")
    L.append("\nlargest market-wide |z| on ordinary days:")
    L += [f"   {d} {c} {s} z {z:+.1f}" for d, c, s, z in m["top_market_z"]]
    L.append("\nknown days, largest flags:")
    for d, fl in m["known_flags"].items():
        L.append(f"   {d}: " + "; ".join(f"{c} {s} z {z:+.1f}" for c, s, z in fl))
    return "\n".join(L)
