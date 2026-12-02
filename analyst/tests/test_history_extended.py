"""The library's extensions to history_test (extended=True only): surprise:, macro_chg_<N>d_bp, ratio:,
ratio_chg_<N>d, POLICY_PATH, macro: targets and window_from (analyst/schema/library_and_sectors.md, A.1)."""

import numpy as np
import pandas as pd
import pytest

from mca import surprises
from mca.panel import Panel
from mca.stats import history_test
from mca.stats.history_test import SpecError


def panel(n=1300, seed=5):
    idx = pd.bdate_range("2005-01-03", periods=n)
    rng = np.random.default_rng(seed)
    walk = lambda s, v: 100 * np.cumprod(1 + rng.normal(0, v, n))
    close = pd.DataFrame({t: walk(t, 0.01) for t in ("SPY", "XLY", "XLP", "HYG", "IEF", "GLD", "CPER")}, index=idx)
    macro = pd.DataFrame({"DGS2": 3 + np.cumsum(rng.normal(0, 0.04, n)),
                          "DGS10": 4 + np.cumsum(rng.normal(0, 0.04, n))}, index=idx)
    macro["DFEDTAR"] = np.where(idx < history_test.RANGE_START, 2.0, np.nan)
    macro["DFEDTARU"] = np.where(idx >= history_test.RANGE_START, 0.25, np.nan)
    macro["DFEDTARL"] = np.where(idx >= history_test.RANGE_START, 0.0, np.nan)
    return Panel(close=close, volume=pd.DataFrame(index=idx), macro=macro)


def first_prints(p, every=21, seed=9, stat="mom"):
    """Monthly 'releases' on sessions of the panel, plus one on a Saturday."""
    rng = np.random.default_rng(seed)
    days = list(p.dates[5::every])
    vals = rng.normal(0.2, 0.15, len(days))
    fp = pd.DataFrame({"observed": days, "released": days, "value": vals})
    return fp


BASE = {"target": "SPY", "horizon": 1, "expect": "up"}


# ---------------------------------------------------------------- validation


@pytest.mark.parametrize("spec, msg", [
    ({**BASE, "conditions": [{"series": "return:SPY", "op": ">", "value": 0}], "window_from": "prior_close"},
     "prior_close needs every condition"),
    ({**BASE, "conditions": [{"series": "surprise:CPILFESL", "op": ">", "value": 1},
                             {"series": "z:SPY", "op": "<", "value": 0}], "window_from": "prior_close"},
     "prior_close needs every condition"),
    ({**BASE, "conditions": [{"series": "surprise:CPILFESL", "op": ">", "value": 1}], "window_from": "open"},
     "window_from must be one of"),
    ({**BASE, "conditions": [{"series": "return:SPY", "op": ">", "value": 0}], "target": "macro:DGS2",
      "benchmark": "SPY", "expect": "over"}, "takes no benchmark"),
    ({**BASE, "conditions": [{"series": "return:SPY", "op": ">", "value": 0}], "target": "macro:DGS2",
      "benchmark": None, "expect": "over"}, "over/under needs a benchmark"),
    ({**BASE, "conditions": [{"series": "macro:PCOPPUSDM", "op": ">", "value": 0}]}, "licence"),
    ({**BASE, "conditions": [{"series": "ratio_chg_20d:PCOPPUSDM/GLD", "op": ">", "value": 0}]}, "licence"),
    ({**BASE, "conditions": [{"series": "return:SPY", "op": ">", "value": 0}], "target": "macro:PCOPPUSDM"},
     "licence"),
])
def test_extended_validator_refuses(spec, msg):
    with pytest.raises(SpecError, match=msg):
        history_test.validate(spec, extended=True)


def test_prior_close_with_surprise_only_is_accepted():
    spec = {**BASE, "conditions": [{"series": "surprise:CPILFESL", "op": ">=", "value": 1}],
            "target": "macro:DGS2", "window_from": "prior_close"}
    assert history_test.validate(dict(spec), extended=True) == spec


