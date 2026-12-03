"""Treasury yields that are not the day's own, or whose change covers more than one session.

The planner's rulings (2026-12-03): a yield fact names the day of its value when that is not the pack's day and pins
the change to that day ("that session", or "over N sessions" when it covers more), never to the pack's day; a change
over more than one session says so on the day too; the saved report's header carries the same; the curve is stated
only for a day both its legs were stored, named when it is not the pack's, and withheld when its legs are from
different days. An ordinary day is unchanged.
"""

import copy
import re
from dataclasses import replace

import numpy as np
import pandas as pd
import pytest

from mca import display
from mca.brief import facts, sample, writer

DAY = "2024-12-03"


def _pack(mg: dict, rows: list | None = None, curve: float | None = 0.38) -> dict:
    out = {"date": DAY, "macro_glance": mg, "features": {"curve_2s10s": curve}}
    if rows is not None:
        out["display"] = {"glance": {"rows": rows}}
    return out


def _mg(**kw) -> dict:
    base = {"y2": 5.5, "y2_change_bp": 0.0, "y2_as_of": DAY, "y10": 5.88, "y10_change_bp": -12.0, "y10_as_of": DAY,
            "y30": 6.37, "y30_change_bp": -3.0, "y30_as_of": DAY}
    return base | kw


def _row(rid: str, observed: str = DAY, spans: int = 1) -> dict:
    return {"id": rid, "observed": observed, "spans": spans}


def _text(name: str, pack: dict) -> str:
    return facts.resolve(name, pack).text


def _paths(name: str, pack: dict) -> list:
    return [x["path"] for x in facts.resolve(name, pack).facts]


# ---------------------------------------------------------------- the sentences


def test_an_ordinary_day_is_the_sentence_as_before_and_reads_nothing_more():
    p = _pack(_mg(), [_row("DGS2"), _row("DGS10")])
    assert _text("pack.macro.y10", p) == "the 10-year Treasury yield ended at 5.88%, down 12 bp"
    assert _text("pack.macro.y2", p) == "the 2-year Treasury yield ended at 5.50%, unchanged"
    assert _text("pack.macro.y30", p) == "the 30-year Treasury yield ended at 6.37%, down 3 bp"
    assert _text("pack.features.curve", p) == "the 10-year yield sits 0.38 percentage points above the 2-year"
    for k in ("y2", "y10", "y30"):
        assert _paths(f"pack.macro.{k}", p) == [f"pack.macro_glance.{k}", f"pack.macro_glance.{k}_change_bp"]
    # a pack stored without display or as-of dates: the same
    bare = {k: v for k, v in _mg().items() if not k.endswith("_as_of")}
    assert _text("pack.macro.y10", _pack(bare)) == "the 10-year Treasury yield ended at 5.88%, down 12 bp"
    # the curve's day is the 2-year's: a pack that does not date it states no curve (the hy_oas unit; no stored pack
    # holds y2 without y2_as_of)
    with pytest.raises(facts.RefError, match="the pack holds no date for the 2-year yield"):
        facts.resolve("pack.features.curve", _pack(bare))


def test_the_days_own_change_over_more_than_one_session_says_so():
    p = _pack(_mg(y30_spans=2), [_row("DGS2", spans=2), _row("DGS10", spans=2)])
    assert _text("pack.macro.y10", p) == "the 10-year Treasury yield ended at 5.88%, down 12 bp over 2 sessions"
    assert _text("pack.macro.y2", p) == "the 2-year Treasury yield ended at 5.50%, unchanged over 2 sessions"
    assert _text("pack.macro.y30", p) == "the 30-year Treasury yield ended at 6.37%, down 3 bp over 2 sessions"
    assert _paths("pack.macro.y10", p)[-1] == "pack.display.glance.DGS10.spans"
    assert _paths("pack.macro.y30", p)[-1] == "pack.macro_glance.y30_spans"
    # the curve is a level: no count
    assert _text("pack.features.curve", p) == "the 10-year yield sits 0.38 percentage points above the 2-year"


