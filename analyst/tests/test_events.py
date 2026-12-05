from dataclasses import replace

import numpy as np
import pandas as pd
import pytest

from mca.panel import Panel
from mca.stats import comovement, events


def test_timing():
    assert events.timing("08:30") == "pre"
    assert events.timing("14:00") == "during"
    assert events.timing("16:05") == "post"
    assert events.timing("amc") == "post"
    assert events.timing(None) == "unknown"


def _panel():
    idx = pd.bdate_range("2024-03-01", periods=5)
    close = pd.DataFrame({"SPY": [100, 101, 99, 100, 102.0], "TLT": [90, 90, 91, 92, 92.0]}, index=idx)
    ev = pd.DataFrame([
        {"id": 1, "event_key": "CPI", "name": "Consumer Price Index", "date": idx[2], "time_et": "08:30", "actual": 0.4, "expected": 0.3},
        {"id": 2, "event_key": "NVDA_EARNINGS", "name": "NVDA earnings", "date": idx[2], "time_et": "amc", "actual": None, "expected": None},
    ])
    return Panel(close=close, volume=pd.DataFrame(index=idx), events=ev), idx


def test_reaction_windows():
    p, idx = _panel()
    rows = events.reactions_for(p, p.events.iloc[0].to_dict(), ["SPY"])
    # Pre-market CPI on day 2: base is day 1's close (101); close reaction is day 2 (99).
    assert rows[0]["r_close"] == pytest.approx(99 / 101 - 1)
    assert rows[0]["r_next_day"] == pytest.approx(100 / 101 - 1)
    rows = events.reactions_for(p, p.events.iloc[1].to_dict(), ["SPY"])
    # After-close earnings on day 2: base is day 2's close; first reaction is day 3.
    assert rows[0]["r_close"] == pytest.approx(100 / 99 - 1)
    assert rows[0]["r_next_day"] == pytest.approx(102 / 99 - 1)


def test_reactions_not_yet_known_stay_empty():
    p, idx = _panel()
    cut = p.asof(idx[2])
    rows = events.reactions_for(cut, cut.events.iloc[0].to_dict(), ["SPY"])
    assert np.isnan(rows[0]["r_next_day"])
    assert np.isfinite(rows[0]["r_close"])


def test_asof_hides_future_actuals():
    p, idx = _panel()
    cut = p.asof(idx[1])
    assert cut.events["actual"].isna().all()   # CPI is scheduled but not released yet
    assert len(cut.events) == 2                 # still visible for "what to watch"


def test_reaction_table():
    p, idx = _panel()
    rx = pd.DataFrame(events.reactions_for(p, p.events.iloc[0].to_dict(), ["SPY", "TLT"]))
    t = events.reaction_table(rx, p.events)
    assert set(t["surprise"]) == {"above"}
    assert len(t) == 2


def test_packs_find_groups():
    idx = pd.bdate_range("2024-01-01", periods=120)
    rng = np.random.default_rng(5)
    f1, f2 = rng.normal(0, 0.01, 120), rng.normal(0, 0.01, 120)
    rets = pd.DataFrame({
        "A": f1 + rng.normal(0, 0.002, 120), "B": f1 + rng.normal(0, 0.002, 120), "C": f1 + rng.normal(0, 0.002, 120),
        "X": f2 + rng.normal(0, 0.002, 120), "Y": f2 + rng.normal(0, 0.002, 120),
        "Z": rng.normal(0, 0.01, 120),
    }, index=idx)
    g = comovement.packs(rets, list(rets.columns), idx[-1], 60)
    assert ["A", "B", "C"] in g and ["X", "Y"] in g
    assert not any("Z" in x for x in g)


def test_lead_lag_detects_a_leader():
    idx = pd.bdate_range("2023-01-01", periods=300)
    rng = np.random.default_rng(6)
    a = rng.normal(0, 0.01, 300)
    b = np.r_[0, a[:-1]] * 0.8 + rng.normal(0, 0.004, 300)
    rets = pd.DataFrame({"A": a, "B": b, "C": rng.normal(0, 0.01, 300)}, index=idx)
    ll = comovement.lead_lag(rets, ["A", "B", "C"], idx[-1], 250)
    top = ll.iloc[0]
    assert (top["leader"], top["follower"]) == ("A", "B")
    assert top["corr"] > 0.7


def _bars(day, start, step):
    ts = pd.date_range(pd.Timestamp(day) + pd.Timedelta(hours=9, minutes=30), periods=78, freq="5min")
    px = start * (1 + step * np.arange(1, 79))
    return pd.DataFrame({"open": px, "high": px, "low": px, "close": px, "volume": 1.0}, index=ts)