def test_the_owner_path_never_sees_the_extensions():
    """run() and validate() without extended refuse every new key and kind exactly as before."""
    p = panel()
    with pytest.raises(SpecError, match="unknown keys"):
        history_test.run(p, {**BASE, "conditions": [{"series": "return:SPY", "op": ">", "value": 0}],
                             "window_from": "close"})
    for name in ("ratio:XLY/XLP", "ratio_chg_20d:XLY/XLP", "macro_chg_20d_bp:DGS2"):
        with pytest.raises(SpecError, match="unknown series kind"):
            history_test.run(p, {**BASE, "conditions": [{"series": name, "op": ">", "value": 0}]})
    with pytest.raises(SpecError, match="no macro series 'POLICY_PATH'"):
        history_test.run(p, {**BASE, "conditions": [{"series": "macro:POLICY_PATH", "op": ">", "value": 0}]})
    with pytest.raises(SpecError, match="no price history for target 'macro:DGS2'"):
        history_test.run(p, {**BASE, "conditions": [{"series": "return:SPY", "op": ">", "value": 0}],
                             "target": "macro:DGS2"})


# ---------------------------------------------------------------- series


def resolver(p, fps=None):
    return history_test.Resolver(p, extended=True, first_prints=fps)


def test_ratio_and_its_change():
    p = panel()
    r = resolver(p)
    want = p.close["XLY"] / p.close["XLP"]
    pd.testing.assert_series_equal(r.series("ratio:XLY/XLP"), want, check_names=False)
    chg = r.series("ratio_chg_20d:XLY/XLP")
    assert chg.iloc[40] == pytest.approx(want.iloc[40] / want.iloc[20] - 1)
    with pytest.raises(SpecError, match="two tickers"):
        r.series("ratio:XLY")
    with pytest.raises(SpecError, match="no price history for 'NOPE'"):
        r.series("ratio:XLY/NOPE")


def test_macro_change_over_n_sessions_in_bp():
    p = panel()
    s = resolver(p).series("macro_chg_20d_bp:DGS10")
    lvl = p.macro["DGS10"]
    assert s.iloc[100] == pytest.approx((lvl.iloc[100] - lvl.iloc[80]) * 100)
    with pytest.raises(SpecError, match="1 to 252"):
        resolver(p).series("macro_chg_300d_bp:DGS10")


def test_policy_path_uses_the_single_target_before_the_range():
    p = panel()
    s = resolver(p).series("macro:POLICY_PATH")
    before = p.dates[p.dates < history_test.RANGE_START][-1]
    after = p.dates[p.dates >= history_test.RANGE_START][0]
    assert s[before] == pytest.approx(p.macro.at[before, "DGS2"] - 2.0)
    assert s[after] == pytest.approx(p.macro.at[after, "DGS2"] - 0.125)


def test_policy_path_without_the_old_target_is_empty_before_the_range():
    p = panel()
    p.macro = p.macro.drop(columns="DFEDTAR")
    s = resolver(p).series("macro:POLICY_PATH")
    assert s[p.dates < history_test.RANGE_START].isna().all()
    assert s[p.dates >= history_test.RANGE_START].notna().all()


def test_sizes_equal_the_packs_score_on_every_release_day():
    """The library's point-in-time size is the pack's: surprises.score on each release day, with only the
    first prints the pack would have fetched (released in the 8 years before)."""
    rng = np.random.default_rng(1)
    days = pd.date_range("2000-01-05", periods=300, freq="7D")       # weekly, ~5.7 years per 300
    days = days.append(pd.date_range("2006-01-04", periods=300, freq="30D"))
    for stat in ("level", "mom", "change"):
        fp = pd.DataFrame({"observed": days, "released": days, "value": rng.normal(1, 0.3, len(days))})
        got = surprises.sizes(fp, stat)
        checked = 0
        for day in days[::7]:
            start = day - pd.DateOffset(years=surprises.YEARS)
            window = fp[(fp["released"] > start) & (fp["released"] <= day)].reset_index(drop=True)
            want = surprises.score(window, day, stat).get("size")
            if want is None:
                assert np.isnan(got[day])
            else:
                assert got[day] == want
                checked += 1
        assert checked > 20


def test_surprise_series_lands_on_the_release_session_and_is_empty_elsewhere():
    p = panel()
    fp = first_prints(p)
    sat = pd.Timestamp("2007-06-02")                                  # a Saturday release lands on Monday
    fp = pd.concat([fp, pd.DataFrame({"observed": [sat], "released": [sat], "value": [5.0]})])
    s = resolver(p, {"CPILFESL": fp}).series("surprise:CPILFESL")
    sizes = surprises.sizes(fp, "mom")
    on = s.dropna()
    assert set(on.index) <= set(pd.to_datetime(fp["released"])) | {pd.Timestamp("2007-06-04")}
    assert on[pd.Timestamp("2007-06-04")] == sizes[sat]
    assert len(on) == int(sizes.notna().sum())
    assert s[~s.index.isin(on.index)].isna().all()                   # never 0 on a day with no release