def test_a_stale_value_names_its_day_and_pins_the_change_to_it():
    on = "2024-12-02"
    mg = _mg(y2_as_of=on, y10_as_of=on, y30_as_of=on, y30_spans=1)
    p = _pack(mg, [_row("DGS2", on), _row("DGS10", on)])
    assert _text("pack.macro.y10", p) == ("the 10-year Treasury yield ended at 5.88% on December 2, 2024, down 12 bp "
                                          "that session")
    assert _text("pack.macro.y2", p) == ("the 2-year Treasury yield ended at 5.50% on December 2, 2024, unchanged "
                                         "that session")
    assert _text("pack.macro.y30", p) == ("the 30-year Treasury yield ended at 6.37% on December 2, 2024, down 3 bp "
                                          "that session")
    # "that session" has its source, like the count: the row observed on the value's day, and the date
    assert _paths("pack.macro.y10", p)[2:] == ["pack.display.glance.DGS10.spans", "pack.macro_glance.y10_as_of"]
    assert _text("pack.features.curve", p) == ("the 10-year yield sat 0.38 percentage points above the 2-year on "
                                               "December 2, 2024")
    # the named day's spread is its two stored yields', never features' (the last equity session's, carried)
    assert _paths("pack.features.curve", p) == ["pack.macro_glance.y10", "pack.macro_glance.y2",
                                                "pack.macro_glance.y10_as_of"]
    assert _text("pack.features.curve", _pack(mg, curve=9.0)) == _text("pack.features.curve", p)
    assert _text("pack.features.curve", _pack(mg | {"y10": 5.5})) == ("the 10-year yield sat level with the 2-year on "
                                                                      "December 2, 2024")
    assert _text("pack.features.curve", _pack(mg | {"y10": 5.3})) == ("the 10-year yield sat 0.20 percentage points "
                                                                      "below the 2-year on December 2, 2024")
    # features' curve is a presence gate only, named as one: the days it is stated are as before, not once features
    # no longer carry the legs
    assert facts.resolve("pack.features.curve", p).gates == ["pack.features.curve_2s10s"]
    with pytest.raises(facts.RefError, match="features.curve_2s10s is missing"):
        facts.resolve("pack.features.curve", _pack(mg, curve=None))


def test_a_stale_value_over_more_than_one_session_says_over_n_never_that_session():
    on = "2024-12-02"
    p = _pack(_mg(y10_as_of=on, y30_as_of=on, y30_spans=2), [_row("DGS2"), _row("DGS10", on, 2)])
    assert _text("pack.macro.y10", p) == ("the 10-year Treasury yield ended at 5.88% on December 2, 2024, down 12 bp "
                                          "over 2 sessions")
    assert _text("pack.macro.y30", p) == ("the 30-year Treasury yield ended at 6.37% on December 2, 2024, down 3 bp "
                                          "over 2 sessions")


def test_a_stale_value_whose_count_the_pack_does_not_hold_claims_no_session():
    """A pack stored before the count existed: no display row on the value's day, no y30_spans."""
    on = "2024-12-02"
    mg = _mg(y10_as_of=on, y30_as_of=on, y30_change_bp=0.0)
    for p in (_pack(mg), _pack(mg, [_row("DGS10")])):   # no display; a row observed on another day
        assert _text("pack.macro.y10", p) == ("the 10-year Treasury yield ended at 5.88% on December 2, 2024, down "
                                              "12 bp from the previous stored value")
        assert _text("pack.macro.y30", p) == ("the 30-year Treasury yield ended at 6.37% on December 2, 2024, "
                                              "unchanged from the previous stored value")


def test_a_curve_whose_legs_are_from_different_days_is_withheld():
    p = _pack(_mg(y10_as_of="2024-12-02"))
    with pytest.raises(facts.RefError, match="the 2-year and 10-year yields are last stored on different dates"):
        facts.resolve("pack.features.curve", p)
    assert "pack.features.curve" not in {f.name for f in facts.available(p)}
    assert "pack.macro.y10" in {f.name for f in facts.available(p)}


