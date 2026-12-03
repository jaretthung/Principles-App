"""The high-yield spread with its day.

The planner's ruling (2026-12-03, option B): macro_glance carries hy_oas_as_of whenever a value is stored and hy_oas
while features would still carry it (at most 3 equity sessions after its day); the fact reads both from there. The
day's own level is the sentence as before; an earlier day's level names that day; a level no longer carried, or a
pack that does not date it, states nothing. The curve from FRED's T10Y2Y, whose day the pack does not hold, is
withheld too. Research requests are unchanged; write requests gain the two keys.
"""

import copy
import json
import re
from dataclasses import replace

import numpy as np
import pandas as pd
import pytest

from mca import display
from mca.brief import facts, numbers, sample, writer
from mca.pipeline import HY_CARRY
from mca.stats import features

DAY = "2024-12-03"


def _pack(**mg) -> dict:
    return {"date": DAY, "macro_glance": mg, "features": {"hy_oas": 9.99}}


def _text(pack: dict) -> str:
    return facts.resolve("pack.features.hy_oas", pack).text


def _withheld(pack: dict, reason: str) -> None:
    with pytest.raises(facts.RefError, match=rf"fact pack.features.hy_oas does not exist today: {re.escape(reason)}$"):
        facts.resolve("pack.features.hy_oas", pack)
    assert "pack.features.hy_oas" not in {f.name for f in facts.available(pack)}


# ---------------------------------------------------------------- the sentences


def test_the_days_own_level_is_the_sentence_as_before_read_from_macro_glance():
    p = _pack(hy_oas=3.773, hy_oas_as_of=DAY)
    assert _text(p) == "high-yield bond spreads stand at 377 bp"
    # features.hy_oas (9.99 here) is not read: one place for the level and its day
    assert [x["path"] for x in facts.resolve("pack.features.hy_oas", p).facts] == ["pack.macro_glance.hy_oas"]


def test_an_earlier_days_level_names_the_day():
    p = _pack(hy_oas=3.773, hy_oas_as_of="2024-11-29")
    assert _text(p) == "high-yield bond spreads stood at 377 bp on November 29, 2024"
    assert [x["path"] for x in facts.resolve("pack.features.hy_oas", p).facts] == [
        "pack.macro_glance.hy_oas", "pack.macro_glance.hy_oas_as_of"]


def test_a_level_no_longer_carried_is_withheld_naming_its_day():
    _withheld(_pack(hy_oas_as_of="2024-11-26"),
              "the high-yield spread was last stored on November 26, 2024, more than 3 sessions before the day")


def test_a_pack_that_does_not_date_the_level_states_nothing():
    # every pack stored before this unit: features.hy_oas, no date; never the undated sentence
    _withheld({"date": DAY, "macro_glance": {"y10": 4.0}, "features": {"hy_oas": 3.773}},
              "the pack holds no date for the high-yield spread")
    _withheld({"date": DAY, "features": {"hy_oas": 3.773}}, "the pack holds no date for the high-yield spread")
    _withheld(_pack(hy_oas=3.773), "the pack holds no date for the high-yield spread")


# ---------------------------------------------------------------- on the synthetic market


def _day(plants) -> pd.Timestamp:
    return pd.Timestamp(max(str(pd.Timestamp(d).date()) for d in sample.fixture_days(plants)))


def _run(panel, day, macro):
    from mca.pipeline import run_day

    return run_day(replace(panel, macro=macro), day)


def _validated(pack: dict, names: list[str]) -> dict:
    draft = sample.sample_draft(pack)
    draft["summary"] = " ".join(f"{{{{fact:{n}}}}}." for n in names) + " " + draft["summary"]
    return sample._brief(draft, pack)


def test_on_session_days_the_level_is_present_when_features_carry_it(panel, plants):
    """For a value stored on an equity session, 0 to 5 sessions old: hy_oas is in the pack exactly when it is at
    most HY_CARRY sessions old, which here is also when features.hy_oas is a number (the next test: not always)."""
    day = _day(plants)
    i = panel.dates.get_loc(day)
    assert HY_CARRY == 3
    for gap in range(0, 6):
        macro = panel.macro.copy()
        for k in range(gap):
            macro.loc[panel.dates[i - k], display.CREDIT_CONTEXT] = np.nan
        res = _run(panel, day, macro)
        mg, f = res.data_pack()["macro_glance"], features.compute(replace(panel, macro=macro)).loc[day]
        assert mg["hy_oas_as_of"] == str(panel.dates[i - gap].date())
        assert ("hy_oas" in mg) == bool(np.isfinite(f["hy_oas"])) == (gap <= HY_CARRY), gap
        if "hy_oas" in mg:
            assert mg["hy_oas"] == f["hy_oas"] == macro.at[panel.dates[i - gap], display.CREDIT_CONTEXT]