def test_surprise_needs_known_series_and_stored_prints():
    p = panel()
    with pytest.raises(SpecError, match="unknown surprise series"):
        resolver(p, {}).series("surprise:NOPE")
    with pytest.raises(SpecError, match="needs the stored first prints"):
        resolver(p).series("surprise:CPILFESL")
    with pytest.raises(SpecError, match="no first prints stored"):
        resolver(p, {}).series("surprise:CPILFESL")


# ---------------------------------------------------------------- outcomes and windows


def test_prior_close_window_includes_the_trigger_session():
    p = panel()
    fp = first_prints(p)
    spec = {"conditions": [{"series": "surprise:CPILFESL", "op": ">", "value": -99}], "target": "SPY",
            "benchmark": "XLP", "horizon": 2, "expect": "over", "window_from": "prior_close"}
    c = history_test.cases(p, spec, first_prints={"CPILFESL": fp})
    d = c.dates[3]
    i = p.dates.get_loc(d)
    spy, xlp = p.close["SPY"], p.close["XLP"]
    want = (spy.iloc[i + 1] / spy.iloc[i - 1] - 1) - (xlp.iloc[i + 1] / xlp.iloc[i - 1] - 1)
    assert c.outcome[d] == pytest.approx(want)


def test_macro_target_is_the_change_in_bp_and_never_scored_on_a_missing_value():
    p = panel()
    p.macro.loc[p.dates[600], "DGS2"] = np.nan                        # not published that day
    spec = {"conditions": [{"series": "return:SPY", "op": ">", "value": -1}], "target": "macro:DGS2",
            "horizon": 5, "expect": "up", "min_gap": 1}
    c = history_test.cases(p, spec)
    lvl = p.macro["DGS2"]
    assert c.outcome[p.dates[100]] == pytest.approx((lvl.iloc[105] - lvl.iloc[100]) * 100)
    assert np.isnan(c.outcome[p.dates[595]])                          # its window ends on the missing day
    assert p.dates[595] not in c.dates
    last = p.dates[-1]
    assert last in c.pending and np.isnan(c.outcome[last])


def test_evaluable_marks_days_where_every_condition_has_a_value():
    p = panel()
    spec = {"conditions": [{"series": "ratio_chg_20d:XLY/XLP", "op": "<", "value": 0},
                           {"series": "macro_chg_5d_bp:DGS10", "op": ">", "value": -999}],
            "target": "SPY", "horizon": 5, "expect": "down"}
    c = history_test.cases(p, spec)
    assert not c.evaluable.iloc[:20].any() and c.evaluable.iloc[25:].all()
    assert (c.mask <= c.evaluable).all()


def test_learn_catches_what_the_new_paths_raise():
    """A library bug must not stop learn: every refusal is a SpecError (learn catches SpecError, KeyError,
    TypeError per principle)."""
    assert issubclass(SpecError, ValueError)
    p = panel()
    for spec in ({**BASE, "conditions": [{"series": "ratio:A", "op": ">", "value": 0}]},
                 {**BASE, "conditions": [{"series": "surprise:CPILFESL", "op": ">", "value": 0}]}):
        with pytest.raises(SpecError):
            history_test.cases(p, spec)


def test_every_library_forward_spec_is_valid_and_pre_registered():
    """library.toml's specs pass the extended validator; thresholds are frozen there (2026-12-02), before any
    history panel exists."""
    import tomllib
    from pathlib import Path

    import mca

    entries = tomllib.loads((Path(mca.__file__).parent / "library.toml").read_text())["principle"]
    forward = [e for e in entries if e["kind"] == "forward"]
    assert len(forward) == 22 and len(entries) == 25
    assert len({(e["id"], e["version"]) for e in entries}) == len(entries)
    for e in forward:
        history_test.validate(dict(e["test_spec"]), extended=True)
        assert e["fails_when"].strip() and e["statement"].strip()
        assert str(e["added"]) == "2026-12-02"
    assert not any(t in history_test.NO_DISPLAY for e in entries for t in str(e).replace("'", " ").split())
