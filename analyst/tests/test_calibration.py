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