def test_the_helpers():
    p = _pack(_mg(y30_spans=3), [_row("DGS10", spans=2)])
    assert display.yield_count(p, "y30") == (p, "pack", "macro_glance.y30_spans")
    assert display.raw_count(display.yield_count(p, "y30")) == 3
    assert display.raw_count(display.yield_count(p, "y10")) == 2
    assert display.yield_count(p, "y2") is None and display.raw_count(None) is None
    assert display.short_day("2024-12-02") == "Dec 2"
    # glance_row is dated_row on the pack's day with more than one session
    assert display.glance_row(p, "DGS10") is not None
    assert display.glance_row(_pack(_mg(), [_row("DGS10")]), "DGS10") is None
    assert display.dated_row(_pack(_mg(), [_row("DGS10") | {"spans": True}]), "DGS10") is None


# ---------------------------------------------------------------- on the synthetic market


def _planted(panel, plants, *, nan_day=(), nan_prev=(), shift=True):
    """The latest fixture day with DGS10 12 bp and DGS30 3 bp down on the session before (against the session before
    that), and the given series not stored on the day and/or the session before."""
    from mca.pipeline import run_day

    day = pd.Timestamp(max(str(pd.Timestamp(d).date()) for d in sample.fixture_days(plants)))
    i = panel.dates.get_loc(day)
    prev, prev2 = panel.dates[i - 1], panel.dates[i - 2]
    macro = panel.macro.copy()
    if shift:
        macro.loc[prev, "DGS10"] = macro.at[prev2, "DGS10"] - 0.12
        macro.loc[prev, "DGS30"] = macro.at[prev2, "DGS30"] - 0.03
    for s in nan_day:
        macro.loc[day, s] = np.nan
    for s in nan_prev:
        macro.loc[prev, s] = np.nan
    return run_day(replace(panel, macro=macro), day)


def _header(res) -> str:
    from mca.report import render as report

    return next(line for line in report(res).splitlines() if " | 10y " in line)


def _validated(pack: dict, names: list[str]) -> dict:
    draft = sample.sample_draft(pack)
    draft["summary"] = " ".join(f"{{{{fact:{n}}}}}." for n in names) + " " + draft["summary"]
    return sample._brief(draft, pack)


def test_the_planted_stale_day(panel, plants):
    res = _planted(panel, plants, nan_day=("DGS2", "DGS10", "DGS30"))
    pack = res.data_pack()
    names = ["pack.macro.y2", "pack.macro.y10", "pack.macro.y30", "pack.features.curve"]
    assert [_text(n, pack) for n in names] == [
        "the 2-year Treasury yield ended at 5.50% on December 2, 2024, unchanged that session",
        "the 10-year Treasury yield ended at 5.88% on December 2, 2024, down 12 bp that session",
        "the 30-year Treasury yield ended at 6.37% on December 2, 2024, down 3 bp that session",
        "the 10-year yield sat 0.38 percentage points above the 2-year on December 2, 2024"]
    assert pack["macro_glance"]["y30_spans"] == 1
    assert _header(res).endswith("| 2y 5.50% (+0 bp on Dec 2) | 10y 5.88% (-12 bp on Dec 2) | 30y 6.37% (-3 bp on Dec 2)")
    b = _validated(pack, names)
    assert b["validator"]["errors"] == [] and b["validator"]["ok"] is True
    assert "The 10-year Treasury yield ended at 5.88% on December 2, 2024, down 12 bp that session." in b["text_final"]


def test_the_planted_stale_day_over_two_sessions(panel, plants):
    """Not stored on the day nor two sessions back: the value is the session before's, its change covers 2."""
    from mca.pipeline import run_day

    day = pd.Timestamp(max(str(pd.Timestamp(d).date()) for d in sample.fixture_days(plants)))
    i = panel.dates.get_loc(day)
    macro = panel.macro.copy()
    for d in (panel.dates[i], panel.dates[i - 2]):
        macro.loc[d, ["DGS2", "DGS10", "DGS30"]] = np.nan
    res = run_day(replace(panel, macro=macro), day)
    pack = res.data_pack()
    assert pack["macro_glance"]["y30_spans"] == 2
    for k in ("y2", "y10", "y30"):
        assert _text(f"pack.macro.{k}", pack).endswith(" on December 2, 2024, unchanged over 2 sessions")
    assert " | 10y 6.00% (+0 bp over 2 sessions on Dec 2) | " in _header(res)