def test_a_closed_day_level_is_stated_where_features_carry_none(panel, plants):
    """The reviewer's probe: Thursday and Friday not stored, Saturday stored, Monday and Tuesday not. features drop
    Saturday (not a session) and carry Wednesday's level only to Monday, so on Tuesday they hold none; the pack holds
    Saturday's level, 2 sessions old, and the fact states it, true and dated."""
    day = _day(plants)
    sat = pd.Timestamp("2024-11-30")
    macro = panel.macro.copy()
    macro.loc[sat, display.CREDIT_CONTEXT] = 5.556
    macro = macro.sort_index()
    for d in ("2024-11-28", "2024-11-29", "2024-12-02", "2024-12-03"):
        macro.loc[pd.Timestamp(d), display.CREDIT_CONTEXT] = np.nan
    pack = _run(panel, day, macro).data_pack()
    assert pack["features"]["hy_oas"] is None
    assert pack["macro_glance"]["hy_oas"] == 5.556 and pack["macro_glance"]["hy_oas_as_of"] == "2024-11-30"
    assert _text(pack) == "high-yield bond spreads stood at 556 bp on November 30, 2024"


def test_the_planted_stale_day(panel, plants):
    day = _day(plants)
    macro = panel.macro.copy()
    macro.loc[day, display.CREDIT_CONTEXT] = np.nan
    pack = _run(panel, day, macro).data_pack()
    on = panel.dates[panel.dates.get_loc(day) - 1]
    lvl = macro.at[on, display.CREDIT_CONTEXT]
    assert pack["macro_glance"]["hy_oas_as_of"] == str(on.date())
    assert _text(pack) == f"high-yield bond spreads stood at {lvl * 100:,.0f} bp on December 2, 2024"
    b = _validated(pack, ["pack.features.hy_oas"])
    assert b["validator"]["errors"] == [] and b["validator"]["ok"] is True
    assert f"High-yield bond spreads stood at {lvl * 100:,.0f} bp on December 2, 2024." in b["text_final"]


def test_the_planted_day_more_than_three_sessions_on(panel, plants):
    day = _day(plants)
    i = panel.dates.get_loc(day)
    macro = panel.macro.copy()
    macro.loc[panel.dates[i - 3]:day, display.CREDIT_CONTEXT] = np.nan
    pack = _run(panel, day, macro).data_pack()
    assert "hy_oas" not in pack["macro_glance"]
    _withheld(pack, "the high-yield spread was last stored on November 27, 2024, more than 3 sessions before the day")
    assert "pack.features.hy_oas" not in writer.facts_text(pack)
    bad = _validated(pack, ["pack.features.hy_oas"])
    assert bad["validator"]["ok"] is False


def test_a_level_stored_on_a_day_stocks_were_closed_is_that_days_level_and_date(panel, plants):
    """A bond-market day that is not an equity session (Saturday November 30 stands in for one, as Good Friday):
    features reindex to equity sessions and drop it, carrying November 29's level undated; the pack now holds the
    stored day's level with its date, and counts the 3 sessions after it."""
    day = _day(plants)
    sat = pd.Timestamp("2024-11-30")
    assert sat not in panel.dates
    macro = panel.macro.copy()
    macro.loc[sat, display.CREDIT_CONTEXT] = 4.111
    macro = macro.sort_index()
    macro.loc[pd.Timestamp("2024-12-02"):day, display.CREDIT_CONTEXT] = np.nan
    pack = _run(panel, day, macro).data_pack()
    assert pack["features"]["hy_oas"] == macro.at[pd.Timestamp("2024-11-29"), display.CREDIT_CONTEXT]
    assert pack["macro_glance"]["hy_oas"] == 4.111 and pack["macro_glance"]["hy_oas_as_of"] == "2024-11-30"
    assert _text(pack) == "high-yield bond spreads stood at 411 bp on November 30, 2024"


