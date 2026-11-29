import numpy as np
import pandas as pd
import pytest

from mca.stats import robust
from mca.stats.regression import rolling_ols


def test_center_scale_matches_sd_for_normal_data():
    rng = np.random.default_rng(0)
    x = rng.normal(0.001, 0.02, 200_000)
    med, sc = robust.robust_center_scale(x)
    assert med == pytest.approx(0.001, abs=3e-4)
    assert sc == pytest.approx(0.02, rel=0.02)  # 1.4826 * MAD ~ sd for a normal


def test_one_crash_does_not_stretch_the_ruler():
    x = np.r_[np.tile([-0.01, 0.0, 0.01], 100), -0.5]
    _, sc_with = robust.robust_center_scale(x)
    _, sc_without = robust.robust_center_scale(x[:-1])
    assert sc_with == pytest.approx(sc_without)
    assert np.std(x) > 3 * np.std(x[:-1])  # the ordinary sd would have tripled


def test_percentile_rank_counts_ties_half():
    h = np.array([1.0, 2.0, 3.0, 3.0])
    assert robust.percentile_rank(h, 3.0, "high")[0] == pytest.approx((2 + 1) / 4)
    assert robust.percentile_rank(h, 10.0, "high")[0] == 1.0
    assert robust.percentile_rank(np.array([-5.0, 1.0, 2.0]), -3.0, "abs")[0] == pytest.approx(2 / 3)


def test_score_uses_only_prior_values():
    idx = pd.bdate_range("2020-01-01", periods=600)
    s = pd.Series(np.tile([-0.01, 0.01], 300), index=idx)
    s.iloc[-1] = 0.05
    r = robust.score(s)
    assert r.value == 0.05
    assert r.n_history == 599
    assert r.percentile == 1.0
    # Changing a value after `asof` cannot change the score at `asof`.
    asof = idx[400]
    a = robust.score(s, asof)
    s2 = s.copy()
    s2.iloc[401:] = 9.9
    assert robust.score(s2, asof) == a


def test_rolling_z_is_out_of_sample():
    idx = pd.bdate_range("2020-01-01", periods=300)
    rng = np.random.default_rng(1)
    s = pd.Series(rng.normal(0, 0.01, 300), index=idx)
    z = robust.rolling_robust_z(s, 252, 60)
    i = 280
    med, sc = robust.robust_center_scale(s.iloc[i - 252:i].to_numpy())
    assert z.iloc[i] == pytest.approx((s.iloc[i] - med) / sc)
    assert z.iloc[:60].isna().all()


def test_rolling_ols_recovers_beta_and_ignores_today():
    idx = pd.bdate_range("2020-01-01", periods=400)
    rng = np.random.default_rng(2)
    x = pd.Series(rng.normal(0, 0.01, 400), index=idx)
    y = 0.0005 + 1.7 * x + pd.Series(rng.normal(0, 0.002, 400), index=idx)
    resid, coef = rolling_ols(y, x.rename("x"), 60)
    assert coef["x"].iloc[-1] == pytest.approx(1.7, abs=0.1)
    # The fit judging day t never saw day t.
    y2 = y.copy()
    y2.iloc[-1] += 1.0
    resid2, coef2 = rolling_ols(y2, x.rename("x"), 60)
    assert coef2.iloc[-1].equals(coef.iloc[-1])
    assert resid2.iloc[-1] == pytest.approx(resid.iloc[-1] + 1.0)


def test_percentile_rank_counts_as_extreme_whole():
    h = np.array([1.0, 2.0, 3.0, 3.0])
    assert robust.percentile_rank(h, 3.0, "high") == (pytest.approx(0.75), 4, 2)  # both 3s are as large
    assert robust.percentile_rank(h, 10.0, "high")[1:] == (4, 0)
    assert robust.percentile_rank(np.array([-5.0, 1.0, 2.0]), -3.0, "abs")[2] == 1  # only -5 is as big a move
    assert robust.percentile_rank(h, np.nan, "high")[2] == 0


def test_score_carries_the_count_and_start_date():
    idx = pd.bdate_range("2020-01-01", periods=600)
    s = pd.Series(np.tile([-0.01, 0.01], 300), index=idx)
    s.iloc[100] = 0.08
    s.iloc[-1] = 0.05
    r = robust.score(s, pct_lookback=400)
    assert r.n_history == 400 and r.n_as_extreme == 0
    assert r.history_since == idx[-401].date().isoformat()
    r2 = robust.score(s)  # the whole history, which includes the 8% day
    assert r2.n_history == 599 and r2.n_as_extreme == 1 and r2.history_since == "2020-01-01"
