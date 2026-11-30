import numpy as np
import pandas as pd
import pytest

from mca.panel import Panel
from mca.pipeline import run_day
from mca.stats import benchmark


def _panel(dip_day=None, fred_drop_last=0, weights=True):
    """SPY as the exact cap-weighted index of three stocks, and FRED's level equal to it."""
    rng = np.random.default_rng(5)
    days = pd.bdate_range("2026-01-01", periods=60)
    rets = pd.DataFrame(rng.normal(0, 0.01, (len(days), 3)), index=days, columns=["AAA", "BBB", "CCC"])
    prices = (1 + rets).cumprod() * 100
    cap = prices * pd.Series({"AAA": 1.0, "BBB": 3.0, "CCC": 2.0})
    index = cap.sum(axis=1) / cap.sum(axis=1).iloc[0] * 500
    spy = index.copy()
    if dip_day is not None:
        spy.iloc[dip_day] *= 0.993  # SPY closes 0.7% below its holdings for one day, then catches up
    w = cap.iloc[-1] / cap.iloc[-1].sum()
    close = pd.concat([prices, spy.rename("SPY")], axis=1)
    meta = pd.DataFrame({"asset_class": ["stock"] * 3 + ["equity_index"],
                         "index_weight": (list(w) if weights else [np.nan] * 3) + [np.nan]}, index=[*w.index, "SPY"])
    macro = index.rename("SP500").to_frame()
    if fred_drop_last:
        macro = macro.iloc[:-fred_drop_last]
    return Panel(close=close, volume=close * 0 + 1, meta=meta, macro=macro)


def test_tracking_day_is_ok():
    b = benchmark.check(_panel(), _panel().dates[-1])
    assert b["state"] == "ok" and b["lines"] == [] and b["note"] is None
    assert {(c["fund"], c["against"], c["state"]) for c in b["comparisons"]} == {("SPY", "members", "ok"), ("SPY", "SP500", "ok")}


def test_planted_gap_produces_a_dated_line_and_stays_listed():
    p = _panel(dip_day=50)
    d = p.dates[50]
    b = benchmark.check(p, d)
    assert b["state"] == "gap"
    lines = [line for line in b["lines"] if f"below the S&P 500 on {d.date()}" in line]
    assert {("members" in line) for line in lines} == {True, False}  # the member rebuild and FRED both see it


def test_replayed_day_uses_weights_from_the_full_panel():
    # The stored weights are as of the last day. Scoring day 50 of 60, the rebuild must drift them back
    # from day 59, as the pipeline does by passing the uncut panel; then it matches FRED to the digit.
    p = _panel(dip_day=50)
    d = p.dates[50]
    b = benchmark.check(p.asof(d), d, members_from=p)
    gaps = {c["against"]: c["gaps"][-1]["gap"] for c in b["comparisons"] if c["gaps"]}
    assert gaps["members"] == pytest.approx(gaps["SP500"], abs=1e-9)
    wrong = benchmark.check(p.asof(d), d)  # cut panel alone: today's weights read as day 50's
    assert next(c for c in wrong["comparisons"] if c["against"] == "members")["gaps"][-1]["gap"] != pytest.approx(gaps["SP500"], abs=1e-6)
    # Three days later the gap (and the next day's catch-up) is still in the 5-day window, under its own date.
    assert b["state_today"] == "gap" and b["lines_today"]
    later = benchmark.check(p, p.dates[53])
    assert later["state"] == "gap" and any(str(d.date()) in line for line in later["lines"])
    assert later["state_today"] == "ok" and later["lines_today"] == []  # today itself tracked fine
    assert any("above" in line for line in later["lines"])  # 06-29-style catch-up


def test_nothing_compared_is_unchecked_not_ok():
    p = _panel(fred_drop_last=1, weights=False)
    b = benchmark.check(p, p.dates[-1])
    assert b["state"] == "unchecked" and "not checked" in b["note"]
    assert all(c["state"] == "unchecked" for c in b["comparisons"])


def test_fred_late_leaves_the_member_check_in_charge():
    p = _panel(fred_drop_last=1)
    b = benchmark.check(p, p.dates[-1])
    fred = next(c for c in b["comparisons"] if c["against"] == "SP500")
    assert b["state"] == "ok" and fred["state"] == "unchecked" and fred["days_compared"] == 4
    assert "FRED posts late" in b["note"]