def test_the_planted_gap_day(panel, plants):
    """Not stored the session before, and the day's DGS10 12 bp below two sessions back: the day's own change over 2."""
    from mca.pipeline import run_day

    day = pd.Timestamp(max(str(pd.Timestamp(d).date()) for d in sample.fixture_days(plants)))
    i = panel.dates.get_loc(day)
    macro = panel.macro.copy()
    macro.loc[day, "DGS10"] = macro.at[panel.dates[i - 2], "DGS10"] - 0.12
    macro.loc[panel.dates[i - 1], ["DGS2", "DGS10", "DGS30"]] = np.nan
    res = run_day(replace(panel, macro=macro), day)
    pack = res.data_pack()
    names = ["pack.macro.y2", "pack.macro.y10", "pack.macro.y30", "pack.features.curve"]
    assert [_text(n, pack) for n in names] == [
        "the 2-year Treasury yield ended at 5.50%, unchanged over 2 sessions",
        "the 10-year Treasury yield ended at 5.88%, down 12 bp over 2 sessions",
        "the 30-year Treasury yield ended at 6.40%, unchanged over 2 sessions",
        "the 10-year yield sits 0.38 percentage points above the 2-year"]
    assert pack["macro_glance"]["y30_spans"] == 2
    assert " | 10y 5.88% (-12 bp over 2 sessions) | " in _header(res)
    b = _validated(pack, names)
    assert b["validator"]["errors"] == [] and b["validator"]["ok"] is True


def test_the_planted_mixed_day_withholds_the_curve(panel, plants):
    res = _planted(panel, plants, nan_day=("DGS10",))
    pack = res.data_pack()
    with pytest.raises(facts.RefError, match="last stored on different dates"):
        facts.resolve("pack.features.curve", pack)
    assert "pack.features.curve" not in writer.facts_text(pack) and "-year yield s" not in writer.facts_text(pack)
    assert _text("pack.macro.y2", pack) == "the 2-year Treasury yield ended at 5.50%, unchanged"
    assert "y30_spans" not in pack["macro_glance"]
    b = _validated(pack, ["pack.macro.y10"])
    assert b["validator"]["errors"] == []
    bad = _validated(pack, ["pack.features.curve"])
    assert bad["validator"]["ok"] is False


def test_a_curve_stored_on_a_day_stocks_were_closed_is_that_days_spread(panel, plants):
    """Both legs stored on a Saturday (standing in for Good Friday) and not on the session after: features drop the
    Saturday and carry the Friday's spread; the sentence names the Saturday and states the Saturday's spread, from
    the two stored yields (the reviewer, 2026-12-03)."""
    from mca.pipeline import run_day

    day = pd.Timestamp(max(str(pd.Timestamp(d).date()) for d in sample.fixture_days(plants)))
    i = panel.dates.get_loc(day)
    sat, mon = pd.Timestamp("2024-11-30"), panel.dates[i - 1]
    assert sat not in panel.dates and mon == pd.Timestamp("2024-12-02")
    macro = panel.macro.copy()
    macro.loc[sat] = macro.loc[panel.dates[i - 2]]
    macro.loc[sat, ["DGS2", "DGS10"]] = [5.0, 5.2]
    macro = macro.sort_index()
    macro.loc[[mon, day], ["DGS2", "DGS10", "DGS30"]] = np.nan
    pack = run_day(replace(panel, macro=macro), day).data_pack()
    fri = panel.dates[i - 2]
    assert pack["features"]["curve_2s10s"] == pytest.approx(macro.at[fri, "DGS10"] - macro.at[fri, "DGS2"])
    assert round(pack["features"]["curve_2s10s"], 2) != 0.2
    assert pack["macro_glance"]["y2_as_of"] == pack["macro_glance"]["y10_as_of"] == "2024-11-30"
    assert _text("pack.features.curve", pack) == ("the 10-year yield sat 0.20 percentage points above the 2-year on "
                                                  "November 30, 2024")
    b = _validated(pack, ["pack.features.curve"])
    assert b["validator"]["errors"] == []


def test_no_existing_fixture_day_has_a_dated_or_counted_yield(day_results):
    for res in day_results.values():
        pack = res.data_pack()
        assert not {k for k in pack["macro_glance"] if k.endswith("_spans")}
        lines = [x for x in writer.facts_text(pack).splitlines() if "yield" in x]
        assert lines and not [x for x in lines if re.search(r"sessions?\b| on [A-Z][a-z]+ \d|previous stored", x)]
        assert not re.search(r"bp (over|on) ", _header(res))


