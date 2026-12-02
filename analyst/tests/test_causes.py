"""mca causes: what followed each stored cause, against same-size moves (stats/causes.py)."""

import json

import numpy as np
import pandas as pd
import pytest

from mca import clock
from mca.panel import Panel
from mca.stats import causes

DROP, BOUNCE = -0.05, 0.01


def _days(n, end="2026-06-30"):
    d = [x for x in pd.bdate_range(end=end, periods=int(n * 1.1)) if clock.is_trading_day(x)]
    return pd.DatetimeIndex(d[-n:])


@pytest.fixture(scope="module")
def planted():
    """AAA: quiet random returns, with a 5% drop every 30 sessions from session 300 that bounces 1% a day for 5 days."""
    days = _days(900)
    rng = np.random.default_rng(7)
    r = rng.normal(0, 0.004, len(days))
    drops = list(range(300, 880, 30))
    for i in drops:
        r[i] = DROP
        r[i + 1:i + 6] = BOUNCE
    close = pd.Series(100 * np.cumprod(1 + r), index=days)
    spy = pd.Series(100 * np.cumprod(1 + rng.normal(0, 0.004, len(days))), index=days)
    panel = Panel(close=pd.DataFrame({"AAA": close, "SPY": spy}), volume=pd.DataFrame({"AAA": 1.0, "SPY": 1.0}, index=days))
    return panel, [days[i] for i in drops]


def _label(day, **kw):
    return {"source": "brief", "date": day, "instrument": "AAA", "version": "brief-draft/3",
            "cause_type": "government_policy", "via": "rates", "relation": "with_day", "basis": "reported",
            "tier": "strong", "late": False, **kw}


def test_tiers_follow_basis_and_timing_verdict():
    assert causes.tier("reported", "deal", "fits") == "strong"
    assert causes.tier("reported", "deal", "unclear") == "weak"
    assert causes.tier("inferred", "flows", None) == "weak"
    assert causes.tier("unexplained", "none_found", None) == "none"
    assert causes.tier("reported", "none_found", "fits") == "none"


def test_a_label_counts_only_if_every_model_run_was_before_the_next_open():
    fri = "2026-06-26"   # the next open is Monday 09:30 New York, 13:30 UTC
    def run(at, by="model", fin=None):
        return {"at": at, "written_by": by, **({"finished_at": fin} if fin else {})}
    assert causes.next_open(fri) == pd.Timestamp("2026-06-29 09:30", tz="America/New_York")
    assert causes.written_in_time(fri, [run("2026-06-26T23:30:00+00:00")]) is True
    # L1: `at` is when the run started; what counts is when its calls finished.
    assert causes.written_in_time(fri, [run("2026-06-29T13:20:00+00:00", fin="2026-06-29T13:29:59+00:00")]) is True
    assert causes.written_in_time(fri, [run("2026-06-29T13:20:00+00:00", fin="2026-06-29T13:30:00+00:00")]) is False
    # Without finished_at (entries stored before it), the latest it can have finished: start + the workflow timeout.
    assert causes.written_in_time(fri, [run("2026-06-29T11:29:00+00:00")]) is True
    assert causes.written_in_time(fri, [run("2026-06-29T11:31:00+00:00")]) is False
    assert causes.written_in_time(fri, [run("2026-06-26T23:30:00+00:00"), run("2026-06-29T13:31:00+00:00")]) is False
    assert causes.written_in_time(fri, [run("2026-06-26T23:30:00+00:00", "code")]) is None
    assert causes.written_in_time(fri, []) is None