def test_a_past_event_never_takes_r_30m_from_a_later_days_bars():
    # The reviewer's case: a CPI release on 2025-06-17, a panel loaded on 2025-06-30 with
    # that day's bars. Scoring 2025-06-17 used to read 2025-06-30's bars for r_30m.
    from mca.panel import Panel

    days = pd.bdate_range("2025-06-02", "2025-06-30")
    close = pd.DataFrame({"SPY": 100.0 + np.arange(len(days))}, index=days)
    ev = pd.DataFrame([{"id": 1, "event_key": "CPI", "name": "CPI", "date": pd.Timestamp("2025-06-17"),
                        "time_et": "08:30"}])
    later = Panel(close=close, volume=close * 0 + 1, events=ev, intraday={"SPY": _bars("2025-06-30", 200.0, 0.001)})
    p = later.asof("2025-06-17")
    assert p.intraday == {}  # nothing after the scored day
    row = events.reactions_for(p, ev.iloc[0].to_dict(), ["SPY"])[0]
    assert np.isnan(row["r_30m"])
    # Bars for the event day itself still count, even beside a later day's bars.
    both = pd.concat([_bars("2025-06-17", 110.0, 0.0005), _bars("2025-06-30", 200.0, 0.001)])
    p = Panel(close=close, volume=close * 0 + 1, events=ev, intraday={"SPY": both}).asof("2025-06-17")
    base = close.at[pd.Timestamp("2025-06-16"), "SPY"]
    row = events.reactions_for(p, ev.iloc[0].to_dict(), ["SPY"])[0]
    assert row["r_30m"] == pytest.approx(110.0 * (1 + 0.0005 * 7) / base - 1)  # the bar starting 10:00 is the 7th


def test_a_30_minute_reaction_reads_only_the_reacting_sessions_bars():
    """I. The panel can hold another session's bars (the prior day's, a later day's): a pre-market event's
    30-minute reaction is the reacting session's first half hour, never another day's."""
    p, idx = _panel()
    def day_bars(day, price):
        ts = pd.date_range(day + pd.Timedelta(hours=9, minutes=30), periods=78, freq="5min")
        return pd.DataFrame({"open": price, "high": price, "low": price, "close": price, "volume": 1.0}, index=ts)
    p.intraday = {"SPY": pd.concat([day_bars(idx[1], 500.0), day_bars(idx[2], 99.5), day_bars(idx[3], 700.0)])}
    (row,) = events.reactions_for(p, p.events.iloc[0].to_dict(), ["SPY"])   # CPI 08:30 on idx[2], base 101
    assert row["r_30m"] == pytest.approx(99.5 / 101 - 1)
    p.intraday = {"SPY": day_bars(idx[1], 500.0)}                          # only another day's bars
    (row,) = events.reactions_for(p, p.events.iloc[0].to_dict(), ["SPY"])
    assert np.isnan(row["r_30m"])


def test_a_reaction_is_in_a_days_pack_only_when_one_of_its_windows_closes_that_day():
    # Fri 2026-11-20 .. Tue 2026-11-24 (the case the owner read on the 24th: Friday's 10:00 UMICH).
    idx = pd.DatetimeIndex(["2026-11-19", "2026-11-20", "2026-11-23", "2026-11-24"])
    close = pd.DataFrame({"SPY": [715.87, 689.81, 722.29, 725.0]}, index=idx)
    ev = pd.DataFrame([
        {"id": 1, "event_key": "UMICH_SENTIMENT", "date": idx[1], "time_et": "10:00"},     # Friday, in session
        {"id": 2, "event_key": "XYZ_EARNINGS", "date": idx[1], "time_et": "amc"},         # Friday, after the close
        {"id": 3, "event_key": "CPI", "date": idx[3], "time_et": "08:30"},                # Tuesday, before the open
    ])
    p = Panel(close=close, volume=pd.DataFrame(index=idx), events=ev)
    on = lambda day: sorted(set(events.todays_reactions(p.asof(day), day)["event_key"]))
    assert on("2026-11-20") == ["UMICH_SENTIMENT"]                 # its close window
    assert on("2026-11-23") == ["UMICH_SENTIMENT", "XYZ_EARNINGS"]  # UMICH next_day; earnings close
    assert on("2026-11-24") == ["CPI", "XYZ_EARNINGS"]             # not UMICH: its windows closed on 11-20 and 11-23
    assert [str(x.date()) for x in events.closes_on(p, ev.iloc[0].to_dict())] == ["2026-11-20", "2026-11-23"]


# The r_30m root fix (the reviewer and the planner, 2026-12-05): the 5-minute bars are raw, so the 30-minute
# reaction's base is the adjusted base on the reacting session's own basis, adjusted base x stored close /
# adj_close of the reacting session's row (Panel.session_basis).
def _rebased_panel(k_before: dict, raw: list[float], idx, ex_at: dict):
    """SPY's adjusted closes as the provider serves them once actions dated `ex_at[i]` happened: every close dated
    before an ex-date is scaled by that action's factor `k_before[i]`. Returns the adjusted closes and the stored
    close / adj_close of each session."""
    adj = pd.Series(raw, index=idx, dtype=float)
    for i, ex in ex_at.items():
        adj[adj.index < ex] *= k_before[i]
    return adj, {d: float(c) / float(a) for d, c, a in zip(idx, raw, adj)}