def test_the_check_never_changes_scores(panel, plants):
    from dataclasses import replace

    d = plants.quiet[1]
    level = panel.close["SPY"].dropna().copy()
    level.loc[d:] *= 1.01   # FRED's level parts from SPY by 1% on d
    gapped = replace(panel, macro=panel.macro.drop(columns="SP500", errors="ignore").join(level.rename("SP500"), how="outer"))
    a, b = run_day(panel, d), run_day(gapped, d)
    key = lambda res: [(r.check, r.subject, r.value, r.z, r.flagged) for r in res.results]
    assert key(a) == key(b) and a.chance.flags == b.chance.flags
    fred_a = [c for c in a.benchmark["comparisons"] if c["against"] == "SP500"]
    fred_b = next(c for c in b.benchmark["comparisons"] if c["against"] == "SP500")
    assert fred_b["state"] == "gap" and (not fred_a or fred_a[0]["state"] != "gap")


def test_synthetic_spy_tracks_its_members_except_on_the_planted_days(panel, plants):
    # SPY is built from its members, so the benchmark check reads ok on ordinary days, and the
    # fixtures cover the other states: a gap today, a gap earlier in the window only, unchecked.
    from mca.stats.quality import index_from_members

    gap = (panel.close["SPY"].pct_change(fill_method=None) - index_from_members(panel)).dropna().abs()
    planted = {plants.spy_gap, panel.dates[panel.dates.get_loc(plants.spy_gap_earlier) - 2]}
    assert set(gap[gap > 0.005].index) == planted
    states = {d: (b["state"], b["state_today"]) for d in
              (plants.chip_crash, plants.spy_gap, plants.spy_gap_earlier, plants.spy_unchecked)
              for b in [benchmark.check(panel, d)]}
    # The synthetic FRED S&P 500 level is the member rebuild, so it agrees on every state; the ok
    # days are compared against both, so no "FRED posts late" note.
    assert all(benchmark.check(panel, d)["note"] is None for d in (plants.chip_crash, plants.stock_bond_break))
    assert states == {plants.chip_crash: ("ok", "ok"), plants.spy_gap: ("gap", "gap"),
                      plants.spy_gap_earlier: ("gap", "ok"), plants.spy_unchecked: ("unchecked", "unchecked")}
    assert plants.missing_members and panel.close.loc[plants.spy_unchecked, plants.missing_members].isna().all()


def test_the_member_rebuild_states_the_weight_it_covered():
    """G4-3. The rebuild renormalises over the members with a return; the notice says how much weight that was."""
    p = _panel(dip_day=50)
    d = p.dates[50]
    b = benchmark.check(p, d)
    line = next(x for x in b["lines"] if "members" in x and str(d.date()) in x)
    assert "rebuilt from its members, 100% of the index weight)" in line
    # A held-back member (its close blanked today) drops out: its weight is not covered, and under 90%
    # the rebuild does not vote, which the note says with the share.
    q = _panel(fred_drop_last=1)
    w = q.meta["index_weight"]
    held = w.drop("SPY").idxmin()
    q.close.loc[q.dates[-1], held] = np.nan
    b = benchmark.check(q, q.dates[-1])
    covered = 1 - w[held]
    members = next(c for c in b["comparisons"] if c["against"] == "members")
    assert members["weight_covered"][str(q.dates[-1].date())] == pytest.approx(covered, abs=1e-4)
    assert covered < 0.9 and b["state_today"] == "unchecked"
    assert f"SPY's member rebuild covered only {covered:.0%} of the index weight (90% needed)" in b["note"]


def test_a_member_with_no_price_column_counts_against_coverage():
    """F4. Coverage is measured against the whole index's weight: a member that holds 15% of it and has no
    price column at all is missing, not left out of the sum, so the rebuild does not vote."""
    from mca.stats.quality import index_from_members, member_coverage

    p = _panel()
    w = pd.to_numeric(p.meta["index_weight"], errors="coerce").dropna()
    meta = pd.concat([p.meta, pd.DataFrame({"asset_class": ["stock"], "index_weight": [0.15 / 0.85 * w.sum()]},
                                           index=["ZZZ"])])
    q = Panel(close=p.close, volume=p.volume, meta=meta, macro=p.macro)
    assert "ZZZ" not in q.close.columns
    cov = member_coverage(q).dropna()
    assert cov.iloc[1:].round(6).eq(0.85).all()
    assert index_from_members(q).empty and not index_from_members(p).empty
    members = next(c for c in benchmark.check(q, q.dates[-1])["comparisons"] if c["against"] == "members")
    assert members["state"] == "unchecked"