def test_the_stale_missing_fixture_dates_its_ten_year_and_withholds_the_curve():
    """web/fixtures/briefs-glance-stale-missing.json (DGS10 not stored on the day): the planted stale case on file."""
    import json
    from pathlib import Path

    f = Path(__file__).resolve().parents[2] / "web" / "fixtures" / "briefs-glance-stale-missing.json"
    if not f.exists():
        pytest.skip("no web/ on this branch")
    row = json.loads(f.read_text())["briefs"][0]
    pack = row["data_pack"]
    on = pack["macro_glance"]["y10_as_of"]
    assert on < pack["date"]
    assert re.fullmatch(r"the 10-year Treasury yield ended at \d+\.\d\d% on [A-Z][a-z]+ \d+, \d{4}, "
                        r"(up|down) \d+ bp that session|.*unchanged that session", _text("pack.macro.y10", pack))
    with pytest.raises(facts.RefError, match="different dates"):
        facts.resolve("pack.features.curve", copy.deepcopy(pack))
    assert f" on {display.short_day(on)}) | " in row["text_plain"]


def test_a_stale_pack_differs_from_its_same_day_twin_only_in_the_yield_and_curve_facts():
    """The stale fixture pack against itself with every yield dated on the pack's day: the research bodies are the
    same; the write bodies differ only in the pack's as-of dates and, in facts_text, only on the yield and curve
    lines (the planner, 2026-12-03: bodies change on every stale-yield day, there and nowhere else)."""
    import json
    from pathlib import Path

    f = Path(__file__).resolve().parents[2] / "web" / "fixtures" / "briefs-glance-stale-missing.json"
    if not f.exists():
        pytest.skip("no web/ on this branch")
    pack = json.loads(f.read_text())["briefs"][0]["data_pack"]
    twin = copy.deepcopy(pack)
    for k in [k for k in twin["macro_glance"] if k.endswith("_as_of")]:
        twin["macro_glance"][k] = twin["date"]
    a, b = writer.facts_text(pack).splitlines(), writer.facts_text(twin).splitlines()
    changed = {x.split("}}")[0] for x in set(a) ^ set(b)}
    assert changed and changed <= {"- {{fact:pack.macro.y2", "- {{fact:pack.macro.y10", "- {{fact:pack.macro.y30",
                                   "- {{fact:pack.features.curve"}
    for ex in (False, True):
        assert writer.research_request(pack, explainers=ex) == writer.research_request(twin, explainers=ex)
        pa, pb = writer.write_request(pack, explainers=ex), writer.write_request(twin, explainers=ex)
        ta, tb = pa["messages"][0]["content"], pb["messages"][0]["content"]
        assert [x["text"] for x in ta[1:]] == [writer.facts_text(pack)] + [x["text"] for x in tb[2:]]
        assert re.sub(r'"y\d+_as_of":"[^"]+"', "", ta[0]["text"]) == re.sub(r'"y\d+_as_of":"[^"]+"', "", tb[0]["text"])
        assert {k: v for k, v in pa.items() if k != "messages"} == {k: v for k, v in pb.items() if k != "messages"}


def test_a_curve_from_t10y2y_is_withheld():
    """No DGS2 stored at all: features take the curve from FRED's T10Y2Y, whose day the pack does not hold; the
    curve is not stated (the planner, 2026-12-03, with the hy_oas unit; the yields unit left the sentence as it was)."""
    for y10_on in ("2024-12-02", DAY):
        mg = {k: v for k, v in _mg(y10_as_of=y10_on).items() if not k.startswith("y2")}
        with pytest.raises(facts.RefError, match="the curve is taken from FRED's 2s10s series, whose date the pack "
                                                 "does not hold"):
            facts.resolve("pack.features.curve", _pack(mg))
        assert "pack.features.curve" not in {f.name for f in facts.available(_pack(mg))}