def test_brief_labels_skip_code_briefs_and_mark_late_ones():
    def brief(day, at, by="model"):
        return {"date": day, "usage": [{"at": at, "written_by": by}], "rendered": {
            "written_by": by, "version": "brief-draft/3",
            "day_cause": {"basis": "reported", "cause_type": "government_policy", "via": ["rates", "dollar"],
                          "cause_fit": {"verdict": "fits"}},
            "cards": [{"ticker": "NVDA", "basis": "inferred", "cause_type": "peer_read_through", "via": ["peer"],
                       "relation_to_day": "against_day", "cause_fit": None},
                      {"ticker": None, "basis": "unexplained", "cause_type": "none_found", "via": []}]}}

    labels, seen = causes.brief_labels([brief("2026-06-25", "2026-06-25T23:00:00+00:00"),
                                        brief("2026-06-24", "2026-07-20T12:00:00+00:00"),
                                        brief("2026-06-23", "2026-06-23T23:00:00+00:00", by="code")])
    assert seen == {"days": 3, "code_written": 1, "late_days": 1, "cards_without_ticker": 2}
    day = [x for x in labels if x["date"] == pd.Timestamp("2026-06-25")]
    assert [(x["instrument"], x["via"], x["relation"], x["tier"], x["late"]) for x in day] == [
        ("SPY", "dollar+rates", "day", "strong", False), ("NVDA", "peer", "against_day", "weak", False)]
    assert all(x["late"] for x in labels if x["date"] == pd.Timestamp("2026-06-24"))


def test_release_labels_cover_key_releases_on_each_instrument():
    ev = pd.DataFrame({"event_key": ["CPI", "EARNINGS:NVDA", "FOMC"], "date": ["2026-06-10", "2026-06-11", "2026-06-17"]})
    got = causes.release_labels(ev)
    assert [(x["cause_type"], x["instrument"]) for x in got] == [("CPI", "SPY"), ("CPI", "TLT"), ("FOMC", "SPY"),
                                                                ("FOMC", "TLT")]
    assert {x["tier"] for x in got} == {"code"} and causes.release_labels(pd.DataFrame()) == []


def test_wilson_interval_and_clusters():
    lo, hi = causes.wilson(0.5, 10)
    assert (round(lo, 3), round(hi, 3)) == (0.237, 0.763)
    assert causes.wilson(1.0, 12)[1] == 1.0 and causes.wilson(1.0, 12)[0] < 1.0
    assert all(causes.wilson(1.0, n)[1] == 1.0 and causes.wilson(0.0, n)[0] == 0.0 for n in range(1, 200))
    s = _days(30)
    rows = [{"date": s[i]} for i in (0, 3, 5, 6, 20)]
    assert [len(c) for c in causes.clusters(rows, s)] == [3, 1, 1]   # 0, 3, 5 within 5 of 0; 6 starts anew


def test_outcome_measures_what_followed_and_a_base_known_by_the_day(planted):
    panel, drops = planted
    s = causes.Series(panel.close["AAA"])
    o = s.outcome(drops[5], panel.close.index[-1])
    assert o["z0"] < -2 and o["pending"] is False
    assert o["follow"] is False and o["give_back"] is True      # 1.01**5 - 1 > half of 5%
    assert o["swings_5"] > 0 and o["swings_1"] > 0
    b = o["base"]
    assert b["n"] == 5 and b["give_back"] == 1.0 and b["follow"] == 0.0   # the five earlier planted drops
    assert b["median_size"] > 2
    # A day 10 sessions from the end has a 5-session outcome but no 20-session one; an early asof cuts both.
    last = s.outcome(panel.close.index[-10], panel.close.index[-1])
    assert last["swings_20"] is None and last["swings_5"] is not None
    early = s.outcome(drops[5], drops[5] + pd.Timedelta(days=3))
    assert early["pending"] is True and early["swings_5"] is None


def test_table_counts_clusters_tests_differences_and_keeps_late_labels_out(planted):
    panel, drops = planted
    labels = [_label(d) for d in drops]
    labels.append(_label(drops[3], instrument="AAA", relation="with_day"))   # a second card on the same day: same case
    labels.append(_label(drops[4], tier="weak", basis="inferred"))
    labels.append(_label(drops[6], late=True))
    t = causes.table(labels, panel)
    (key, cell), = [(k, c) for k, c in t["cells"].items() if k[-1] == "big"]
    assert key == ("brief", "brief-draft/3", "government_policy", "rates", "with_day", "cards", "down", "big")
    m = cell["main"]
    assert m["labels"] == len(drops) + 1 and m["clusters"] == len(drops)   # the same-day card is no new case
    assert m["give_back"] == 1.0 and m["follow"] == 0.0
    assert m["based"] == m["clusters"] - 1                         # the first drop has no earlier one
    assert m["base_give_back"] == pytest.approx(1.0) and m["give_back_diff"] == pytest.approx(0.0)
    lo, hi = m["give_back_diff_ci"]
    assert lo < 0 <= hi
    assert cell["weak"]["labels"] == 1 and cell["strong"] == len(drops) + 1
    assert [r["date"] for r in t["late"]] == [drops[6]]
    assert t["chance"] == {"cells_tested": 1, "comparisons": 2, "expected_by_chance": 0.1, "clear": 0}
    text = causes.render(t)
    assert "brief   government_policy via rates, with_day, on cards, down, big [brief-draft/3]" in text
    assert "Written after the fact, not counted:" in text and str(drops[6].date()) in text
    assert "about 0.1 would look this clear at 95%; 0 do." in text
    assert "base median" in text and f"on the {m['based']} cases with one" in text


