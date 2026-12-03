"""How many equity sessions a glance row's change covers (`spans`), with its stored reason and caveat when over 1.

A row whose change is the difference of two stored values (DGS2, DGS10, 2s10s, VIX) covers 1 + the sessions strictly
between them: 2 the session after a bond-market holiday with stocks open. A fund's or credit's change is a one-session
return, or the row is missing. Every figure is kept as computed (the planner's rulings, 2026-12-03, with the
reviewer's corrections).
"""

import json
from dataclasses import replace

import numpy as np
import pandas as pd
import pytest

from mca import display, industries
from mca.brief import facts, numbers, writer

CAUSAL = ("because", "due to", "caused", "driven", "led to", "as a result", "thanks to", "on the back of")
EXPECT = ("expected", "forecast", "consensus", "estimate", "anticipated", "should", "will", "likely")


def _glance(p, day):
    q = p.asof(day)
    return {r["id"]: r for r in display.glance(q, q.returns(), day)["rows"]}


def _without(p, sid, days):
    macro = p.macro.copy()
    macro.loc[list(days), sid] = np.nan
    return replace(p, macro=macro)


def _md(d) -> str:
    return f"{d:%b} {d.day}"


# ---------------------------------------------------------------- the count


def test_spans_is_one_plus_the_sessions_strictly_between_and_never_zero():
    sessions = pd.bdate_range("2026-11-02", "2026-11-20")
    d = pd.DatetimeIndex
    assert list(display.spans_between(sessions, d(["2026-11-09", "2026-11-10"]))) == [1]   # adjacent sessions
    assert list(display.spans_between(sessions, d(["2026-11-10", "2026-11-12"]))) == [2]   # one session between
    assert list(display.spans_between(sessions, d(["2026-11-06", "2026-11-11"]))) == [3]   # Mon and Tue between
    # A value dated on a day that is not a session (a Saturday, a Good Friday print): no session strictly between.
    assert list(display.spans_between(sessions, d(["2026-11-13", "2026-11-14"]))) == [1]
    assert list(display.spans_between(sessions, d(["2026-11-14", "2026-11-16"]))) == [1]
    assert list(display.spans_between(sessions, d(["2026-11-14", "2026-11-17"]))) == [2]
    assert list(display.spans_between(sessions, d(["2026-11-09", "2026-11-10", "2026-11-12", "2026-11-13"]))) == [
        1, 2, 1]


# ---------------------------------------------------------------- the rows


def test_every_row_has_spans_and_the_strings_only_when_it_is_over_one(panel, plants):
    day = pd.Timestamp(plants.chip_crash)
    rows = _glance(panel, day)
    assert all("spans" in r for r in rows.values())
    for r in rows.values():
        assert r["spans"] == (None if "missing" in r else 1)
        assert "spans_reason" not in r and "spans_caveat" not in r


def test_a_yield_the_session_after_a_gap_covers_two_sessions_and_says_which_value_is_not_stored(panel, plants):
    day = pd.Timestamp(plants.chip_crash)
    gap = panel.dates[panel.dates.get_loc(day) - 1]
    rows = _glance(_without(panel, "DGS10", [gap]), day)
    ten, curve, two = rows["DGS10"], rows["2s10s"], rows["DGS2"]
    s = panel.macro_series("DGS10").loc[:day]
    assert ten["spans"] == 2 and ten["observed"] == str(day.date()) and ten["stale"] is False
    assert ten["change"] == pytest.approx((s.iloc[-1] - s.iloc[-3]) * 100, abs=0.01)   # kept as computed
    assert ten["spans_reason"] == f"covers 2 sessions: no 10-year Treasury yield is stored for {_md(gap)}"
    assert ten["spans_caveat"] == ("measured against a history of mostly one-session changes; this change covers "
                              "2 sessions")
    assert curve["spans"] == 2 and curve["spans_reason"] == ten["spans_reason"]
    assert two["spans"] == 1 and "spans_reason" not in two


@pytest.mark.parametrize("gone, reason", [
    (("DGS2",), "no 2-year Treasury yield is stored for {a}"),
    (("DGS2", "DGS10"), "neither the 2-year nor the 10-year Treasury yield is stored for {a}"),
])
def test_the_curves_reason_names_what_is_not_stored(panel, plants, gone, reason):
    day = pd.Timestamp(plants.chip_crash)
    gap = panel.dates[panel.dates.get_loc(day) - 1]
    p = panel
    for sid in gone:
        p = _without(p, sid, [gap])
    curve = _glance(p, day)["2s10s"]
    assert curve["spans"] == 2 and curve["spans_reason"] == "covers 2 sessions: " + reason.format(a=_md(gap))