def test_the_curve_from_t10y2y_is_withheld_on_the_market(panel, plants):
    day = _day(plants)
    macro = panel.macro.assign(T10Y2Y=panel.macro["DGS10"] - panel.macro["DGS2"]).drop(columns=["DGS2"])
    pack = _run(panel, day, macro).data_pack()
    assert "y2" not in pack["macro_glance"] and pack["features"]["curve_2s10s"] is not None
    with pytest.raises(facts.RefError, match="the curve is taken from FRED's 2s10s series, whose date the pack does "
                                             "not hold"):
        facts.resolve("pack.features.curve", pack)
    assert "{{fact:pack.features.curve}}" not in writer.facts_text(pack)


def test_a_dated_spread_states_only_the_level_read_with_its_date(panel, plants):
    """The planner's guard (test_yield_spans) for the spread: on stale and closed-day packs, the fact that reads
    hy_oas_as_of states only macro_glance's level, never features.hy_oas."""
    day = _day(plants)
    macro = panel.macro.copy()
    macro.loc[day, display.CREDIT_CONTEXT] = np.nan
    closed = panel.macro.copy()
    closed.loc[pd.Timestamp("2024-11-30"), display.CREDIT_CONTEXT] = 4.111
    closed = closed.sort_index()
    closed.loc[pd.Timestamp("2024-12-02"):day, display.CREDIT_CONTEXT] = np.nan
    for m in (macro, closed):
        read = facts.resolve("pack.features.hy_oas", _run(panel, day, m).data_pack()).facts
        assert [x["path"] for x in read if x["format"] not in ("date", "int")] == ["pack.macro_glance.hy_oas"]
        assert read[-1]["path"] == "pack.macro_glance.hy_oas_as_of"


# ---------------------------------------------------------------- what reaches a request, and what is checked


def test_the_macro_glance_keys(day_results):
    """The keys macro_glance can hold: hy_oas and hy_oas_as_of optional and additive, beside the rest."""
    fixed = {"vix", "vix_change", "y2", "y2_change_bp", "y2_as_of", "y10", "y10_change_bp", "y10_as_of",
             "y30", "y30_change_bp", "y30_as_of"}
    optional = {"y30_spans", "hy_oas", "hy_oas_as_of", "curve_source", "curve_note"}
    for res in day_results.values():
        keys = set(res.data_pack()["macro_glance"])
        assert fixed <= keys <= fixed | optional
        assert {"hy_oas", "hy_oas_as_of"} <= keys


def test_on_an_ordinary_day_only_the_write_requests_pack_json_changes(day_results):
    """Against the same pack without the two keys: research bodies identical; the write body's pack JSON differs by
    the two keys only, and its facts_text only by the spread's line, which here is the sentence the parent tree wrote
    from features.hy_oas (the tree-to-tree body diff is in the review note). The keys add no name the brief is checked
    against."""
    for res in day_results.values():
        pack = res.data_pack()
        before = copy.deepcopy(pack)
        for k in ("hy_oas", "hy_oas_as_of"):
            before["macro_glance"].pop(k)
        line = ("- {{fact:pack.features.hy_oas}}: high-yield bond spreads stand at "
                f"{pack['features']['hy_oas'] * 100:,.0f} bp")
        assert line in writer.facts_text(pack).splitlines()
        assert [x for x in writer.facts_text(pack).splitlines() if x != line] == writer.facts_text(before).splitlines()
        for ex in (False, True):
            assert writer.research_request(pack, explainers=ex) == writer.research_request(before, explainers=ex)
            a, b = writer.write_request(pack, explainers=ex), writer.write_request(before, explainers=ex)
            ta, tb = a["messages"][0]["content"], b["messages"][0]["content"]
            assert ta[1]["text"] == writer.facts_text(pack) and tb[1]["text"] == writer.facts_text(before)
            assert [x["text"] for x in ta[2:]] == [x["text"] for x in tb[2:]]
            head_a, pa = ta[0]["text"].split("\n", 1)
            head_b, pb = tb[0]["text"].split("\n", 1)
            pa, pb = json.loads(pa), json.loads(pb)
            assert head_a == head_b
            assert pa["macro_glance"].pop("hy_oas_as_of") == pack["date"]
            assert pa["macro_glance"].pop("hy_oas") == pack["features"]["hy_oas"]
            assert pa == pb
            assert {k: v for k, v in a.items() if k != "messages"} == {k: v for k, v in b.items() if k != "messages"}
        assert numbers.pack_names(pack) == numbers.pack_names(before)