def test_a_cell_with_few_cases_shows_no_rate(planted):
    panel, drops = planted
    t = causes.table([_label(d) for d in drops[:4]], panel)
    assert "too few (4)" in causes.render(t) and t["chance"]["cells_tested"] == 0


def test_cli_causes_reads_the_store_and_writes_the_table(tmp_path, planted, monkeypatch, capsys):
    from mca import cli

    panel, drops = planted

    class Store:
        def load_panel(self):
            return panel

        def stored_briefs(self):
            return [{"date": str(drops[2].date()), "usage": [{"at": f"{drops[2].date()}T23:00:00+00:00",
                                                               "written_by": "model"}],
                     "rendered": {"written_by": "model", "version": "brief-draft/3",
                                  "day_cause": {"basis": "unexplained", "cause_type": "none_found", "via": []},
                                  "cards": [{"ticker": "AAA", "basis": "reported", "cause_type": "deal",
                                             "via": [], "relation_to_day": "unrelated",
                                             "cause_fit": {"verdict": "fits"}}]}}]

        def __getattr__(self, name):
            raise AssertionError(f"mca causes called store.{name}")

    monkeypatch.setattr(cli, "_store", lambda settings: Store())
    assert cli.main(["causes", "--reports", str(tmp_path)]) == 0
    out = capsys.readouterr().out
    assert "brief   deal via -, unrelated, on cards, down, big" in out and "none_found via -, day, on SPY" in out and "nothing saved to the store" in out
    j = json.loads((tmp_path / "causes.json").read_text())
    assert {c["cause_type"] for c in j["cells"]} == {"deal", "none_found"}
    assert j["seen"]["days"] == 1 and j["late"] == []


def test_releases_are_read_per_instrument_and_show_no_strong_count(planted):
    panel, drops = planted
    ev = pd.DataFrame({"event_key": ["CPI"] * len(drops), "date": drops})
    t = causes.table(causes.release_labels(ev, instruments=("AAA", "SPY")), panel)
    ons = {k[5] for k in t["cells"]}
    assert ons == {"AAA", "SPY"}
    text = causes.render(t)
    assert "release CPI via -, release, on AAA, down, big" in text and "strong" not in text.split("Rule:")[1]


def test_follow_through_and_give_back_rules():
    assert causes.followed(0.01, 0.05) and not causes.followed(-0.01, 0.05)
    assert not causes.gave_back(-0.02, 0.05) and causes.gave_back(-0.03, 0.05)   # more than half came back
    assert not causes.gave_back(0.02, -0.05) and causes.gave_back(0.03, -0.05)
    assert not causes.gave_back(0.03, 0.05)


def test_the_base_uses_only_outcomes_known_by_the_day():
    """A same-size drop 3 sessions earlier has no known 5-session outcome yet, so it is not in the base."""
    days = _days(400)
    r = np.random.default_rng(3).normal(0, 0.004, len(days))
    for i in (100, 130, 160, 163):
        r[i] = DROP
    s = causes.Series(pd.Series(100 * np.cumprod(1 + r), index=days))
    from mca.stats.analogs import similar_move_z

    assert len(similar_move_z(s.z, days[163])[0]) == 3      # 100, 130 and 160 are same-size drops
    assert s.base(days[163])["n"] == 2                     # 160's 5-session window ends after 163


