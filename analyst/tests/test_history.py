import numpy as np
import pandas as pd
import pytest

from mca.panel import Panel
from mca.stats import analogs, history_test
from mca.stats.history_test import SpecError


def toy_panel(n=600, seed=3):
    idx = pd.bdate_range("2015-01-01", periods=n)
    rng = np.random.default_rng(seed)
    spy = 100 * np.cumprod(1 + rng.normal(0.0003, 0.01, n))
    close = pd.DataFrame({"SPY": spy, "SOXX": spy * np.cumprod(1 + rng.normal(0, 0.005, n))}, index=idx)
    macro = pd.DataFrame({"DGS10": 2 + np.cumsum(rng.normal(0, 0.05, n))}, index=idx)
    return Panel(close=close, volume=pd.DataFrame(index=idx), macro=macro)


def test_history_test_counts_match_a_hand_count():
    p = toy_panel()
    spec = {"conditions": [{"series": "return:SPY", "op": "<", "value": -0.015}],
            "target": "SPY", "horizon": 5, "expect": "up", "min_gap": 1}
    out = history_test.run(p, spec)
    r = p.close["SPY"].pct_change()
    fwd = p.close["SPY"].shift(-5) / p.close["SPY"] - 1
    mask = (r < -0.015) & fwd.notna()
    assert out["n"] == int(mask.sum())
    assert out["hits"] == int((fwd[mask] > 0).sum())
    assert out["ordinary_hit_rate"] == pytest.approx(float((fwd.dropna() > 0).mean()))


def test_history_test_relative_and_macro():
    p = toy_panel()
    spec = {"conditions": [{"series": "macro_chg_bp:DGS10", "op": ">", "value": 8}],
            "target": "SOXX", "benchmark": "SPY", "horizon": 5, "expect": "under"}
    out = history_test.run(p, spec)
    assert out["n"] > 5
    gaps = np.diff(pd.to_datetime(out["dates"]).map(p.dates.get_loc))
    assert (gaps >= 5).all()  # default min_gap = horizon keeps cases independent


def test_history_test_respects_asof():
    p = toy_panel()
    spec = {"conditions": [{"series": "return:SPY", "op": "<", "value": -0.01}], "target": "SPY", "horizon": 1, "expect": "up"}
    early = history_test.run(p, spec, asof=p.dates[300])
    assert all(pd.Timestamp(d) <= p.dates[300] for d in early["dates"])


@pytest.mark.parametrize("bad", [
    {},
    {"conditions": [{"series": "return:SPY", "op": "~", "value": 1}], "target": "SPY", "horizon": 5, "expect": "up"},
    {"conditions": [{"series": "return:SPY", "op": ">", "value": 1}], "target": "SPY", "horizon": 0, "expect": "up"},
    {"conditions": [{"series": "return:SPY", "op": ">", "value": 1}], "target": "SPY", "horizon": 5, "expect": "under"},
    {"conditions": [{"series": "return:SPY", "op": ">", "value": 1}], "target": "SPY", "horizon": 5, "expect": "up", "sql": "drop"},
])
def test_bad_specs_are_refused(bad):
    with pytest.raises(SpecError):
        history_test.run(toy_panel(), bad)


def test_unknown_series_is_refused():
    spec = {"conditions": [{"series": "return:NOPE", "op": ">", "value": 0}], "target": "SPY", "horizon": 5, "expect": "up"}
    with pytest.raises(SpecError):
        history_test.run(toy_panel(), spec)


def test_similar_conditions_keeps_gap_and_skips_recent():
    idx = pd.bdate_range("2010-01-01", periods=800)
    rng = np.random.default_rng(4)
    f = pd.DataFrame(rng.normal(size=(800, 5)), index=idx, columns=list("abcde"))
    out = analogs.similar_conditions(f, idx[-1], k=15, min_gap=20, exclude_recent=20)
    assert len(out) == 15
    pos = sorted(idx.get_loc(d) for d in out["date"])
    assert np.all(np.diff(pos) >= 20)
    assert max(pos) < 800 - 21
    assert out["distance"].is_monotonic_increasing


def test_outcomes_only_use_known_windows():
    idx = pd.bdate_range("2020-01-01", periods=100)
    c = pd.Series(np.arange(100, 200, dtype=float), index=idx)
    o = analogs.outcomes(c, [idx[10], idx[95]], asof=idx[-1], horizons=(1, 5))
    assert o["1"]["analogs"]["n"] == 2
    assert o["5"]["analogs"]["n"] == 1  # idx[95] + 5 is past the end
    assert o["1"]["analogs"]["share_up"] == 1.0