def _cpi_panel(adj, basis, idx, bars, time_et="08:30"):
    ev = pd.DataFrame([{"id": 1, "event_key": "CPI", "name": "CPI", "date": idx[2], "time_et": time_et}])
    return Panel(close=pd.DataFrame({"SPY": adj}), volume=pd.DataFrame(index=idx), events=ev,
                 intraday={"SPY": bars}, session_basis={"SPY": dict(basis)})


def _flat(day, price):
    ts = pd.date_range(day + pd.Timedelta(hours=9, minutes=30), periods=78, freq="5min")
    return pd.DataFrame({"open": price, "high": price, "low": price, "close": price, "volume": 1.0}, index=ts)


RAW = [100.0, 101.0, 99.0, 100.0, 102.0]


def test_a_later_dividend_does_not_move_a_30_minute_reaction():
    idx = pd.bdate_range("2024-03-01", periods=5)
    bars = _flat(idx[2], 99.5)
    night_adj, night_basis = _rebased_panel({}, RAW, idx, {})        # the night the reacting session is saved
    assert set(night_basis.values()) == {1.0}
    night = _cpi_panel(night_adj, night_basis, idx, bars)
    (same,) = events.reactions_for(night, night.events.iloc[0].to_dict(), ["SPY"])
    assert same["r_30m"] == 99.5 / 101.0 - 1                         # raw bar over raw base, to the bit
    later_adj, later_basis = _rebased_panel({0: 0.98}, RAW, idx, {0: idx[4]})   # ex-dividend after the day
    later = _cpi_panel(later_adj, later_basis, idx, bars)
    (row,) = events.reactions_for(later, later.events.iloc[0].to_dict(), ["SPY"])
    assert row["r_30m"] == pytest.approx(same["r_30m"], rel=1e-12)
    # Without the basis (the formula before the fix) the reaction carries the dividend: 99.5 / (101 x 0.98) - 1.
    (old,) = events.reactions_for(replace(later, session_basis={}), later.events.iloc[0].to_dict(), ["SPY"])
    assert old["r_30m"] == pytest.approx(99.5 / (101.0 * 0.98) - 1, rel=1e-12)
    assert abs(old["r_30m"] - same["r_30m"]) > 0.015


def test_an_ex_date_on_the_reacting_day_keeps_the_dividend_out_of_the_30_minute_reaction():
    """The base session's close is on the old basis and the bars on the new one: the adjusted base takes the
    dividend out, the same night and after a later dividend."""
    idx = pd.bdate_range("2024-03-01", periods=5)
    bars = _flat(idx[2], 99.5)
    night_adj, night_basis = _rebased_panel({0: 0.99}, RAW, idx, {0: idx[2]})
    assert night_basis[idx[2]] == 1.0 and night_basis[idx[1]] != 1.0
    night = _cpi_panel(night_adj, night_basis, idx, bars)
    (same,) = events.reactions_for(night, night.events.iloc[0].to_dict(), ["SPY"])
    assert same["r_30m"] == 99.5 / (101.0 * 0.99) - 1
    later_adj, later_basis = _rebased_panel({0: 0.99, 1: 0.97}, RAW, idx, {0: idx[2], 1: idx[4]})
    later = _cpi_panel(later_adj, later_basis, idx, bars)
    (row,) = events.reactions_for(later, later.events.iloc[0].to_dict(), ["SPY"])
    assert row["r_30m"] == pytest.approx(same["r_30m"], rel=1e-12)


def test_the_basis_leaves_r_close_and_r_next_day_and_an_after_close_event_as_they_were():
    idx = pd.bdate_range("2024-03-01", periods=5)
    adj, basis = _rebased_panel({0: 0.98}, RAW, idx, {0: idx[4]})
    for time_et in ("08:30", "16:05"):
        p = _cpi_panel(adj, basis, idx, pd.concat([_flat(idx[2], 99.5), _flat(idx[3], 98.0)]), time_et)
        (new,) = events.reactions_for(p, p.events.iloc[0].to_dict(), ["SPY"])
        (old,) = events.reactions_for(replace(p, session_basis={}), p.events.iloc[0].to_dict(), ["SPY"])
        assert (new["r_close"], new["r_next_day"]) == (old["r_close"], old["r_next_day"])   # the same bits
        if time_et == "16:05":                                       # after the close: no 30-minute window
            assert np.isnan(new["r_30m"]) and np.isnan(old["r_30m"])