def test_the_difference_compares_only_the_cases_that_have_a_base():
    sessions = _days(400)
    base = {"follow": 0.0, "give_back": 1.0, "median_swings_5": 1.0, "median_size": 3.0}
    rows = [{"date": sessions[30 * i], "outcome": {"pending": False, "follow": False, "give_back": i >= 2,
                                                    "swings_5": 1.0, "z0": -3.0, "base": base if i >= 2 else None}}
            for i in range(12)]
    m = causes.summarize(rows, sessions)
    assert m["clusters"] == 12 and m["based"] == 10
    assert m["give_back"] == pytest.approx(10 / 12) and m["give_back_diff"] == pytest.approx(0.0)


# ------------------------------------------------- slice 2: brief labels as history_test series
def _brief_rows(drops):
    """Counted labels: strong policy-via-rates days, one weak one, one other cause, and a late one."""
    rows = [_label(d, instrument="SPY", relation="day") for d in drops[:6]]
    rows.append(_label(drops[6], instrument="SPY", relation="day", tier="weak", basis="inferred"))
    rows.append(_label(drops[7], instrument="SPY", relation="day", cause_type="deal", via="-"))
    rows.append(_label(drops[8], instrument="SPY", relation="day", late=True))
    rows.append(_label(drops[2], instrument="AAA", relation="against_day", cause_type="deal", via="peer"))
    return rows


def test_label_series_are_two_one_zero_or_empty(planted):
    from mca.stats.history_test import Resolver

    panel, drops = planted
    r = Resolver(panel, _brief_rows(drops))
    s = r.series("cause:government_policy")
    assert [s[d] for d in drops[:9]] == [2.0] * 6 + [1.0, 0.0] + [pytest.approx(np.nan, nan_ok=True)]
    assert s.notna().sum() == 8                          # only counted brief days are known; the late one is not
    v = r.series("via:rates")
    assert v[drops[0]] == 2.0 and v[drops[7]] == 0.0
    assert r.series("card_cause:AAA:deal")[drops[2]] == 2.0 and r.series("card_cause:AAA:deal")[drops[0]] == 0.0
    assert r.series("relation:AAA:against_day")[drops[2]] == 2.0
    assert r.series("card_cause:SPY:government_policy").max() == 0.0     # day rows are not cards


@pytest.mark.parametrize("name, msg", [
    ("cause:tariffs", "unknown cause value"), ("via:gold", "unknown via value"),
    ("card_cause:deal", "needs a ticker"), ("relation:AAA:sideways", "unknown relation value"),
    ("surprise:CPI", "surprise table"),
])
def test_label_series_refuse_unknown_names(planted, name, msg):
    from mca.stats.history_test import Resolver, SpecError

    panel, drops = planted
    with pytest.raises(SpecError, match=msg):
        Resolver(panel, _brief_rows(drops)).series(name)


def test_label_series_need_the_labels(planted):
    from mca.stats.history_test import Resolver, SpecError

    with pytest.raises(SpecError, match="needs the stored brief labels"):
        Resolver(planted[0]).series("cause:deal")


def test_a_principle_on_brief_labels_is_tested_and_says_how_few_days_it_has(planted):
    from mca.stats import history_test

    panel, drops = planted
    spec = {"conditions": [{"series": "cause:government_policy", "op": ">=", "value": 2},
                           {"series": "via:rates", "op": ">=", "value": 1}],
            "target": "AAA", "horizon": 5, "expect": "up", "min_gap": 1}
    res = history_test.run(panel, spec, labels=_brief_rows(drops))
    assert res["n"] == 6 and res["hits"] == 6                   # every planted drop bounced
    assert res["label_days"] == 8 and res["labels_from"] == str(drops[0].date())
    assert "forward record" in res["label_note"]
    weak = history_test.run(panel, {**spec, "conditions": [{"series": "cause:government_policy", "op": ">=",
                                                             "value": 1}]}, labels=_brief_rows(drops))
    assert weak["n"] == 7
    early = history_test.run(panel, spec, asof=drops[3], labels=_brief_rows(drops))
    assert early["n"] == 3 and early["label_days"] == 4              # labels after asof are not seen
    assert "label_days" not in history_test.run(panel, {**spec, "conditions": [
        {"series": "z:AAA", "op": "<", "value": -5}]})


