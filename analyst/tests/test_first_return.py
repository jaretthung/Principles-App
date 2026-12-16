"""A universe name with exactly one return (its closes before the day before left out, as a new listing has them):
the checks run, and the day's pack names it only where a one-day figure is shown (the planner and the reviewer,
2026-12-16)."""

import copy

import numpy as np
import pytest

from mca.config import Thresholds, Windows
from mca.pipeline import run_day
from mca.stats import checks


def _one_return(panel, t, day):
    q = copy.copy(panel)
    q.close = panel.close.copy()
    d1 = q.close.index[q.close.index < day][-1]
    q.close.loc[q.close.index < d1, t] = np.nan
    return q


def _name(panel):
    stocks = set(panel.meta.index[panel.meta["asset_class"] == "stock"])
    return next(t for t in panel.tickers() if t in stocks)


def test_a_first_return_has_no_run_before_it(panel):
    day, t = panel.dates[-4], _name(panel)
    assert panel.close[t].loc[:day].notna().sum() > 2520          # a long history, left out before the day before
    q = _one_return(panel, t, day)
    rets = q.returns()
    specs = checks.default_specs(Thresholds(), Windows())
    got = [r for r in checks.check_streaks(q, day, specs, rets, set()) if r.subject == t]
    assert all(r.detail["run"] in (1, -1) and r.detail["ended_run"] == 0 for r in got)


def _walk(x, path=()):
    if isinstance(x, dict):
        for k, v in x.items():
            yield from _walk(v, (*path, k))
    elif isinstance(x, list):
        for i, v in enumerate(x):
            yield from _walk(v, (*path, i))
    else:
        yield path, x


ONE_DAY = {"index_drivers": "return"}   # the pack's per-name rows that show only the day's return


def test_run_day_completes_and_names_it_only_with_its_one_day_return(panel):
    day, t = panel.dates[-4], _name(panel)
    q = _one_return(panel, t, day)
    res = run_day(q, day)
    pack = res.data_pack()
    true = float(panel.close.at[day, t] / panel.close.loc[:day, t].iloc[-2] - 1)
    for path, v in _walk(pack):
        if v != t:
            continue
        assert path[0] in ONE_DAY, path
        row = pack[path[0]][path[1]]
        assert row[ONE_DAY[path[0]]] == pytest.approx(true, rel=1e-12), (path, row)
