import json

import numpy as np
import pytest

from mca import calibration


def _row(date, flags, expected, verdict="quiet", by=None):
    return {"date": date, "tests": 500, "flags": flags, "expected": expected, "verdict": verdict,
            "by_check": by or {"size": {"tests": 400, "flags": flags, "expected": expected}}}


def test_report_math_on_known_rows():
    rows = [_row(f"2025-01-{d:02d}", f, 5.0) for d, f in zip(range(1, 31), [5] * 20 + [10] * 10)]
    known = [_row("2025-02-03", 50, 5.0, "unusual")]  # also inside the window: must be left out of the fit
    rows.append(known[0])
    rep = calibration.report(rows, known, holdout=10, n_boot=200)
    assert rep["days"] == 30
    assert rep["by_check"]["size"]["ratio"] == pytest.approx(200 / 150)
    lo, hi = rep["by_check"]["size"]["ratio_95ci"]
    assert lo <= 200 / 150 <= hi
    assert rep["ratio_quantiles"]["p50"] == pytest.approx(1.0)
    flags = np.array([5] * 20 + [10] * 10, float)
    assert rep["flags_var_over_mean"] == pytest.approx(flags.var(ddof=1) / flags.mean())
    assert rep["known_days"][0]["share_of_ordinary_days_below"] == 1.0
    assert "holdout_check" not in rep  # 30 days is too few to split 20/10 with a margin


def test_holdout_cutoffs_are_fitted_on_older_days_only():
    rng = np.random.default_rng(1)
    rows = [_row(f"d{i:04d}", int(rng.poisson(5)), 5.0) for i in range(400)]
    rows[-50:] = [_row(f"d{i:04d}", 30, 5.0) for i in range(350, 400)]  # a noisy recent stretch
    rep = calibration.report(rows, [], holdout=100, n_boot=50)
    p95 = rep["holdout_check"]["cutoffs"]["p95"]
    assert p95["share_above_in_fit"] <= 0.06
    assert p95["share_above_in_holdout"] >= 0.5  # the hold-out shows the shift instead of absorbing it
    assert "CUT-OFFS FITTED ON THE OLDER 300 DAYS" in calibration.render(rep)


def test_score_days_in_parallel_matches_serial(panel, plants):
    days = [plants.quiet[0], plants.chip_crash]
    a = calibration.score_days(panel, days, workers=1)
    b = calibration.score_days(panel, days, workers=2)
    assert json.dumps(a) == json.dumps(b)
    assert a[1]["verdict"] == "unusual"


def test_without_a_check_recomputes_the_verdict_by_the_same_rule():
    by = {"size": {"tests": 400, "flags": 4, "expected": 4.0}, "own_way": {"tests": 100, "flags": 10, "expected": 1.0}}
    r = _row("2025-01-02", 14, 5.0, "unusual", by)
    (w,) = calibration.without([r], "own_way")
    assert (w["flags"], w["expected"], w["verdict"]) == (4, 4.0, "quiet")
    assert "own_way" not in w["by_check"] and r["by_check"]["own_way"]["flags"] == 10  # input untouched


def test_detail_report_splits_periods_and_explains_known_days():
    by = lambda ow: {"size": {"tests": 400, "flags": 5, "expected": 5.0}, "own_way": {"tests": 100, "flags": ow, "expected": 1.0}}
    rows = [_row(f"d{i:04d}", 5 + (i >= 300) * 4, 6.0, by=by((i >= 300) * 4)) for i in range(400)]
    known = [{**_row("k1", 19, 6.0, "unusual", by(14)), "flagged": [["own_way", "X", 4.0, 0.999]]}]
    det = calibration.detail_report(rows, known, holdout=100, n_boot=50)
    old, new = det["periods"]["older"], det["periods"]["latest"]
    assert old["by_check"]["own_way"]["ratio"] == 0 and new["by_check"]["own_way"]["ratio"] == pytest.approx(4.0)
    assert old["without_own_way"]["overall_ratio"] == new["without_own_way"]["overall_ratio"] == pytest.approx(1.0)
    k = det["known_days"][0]
    assert k["flags_by_check"] == {"own_way": 14, "size": 5} and k["verdict_without_own_way"] == "quiet"
    assert "KNOWN DAYS" in calibration.render_detail(det, None)


def test_own_way_variants_reproduce_the_pipeline_at_60_days(panel, plants):
    """The shortcut (one residual series over all history) matches what run_day counts for own_way."""
    days = [plants.quiet[0], plants.chip_crash, plants.volume_spike]
    rows = calibration.score_days(panel, days, workers=1)
    ow = calibration.own_way_variants(panel, days, windows=(60, 120))
    v = ow["variants"]["own_way_60"]
    tests = sum(r["by_check"]["own_way"]["tests"] for r in rows)
    flags = sum(r["by_check"]["own_way"]["flags"] for r in rows)
    assert abs(v["tests"] - tests) <= 3  # suspect-move skips are not applied here
    assert round(v["rate_both"] * v["tests"]) == flags
    assert v["rate_both"] <= min(v["rate_z_only"], v["rate_percentile_only"])
    assert set(ow["variants"]) == {"own_way_60", "own_way_120", "size_control"}


def test_magnitude_route_counts_extra_unusual_days():
    from mca import calibration

    rows = [{"date": "d1", "verdict": "quiet", "flagged": [["fear_gauge", "VIX", 14.0, 0.9999]]},
            {"date": "d2", "verdict": "busy", "flagged": [["size", "NVDA", 11.0, 0.9999]]},
            {"date": "d3", "verdict": "unusual", "flagged": [["size", "SPY", 20.0, 0.9999]]},
            {"date": "d4", "verdict": "quiet", "flagged": [["under_surface", "market:breadth", -7.0, 0.0001]]},
            # a known day can also sit among the stored rows: it is never counted as ordinary
            {"date": "k1", "verdict": "busy", "flagged": [["streak", "SPY:200d", 16.0, 0.9999]]}]
    known = [{"date": "k1", "verdict": "busy", "flagged": [["streak", "SPY:200d", 16.0, 0.9999]]}]
    m = calibration.magnitude_report(rows, known, bars=(6, 12))
    assert m["routes"]["market_wide>=12"]["extra_dates"] == ["d1"]
    assert m["routes"]["market_wide>=6"]["extra_dates"] == ["d1", "d4"]
    assert m["routes"]["any>=6"]["extra_unusual_days"] == 3 and m["routes"]["any>=12"]["extra_dates"] == ["d1"]
    assert m["routes"]["market_wide>=12"]["known_unusual"] == {"k1": True} and m["unusual_now"] == 1
    assert m["days"] == 4 and all(d != "k1" for d, *_ in m["top_market_z"])