def test_two_sessions_missing_one_series_each_say_the_two_are_not_both_stored(panel, plants):
    day = pd.Timestamp(plants.chip_crash)
    i = panel.dates.get_loc(day)
    a, b = panel.dates[i - 2], panel.dates[i - 1]
    curve = _glance(_without(_without(panel, "DGS2", [a]), "DGS10", [b]), day)["2s10s"]
    assert curve["spans"] == 3
    assert curve["spans_reason"] == (f"covers 3 sessions: the 2-year and 10-year Treasury yields are not both stored "
                                     f"for {_md(a)} or {_md(b)}")
    assert curve["spans_caveat"] == ("measured against a history of mostly one-session changes; this change covers "
                                "3 sessions")


def test_a_stale_value_dated_on_a_day_that_is_not_a_session_covers_one(panel):
    # A Monday whose session before is the Friday: a value dated on the Saturday (no session of the panel), none on
    # the Monday yet. The change is Friday's value to Saturday's: no session strictly between, so 1, never 0.
    day = next(d for i, d in enumerate(panel.dates) if i > 300 and d.weekday() == 0
               and panel.dates[i - 1] == d - pd.Timedelta(days=3))
    prev = day - pd.Timedelta(days=3)
    off = prev + pd.Timedelta(days=1)
    macro = panel.macro.copy()
    macro.loc[off] = macro.loc[prev] + 0.01
    macro = macro.sort_index()
    macro.loc[day, "DGS10"] = np.nan
    ten = _glance(replace(panel, macro=macro), day)["DGS10"]
    assert ten["observed"] == str(off.date()) and ten["stale"] is True and ten["spans"] == 1
    assert "spans_reason" not in ten


def test_a_vix_gap_covers_two_sessions(panel, plants):
    day = pd.Timestamp(plants.chip_crash)
    gap = panel.dates[panel.dates.get_loc(day) - 1]
    close = panel.close.copy()
    close.loc[gap, "VIX"] = np.nan
    vix = _glance(replace(panel, close=close), day)["VIX"]
    assert vix["spans"] == 2 and vix["spans_reason"] == f"covers 2 sessions: no VIX close is stored for {_md(gap)}"


def test_a_fund_or_credit_with_no_prior_close_is_missing_not_two_sessions(panel, plants):
    day = pd.Timestamp(plants.chip_crash)
    gap = panel.dates[panel.dates.get_loc(day) - 1]
    close = panel.close.copy()
    close.loc[gap, ["GLD", "IEF"]] = np.nan
    rows = _glance(replace(panel, close=close), day)
    for rid in ("GLD", "HYG-IEF"):
        assert "missing" in rows[rid] and rows[rid]["spans"] is None and rows[rid]["change"] is None
    assert rows["SPY"]["spans"] == 1


def test_the_strings_hold_no_causal_or_expectation_word():
    words = [display.SPANS_CAVEAT.format(n=2), "covers 2 sessions: no 10-year Treasury yield is stored for Nov 11",
             "neither the 2-year nor the 10-year Treasury yield is stored for",
             "the 2-year and 10-year Treasury yields are not both stored for", "no VIX close is stored for"]
    for text in words:
        low = text.lower()
        assert not [w for w in CAUSAL + EXPECT if w in low], text


def test_spans_reach_no_request_body_but_the_yield_fact_and_no_checked_number(panel, plants, day_results):
    """display is page only (writer.NOT_FOR_MODEL_TOP, numbers.PAGE_ONLY): a row with spans 2 and its strings changes
    nothing the brief is checked against, and no request body but one line: the code-written yield fact, which says
    "over 2 sessions" from the row's count (the planner, 2026-12-03; until then no body changed at all)."""
    pack = day_results[plants.chip_crash].data_pack()
    marked = json.loads(json.dumps(pack))
    for r in marked["display"]["glance"]["rows"]:
        if r["id"] == "DGS10":
            r.update(display.spans_fields(2, "no 10-year Treasury yield is stored for Nov 11"))
    plain = json.loads(json.dumps(pack))
    for r in plain["display"]["glance"]["rows"]:
        for k in industries.SPANS_KEYS:
            r.pop(k, None)
    said = facts.resolve("pack.macro.y10", marked).text
    before = facts.resolve("pack.macro.y10", plain).text
    assert said == before + " over 2 sessions"
    for explainers in (False, True):
        assert (json.dumps(writer.research_request(marked, explainers=explainers), sort_keys=True)
                == json.dumps(writer.research_request(plain, explainers=explainers), sort_keys=True))
        assert (json.dumps(writer.write_request(marked, explainers=explainers), sort_keys=True).replace(said, before)
                == json.dumps(writer.write_request(plain, explainers=explainers), sort_keys=True))
    assert numbers.pack_values(marked) == numbers.pack_values(plain)
    assert numbers.pack_names(marked) == numbers.pack_names(plain)