def test_cli_history_test_loads_labels_only_when_the_spec_uses_them(planted, monkeypatch, capsys):
    from mca import cli

    panel, drops = planted
    calls = []

    class Store:
        def load_panel(self):
            return panel

        def stored_briefs(self):
            calls.append("stored_briefs")
            return [{"date": str(drops[0].date()), "usage": [{"at": f"{drops[0].date()}T23:00:00+00:00",
                                                               "written_by": "model"}],
                     "rendered": {"written_by": "model", "version": "brief-draft/3", "cards": [],
                                  "day_cause": {"basis": "reported", "cause_type": "deal", "via": [],
                                                "cause_fit": {"verdict": "fits"}}}}]

    monkeypatch.setattr(cli, "_store", lambda settings: Store())
    spec = {"conditions": [{"series": "cause:deal", "op": ">=", "value": 2}], "target": "AAA", "horizon": 5,
            "expect": "up"}
    assert cli.main(["history-test", json.dumps(spec)]) == 0
    out = json.loads(capsys.readouterr().out)
    assert out["n"] == 1 and out["label_days"] == 1 and calls == ["stored_briefs"]
    assert cli.main(["history-test", json.dumps({**spec, "conditions": [{"series": "z:AAA", "op": "<",
                                                                          "value": -5}]})]) == 0
    assert calls == ["stored_briefs"]


@pytest.mark.parametrize("written, start", [
    ("2026-11-25 15:59:59", "2026-11-25"),          # before the close: that close
    ("2026-11-25 16:00:00", "2026-11-27"),          # at the close: not strictly after; Thanksgiving next
    ("2026-11-25 07:00", "2026-11-25"),             # before the open
    ("2026-11-27 12:59", "2026-11-27"),             # half day closes at 13:00
    ("2026-11-27 13:00", "2026-11-30"),
    ("2026-11-28 10:00", "2026-11-30"),             # Saturday
    ("2026-12-24 15:00", "2026-12-28"),             # after the half-day close, Christmas next
    ("2026-11-25T20:59:59Z", "2026-11-25"),         # UTC, winter: 16:00 New York is 21:00Z
    ("2026-11-25T21:00:00Z", "2026-11-27"),
    ("2026-06-01T19:59:59Z", "2026-06-01"),         # summer: 16:00 New York is 20:00Z
    ("2026-06-01T20:00:00Z", "2026-06-02"),
])
def test_a_view_starts_at_the_first_close_strictly_after_it_was_written(written, start):
    assert str(clock.first_close_after(written)) == start


def test_a_view_closes_horizon_sessions_after_its_start():
    assert str(clock.sessions_after("2026-11-25", 1)) == "2026-11-27"
    assert str(clock.sessions_after("2026-11-25", 5)) == "2026-12-03"
    assert str(clock.sessions_after("2026-12-24", 1)) == "2026-12-28"
    assert str(clock.sessions_after("2026-11-25", 0)) == "2026-11-25"


def test_the_pack_says_which_close_a_view_written_after_this_close_starts_at():
    from mca.pipeline import session_info

    s = session_info(pd.Timestamp("2026-11-25"), pd.Timestamp("2026-11-24"))
    assert s["next_date"] == "2026-11-27" and s["next_close"] == "2026-11-27T13:00:00-05:00"   # Thanksgiving; half day
    for written in ("2026-11-25T21:00:00Z", "2026-11-27T17:59:00Z"):      # after the close; before the next one
        assert str(clock.first_close_after(written)) == s["next_date"]


def test_the_day_after_a_missing_close_has_no_return_not_a_two_day_one():
    # The reviewer's B3 (2026-12-02): a held-back stock's gap must not become a two-day return.
    from mca.stats import past_cases
    from mca.stats.causes import Series

    idx = pd.bdate_range("2026-01-01", periods=6)
    close = pd.Series([100.0, 101.0, np.nan, 110.0, 111.0, 112.0], index=idx)
    for s in (Series(close), past_cases._Series(close)):
        assert idx[2] not in s.rets.index and idx[3] not in s.rets.index
        assert s.rets[idx[4]] == 111.0 / 110.0 - 1 and list(s.close.index) == [d for d in idx if d != idx[2]]