def test_the_y30_count_adds_nothing_the_brief_is_checked_against():
    """macro_glance.y30_spans (present only when more than 1 or stale) is a count for code's sentence, not a value
    the writer may type: pack_values and pack_names are the same with and without it (the reviewer)."""
    from mca.brief import numbers

    plain = _pack(_mg(), [_row("DGS2"), _row("DGS10")])
    for n in (1, 2, 7):
        counted = copy.deepcopy(plain)
        counted["macro_glance"]["y30_spans"] = n
        assert numbers.pack_values(counted) == numbers.pack_values(plain)
        assert numbers.pack_names(counted) == numbers.pack_names(plain)


# ---------------------------------------------------------------- one read for a dated value (the planner, 2026-12-03)


def test_on_a_same_day_pack_features_curve_is_the_two_stored_yields(day_results):
    """The same-day sentence still states features.curve_2s10s: both legs were observed on the pack's date, an
    equity session, so the reindex to sessions cannot drop them; it equals macro_glance's 10-year less its 2-year to
    the printed precision."""
    for res in day_results.values():
        pack = res.data_pack()
        mg = pack["macro_glance"]
        assert mg["y2_as_of"] == mg["y10_as_of"] == pack["date"]
        assert f"{pack['features']['curve_2s10s']:.2f}" == f"{mg['y10'] - mg['y2']:.2f}"
        assert _paths("pack.features.curve", pack) == ["pack.features.curve_2s10s"]


def _dated_packs(panel, plants, day_results):
    """Every pack at hand where a fact may carry a date: the fixture days, planted stale, gap, mixed and closed-day
    yields, and every web fixture's pack."""
    import json
    from pathlib import Path

    from mca.pipeline import run_day

    out = [r.data_pack() for r in day_results.values()]
    for kw in ({"nan_day": ("DGS2", "DGS10", "DGS30")}, {"nan_day": ("DGS10",)}, {"nan_prev": ("DGS10",)}):
        out.append(_planted(panel, plants, **kw).data_pack())
    day = pd.Timestamp(max(str(pd.Timestamp(d).date()) for d in sample.fixture_days(plants)))
    i = panel.dates.get_loc(day)
    macro = panel.macro.copy()
    macro.loc[pd.Timestamp("2024-11-30")] = macro.loc[panel.dates[i - 2]]
    macro = macro.sort_index()
    macro.loc[[panel.dates[i - 1], day], ["DGS2", "DGS10", "DGS30"]] = np.nan
    out.append(run_day(replace(panel, macro=macro), day).data_pack())
    fx = Path(__file__).resolve().parents[2] / "web" / "fixtures"
    for f in sorted(fx.glob("*.json")) if fx.exists() else []:
        for row in (json.loads(f.read_text()).get("briefs") or []) if f.read_text().lstrip().startswith("{") else []:
            if isinstance(row, dict) and isinstance(row.get("data_pack"), dict):
                out.append(row["data_pack"])
    return out


# Facts allowed a presence gate (Reader.gate: checked, never stated), by name: the dated curve keeps the days it is
# stated by features carrying both legs (the planner, 2026-12-03). Any other gate fails the walk below.
GATES = {"pack.features.curve": ["pack.features.curve_2s10s"]}


def test_no_fact_pairs_a_stored_date_with_a_value_from_elsewhere(panel, plants, day_results):
    """A fact that reads a date from an *_as_of or observed key states only values from macro_glance, the same
    place as the date (and counts, which are not values said): never a features.* value, which is reindexed to
    equity sessions and carried forward, so its day is not the date's. A presence gate is allowed only to the facts
    GATES names, with exactly the paths it names."""
    dated, gated = set(), set()
    for pack in _dated_packs(panel, plants, day_results):
        for f in facts.available(pack):
            got = facts.resolve(f.name, pack)
            if got.gates:
                assert got.gates == GATES.get(f.name), (f.name, got.gates)
                gated.add(f.name)
            read = got.facts
            if not any(re.search(r"(_as_of|\.observed)$", x["path"]) for x in read):
                continue
            dated.add(f.name)
            said = [x["path"] for x in read if x["format"] not in ("date", "int")]
            assert said and all(p.startswith("pack.macro_glance.") for p in said), (f.name, said)
    assert {"pack.macro.y2", "pack.macro.y10", "pack.macro.y30", "pack.features.curve"} <= dated
    assert gated == set(GATES)