# ---------------------------------------------------------------- the board


def test_the_board_carries_the_strips_spans_and_its_strings(panel, plants):
    day = pd.Timestamp(plants.chip_crash)
    gap = panel.dates[panel.dates.get_loc(day) - 1]
    p = _without(panel, "DGS10", [gap]).asof(day)
    g = display.glance(p, p.returns(), day)
    row = next(r for r in g["rows"] if r["id"] == "DGS10")
    b = industries.board(p, day, "a" * 64, glance=g)
    for entry in (b["drivers_today"]["y10"], b["driver_moves"]["y10"]):
        assert {k: entry[k] for k in industries.SPANS_KEYS} == {k: row[k] for k in industries.SPANS_KEYS}
    assert b["drivers_today"]["oil"]["spans"] == 1 and "spans_reason" not in b["drivers_today"]["oil"]
    rebuilt = industries.board(p, day, "a" * 64)        # a pack from before display: the strip's code on the panel
    assert rebuilt["drivers_today"]["y10"]["spans"] == 2


# ---------------------------------------------------------------- the yardstick's history, for the run's log


def _bond_holidays(dates: pd.DatetimeIndex) -> list[pd.Timestamp]:
    """Columbus Day (the second Monday of October) and Veterans Day on a weekday: the bond market's full closes with
    stocks open, on the panel's sessions."""
    out = []
    for y in sorted(set(dates.year)):
        mondays = pd.date_range(f"{y}-10-01", f"{y}-10-14", freq="W-MON")
        vet = pd.Timestamp(f"{y}-11-11")
        out += [mondays[1]] + ([vet] if vet.weekday() < 5 else [])
    return [d for d in out if d in dates]


def test_the_multi_session_changes_in_each_yardstick_are_counted_on_a_bond_holiday_calendar(panel, plants):
    day = panel.dates[-1]
    holidays = _bond_holidays(panel.dates)
    assert len(holidays) > 10
    p = _without(_without(panel, "DGS10", holidays), "DGS2", holidays)
    got = display.multi_session_counts(p, day)
    # The changes a yardstick is measured against: every stored change before the day's own.
    idx = p.macro_series("DGS10").loc[:day].dropna().index
    changes = idx[1:-1]                                     # the date each change in the history is for
    after = {p.dates[p.dates.get_loc(h) + 1] for h in holidays if p.dates.get_loc(h) + 1 < len(p.dates)}
    for rid in ("DGS2", "DGS10", "2s10s"):
        z, pct = changes[-252:], changes[-2520:]
        want = (sum(d in after for d in z), len(z), sum(d in after for d in pct), len(pct))
        assert got[rid] == want and want[0] >= 1 and want[2] > want[0]
    assert got["VIX"][0] == got["VIX"][2] == 0
    line = display.multi_session_line(got)
    assert line.startswith("glance changes covering more than one session, in the z window and the percentile "
                           "window: DGS2 ") and f"DGS10 {got['DGS10'][0]}/252 and {got['DGS10'][2]}/" in line


def test_the_glance_rows_keys_are_pinned_with_spans_and_its_two_optional_strings(panel, plants):
    """The display schema, as the page reads it: `spans` on every row of display/2 from this unit on; the two strings
    only when it is over 1; `missing` and `context` as before. A row stored before has no `spans`: not recorded."""
    day = pd.Timestamp(plants.chip_crash)
    gap = panel.dates[panel.dates.get_loc(day) - 1]
    base = {"id", "name", "short", "kind", "level", "level_units", "change", "change_units", "z", "percentile",
            "n_history", "n_as_extreme", "history_since", "observed", "stale", "spans"}
    optional = {"missing", "context", "spans_reason", "spans_caveat"}
    for p in (panel, _without(panel, "DGS10", [gap])):
        for r in _glance(p, day).values():
            assert base <= set(r) <= base | optional
            assert ("spans_reason" in r) == ("spans_caveat" in r) == (r["spans"] is not None and r["spans"] > 1)
    assert display.VERSION == "display/2"
