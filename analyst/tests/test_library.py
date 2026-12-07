"""The standard principles library (mca/library.py, library.toml; analyst/schema/library_and_sectors.md)."""

import json
from dataclasses import replace

import numpy as np
import pandas as pd
import pytest

from mca import library
from mca.library_sample import (
    SAMPLE_ADDED,
    sample_entries,
    sample_first_prints,
    sample_panel,
)
from mca.stats import history_test


@pytest.fixture(scope="module")
def world():
    p = sample_panel()
    return p, sample_first_prints(p), sample_entries()


def entry(entries, eid):
    return next(e for e in entries if e["id"] == eid)


# ---------------------------------------------------------------- the file


def test_the_shipped_file_loads():
    entries = library.load()
    assert len(library.current(entries)) == 25
    assert all(e["fails_when"].strip() for e in entries if e["kind"] == "forward")


def test_every_principle_on_a_release_surprise_says_it_is_not_a_consensus():
    """The page shows the entry's note as the visible caveat on a surprise principle: the stand-in is never a
    consensus (the reviewer, via the planner, 2026-12-03). Every version, current or superseded, whose conditions read
    a surprise: series carries it."""
    on_surprise = [e for e in library.load() if (e.get("test_spec") or {}).get("conditions")
                   and any(c["series"].startswith("surprise:") for c in e["test_spec"]["conditions"])]
    assert len(on_surprise) >= 6
    assert all("not a consensus" in (e.get("note") or "") for e in on_surprise), [
        e["id"] for e in on_surprise if "not a consensus" not in (e.get("note") or "")]


@pytest.mark.parametrize("change, msg", [
    (lambda e: e.pop("fails_when"), "needs fails_when"),
    (lambda e: e.update(steps=[{"text": "x", "instrument": "", "sign": 0}]), "not both"),
    (lambda e: e.update(chain="NOPE"), "unknown chain"),
    (lambda e: e.update(kind="guess"), "kind must be"),
    (lambda e: e.update(theme="growth"), "theme must be"),
    (lambda e: e.pop("theme"), "theme must be"),
    (lambda e: e.update(regimes=["growth"]), "regimes must be"),
    (lambda e: e.update(note="see PCOPPUSDM"), "licence"),
    (lambda e: e["test_spec"].update(window_from="prior_close",
                                     conditions=[{"series": "return:SPY", "op": ">", "value": 0}]),
     "prior_close needs"),
])
def test_bad_entries_refuse_the_file(tmp_path, change, msg):
    import tomllib

    raw = tomllib.loads(library.PATH.read_text())
    e = raw["principle"][0]
    change(e)
    path = tmp_path / "library.toml"
    path.write_text(_toml(raw))
    with pytest.raises(library.LibraryError, match=msg):
        library.load(path)


def test_a_duplicate_version_refuses_the_file(tmp_path):
    import tomllib

    raw = tomllib.loads(library.PATH.read_text())
    raw["principle"].append(dict(raw["principle"][0]))
    path = tmp_path / "library.toml"
    path.write_text(_toml(raw))
    with pytest.raises(library.LibraryError, match="duplicate"):
        library.load(path)


def test_a_method_only_version_is_accepted(tmp_path):
    """A change to the method by which the history is computed is a new version: a copy with only `version` changed
    (the planner, 2026-12-05, P2v)."""
    import tomllib

    raw = tomllib.loads(library.PATH.read_text())
    raw["principle"].append(dict(raw["principle"][0], version=2))
    path = tmp_path / "library.toml"
    path.write_text(_toml(raw))
    entries = library.load(path)
    assert [e["version"] for e in entries if e["id"] == raw["principle"][0]["id"]] == [1, 2]


def test_a_method_only_version_with_a_new_added_refuses_the_file(tmp_path):
    import datetime as dt
    import tomllib

    raw = tomllib.loads(library.PATH.read_text())
    e = raw["principle"][0]
    raw["principle"].append(dict(e, version=2, added=e["added"] + dt.timedelta(days=1)))
    path = tmp_path / "library.toml"
    path.write_text(_toml(raw))
    with pytest.raises(library.LibraryError, match=f"{e['id']} v2: it changes nothing that defines the claim or its "
                                                   r"test .* keeps v1's added"):
        library.load(path)


def _v2(tmp_path, eid, **change):
    """The shipped file plus a v2 of `eid` with `change` applied (a callable value is applied to v1's)."""
    import tomllib

    raw = tomllib.loads(library.PATH.read_text())
    e = next(x for x in raw["principle"] if x["id"] == eid)
    raw["principle"].append(dict(e, version=2, **{k: v(e) if callable(v) else v for k, v in change.items()}))
    path = tmp_path / "library.toml"
    path.write_text(_toml(raw))
    return e, path


def _later(e):
    import datetime as dt

    return e["added"] + dt.timedelta(days=1)


def _a_noted():
    return next(e for e in library.load() if e.get("note"))["id"]


def _a_displayed():
    return next(e for e in library.load() if isinstance(e.get("display"), dict) and e["display"].get("series"))["id"]


@pytest.mark.parametrize("what", ["note", "display"])
def test_a_note_or_display_only_version_with_a_new_added_refuses_the_file(tmp_path, what):
    """The planner and the reviewer (2026-12-05): neither the note nor the display defines the claim or its test, so
    neither may be the lever that moves `added`."""
    if what == "note":
        e, path = _v2(tmp_path, _a_noted(), added=_later, note=lambda e: e["note"] + " Reworded.")
    else:
        e, path = _v2(tmp_path, _a_displayed(), added=_later, display=lambda e: {**e["display"], "with": "macro:DGS10"})
    with pytest.raises(library.LibraryError, match=f"{e['id']} v2: it changes nothing that defines the claim or its "
                                                   r"test .* keeps v1's added"):
        library.load(path)
    assert "note" not in library.DEFINITION and "display" not in library.DEFINITION


@pytest.mark.parametrize("what", ["note", "display"])
def test_a_note_or_display_only_version_keeping_added_is_accepted(tmp_path, what):
    if what == "note":
        e, path = _v2(tmp_path, _a_noted(), note=lambda e: e["note"] + " Reworded.")
    else:
        e, path = _v2(tmp_path, _a_displayed(), display=lambda e: {**e["display"], "with": "macro:DGS10"})
    got = [x for x in library.load(path) if x["id"] == e["id"]]
    assert [x["version"] for x in got] == [1, 2] and got[0]["added"] == got[1]["added"]


@pytest.mark.parametrize("what", ["statement", "conditions"])
def test_a_new_version_that_changes_the_claim_with_the_same_added_refuses_the_file(tmp_path, what):
    """The reviewer's F2 (plan 5): versions sharing an `added` define one claim, so a stored day's principles
    (principles_as_of: the lowest of them) and the board (current: the highest) never read two definitions. Input: a
    v2 with v1's added and a stricter condition value, or a reworded statement."""
    if what == "statement":
        e, path = _v2(tmp_path, "cpi_hot_2y_up", statement=lambda e: e["statement"] + " Reworded.")
    else:
        e, path = _v2(tmp_path, "cpi_hot_2y_up", test_spec=lambda e: {
            **e["test_spec"], "conditions": [{**c, "value": 1.5} for c in e["test_spec"]["conditions"]]})
    with pytest.raises(library.LibraryError, match=f"{e['id']} v2: it changes what defines the claim or its test "
                                                   r"from v1, so it needs a later added"):
        library.load(path)


def test_a_new_version_that_changes_the_claim_may_move_added(tmp_path):
    import datetime as dt
    import tomllib

    raw = tomllib.loads(library.PATH.read_text())
    e = raw["principle"][0]
    raw["principle"].append(dict(e, version=2, added=e["added"] + dt.timedelta(days=1),
                                 statement=e["statement"] + " Reworded."))
    path = tmp_path / "library.toml"
    path.write_text(_toml(raw))
    assert len(library.load(path)) == len(raw["principle"])


def _toml(raw: dict) -> str:
    """A minimal TOML writer for the test's round trip (arrays of tables, inline tables, dates)."""
    def val(v):
        if isinstance(v, bool):
            return "true" if v else "false"
        if isinstance(v, (int, float)):
            return repr(v)
        if isinstance(v, str):
            return json.dumps(v)
        if hasattr(v, "isoformat"):
            return v.isoformat()
        if isinstance(v, list):
            return "[" + ", ".join(val(x) for x in v) + "]"
        if isinstance(v, dict):
            return "{ " + ", ".join(f"{k} = {val(x)}" for k, x in v.items()) + " }"
        raise TypeError(v)
    out = []
    for e in raw["principle"]:
        out.append("[[principle]]")
        out += [f"{k} = {val(v)}" for k, v in e.items()]
    return "\n".join(out) + "\n"


def test_versions_and_superseded_counts():
    entries = library.load()
    e = dict(entries[0], version=2)
    both = entries + [e]
    cur = library.current(both)
    assert e in cur and entries[0] not in cur
    assert library.superseded_count(both, e) == 1 and library.superseded_count(both, entries[0]) == 0


# ---------------------------------------------------------------- the panels


def test_history_is_frozen_at_added(world):
    """Nothing after `added` reaches the in-sample panel: the same figures with the panel cut at `added`."""
    p, fps, entries = world
    for eid in ("cpi_hot_2y_up", "oil_up_energy_over", "credit_widening_smallcaps_under"):
        e = entry(entries, eid)
        full = library.history(e, p, fps)
        cut = library.history(e, p.asof(pd.Timestamp(SAMPLE_ADDED)), fps)
        assert full == cut
        assert full["label"] == library.HISTORY_LABEL
        assert full["last_case"] is None or full["last_case"] <= SAMPLE_ADDED


def test_since_added_has_only_later_triggers_and_a_boundary_gap(world):
    p, fps, entries = world
    reg = library.regimes(p)
    e = entry(entries, "oil_up_energy_over")
    b = library.entry_board(e, entries, p, reg, fps)
    card = b["since_added"]
    assert card["label"] == library.SINCE_LABEL
    assert card["first_case"] is None or card["first_case"] > SAMPLE_ADDED
    h = library.history(e, p, fps)
    added = pd.Timestamp(SAMPLE_ADDED)
    if h["last_case"]:
        # A trigger whose window straddles `added` is in neither panel.
        last_hist = pd.Timestamp(h["last_case"])
        assert p.dates.get_loc(last_hist) + e["test_spec"]["horizon"] <= p.dates.get_loc(p.dates[p.dates <= added][-1])
    for row in b["last5"]:
        assert row["panel"] in ("history", "since_added", "neither")


def test_too_few_cases_show_no_rate(world):
    p, fps, entries = world
    e = entry(entries, "vix_spike_rebound_20")
    h = library.history(e, p, fps)
    assert h["n"] < library.MIN_N and h["too_few"] is True
    assert h["hit_rate"] is None and h["median"] is None and h["p25"] is None and h["p_value_vs_base"] is None
    for rows in h["by_regime"].values():
        assert all(r["hit_rate"] is None for r in rows if r["too_few"])


def test_base_rate_counts_only_evaluable_days(world):
    """A surprise entry's base is every release day with a size (the conditions' evaluable span), not every
    session."""
    p, fps, entries = world
    e = entry(entries, "cpi_hot_2y_up")
    c = history_test.cases(p, e["test_spec"], asof=pd.Timestamp(SAMPLE_ADDED), first_prints=fps)
    h = library.history(e, p, fps)
    release_days = c.res.series("surprise:CPILFESL").reindex(c.panel.dates).notna()
    assert h["base_n"] == int((release_days & c.outcome.notna()).sum())
    assert h["base_n"] < len(c.panel.dates) / 10


def test_regime_is_read_at_the_close_before_the_window(world):
    p, _, entries = world
    spec = entry(entries, "cpi_hot_2y_up")["test_spec"]
    d = p.dates[500]
    assert library._regime_day(p, d, spec) == p.dates[499]
    assert library._regime_day(p, d, entry(entries, "oil_up_energy_over")["test_spec"]) == d


def test_regime_buckets_flip_with_the_series(world):
    p, _, _ = world
    m = p.macro.copy()
    m.loc[p.dates[-1], "T10YIE"] = 2.6
    m.loc[p.dates[-2], "T10YIE"] = 2.5
    m.loc[p.dates[-1], "T10Y2Y"] = -0.1
    reg = library.regimes(replace(p, macro=m))
    assert reg.at[p.dates[-1], "inflation"] == "breakeven_above_2_5"
    assert reg.at[p.dates[-2], "inflation"] == "breakeven_at_or_below_2_5"
    assert reg.at[p.dates[-1], "curve"] == "inverted"
    assert reg["credit"].iloc[:library.CREDIT_WINDOW - 1].isna().all()     # null before 250 sessions
    assert set(reg["policy"].dropna()) <= set(library.BUCKETS["policy"])


def test_credit_is_wide_below_the_median_and_tight_above(world):
    """The reviewer (2026-12-02): HYG/IEF is the inverse of a spread. Below its trailing 250-session median is
    "credit wide", above is "credit tight"; null before both funds have 250 sessions."""
    p, _, _ = world
    close = p.close.copy()
    day, prev = p.dates[-1], p.dates[-2]
    close.loc[day, "HYG"] = close["HYG"].iloc[-2] * 0.5       # the ratio falls far below its median
    close.loc[prev, "HYG"] = close["HYG"].iloc[-3] * 2.0      # and the day before, far above it
    reg = library.regimes(replace(p, close=close))
    assert reg.at[day, "credit"] == "credit_wide"
    assert reg.at[prev, "credit"] == "credit_tight"
    assert library.BUCKETS["credit"]["credit_wide"].startswith("credit wide (HYG/IEF at or below")
    late = close.copy()
    late.loc[: p.dates[300], "HYG"] = np.nan                  # HYG listed late: null until 250 sessions of it
    reg = library.regimes(replace(p, close=late))
    assert reg.loc[: p.dates[300 + library.CREDIT_WINDOW - 1], "credit"].isna().all()
    assert reg["credit"].iloc[-1] is not None


def test_a_missing_target_value_stays_open_with_a_reason(world):
    """DGS2 not yet on FRED at run time: the trigger is not scored on a stale value."""
    p, fps, entries = world
    e = entry(entries, "claims_up_2y_down")
    rel = fps["ICSA"]
    last = p.dates[-1]
    fp = pd.concat([rel[rel["released"] < last], pd.DataFrame(
        {"observed": [last], "released": [last], "value": [rel["value"].max() * 2]})], ignore_index=True)
    m = p.macro.copy()
    m.loc[last, "DGS2"] = np.nan
    q = replace(p, macro=m)
    b = library.entry_board(e, entries, q, library.regimes(q), dict(fps, ICSA=fp))
    assert b["triggered_today"] is True and b["due_today"] is True
    opened = [o for o in b["open"] if o["date"] == last.date().isoformat()]
    assert opened and opened[0]["reason"] == f"DGS2 for {last.date()} not published yet"
    row = next(r for r in b["last5"] if r["date"] == last.date().isoformat())
    assert row["move"] is None and row["hit"] is None and row["reason"]


def test_a_missing_board_only_series_is_shown_with_a_reason(world):
    """DFII10 and SAHMREALTIME are fetched for the boards only, so the day stays complete without them; the board
    says the value is missing and why (the planner, 2026-12-02)."""
    p, fps, entries = world
    last = p.dates[-1]
    m = p.macro.copy()
    m.loc[last, "DFII10"] = np.nan
    m.loc[p.dates[-60]:, "SAHMREALTIME"] = np.nan
    q = replace(p, macro=m)
    e = entry(entries, "real_yields_up_gold_down")
    (cond,) = library.entry_board(e, entries, q, library.regimes(q), fps)["today_reading"]
    # One session missing: the engine carries the last value (up to 3 sessions) and the board says from when.
    assert cond["value"] is not None and cond["carried_from"] == p.dates[-2].date().isoformat()
    m.loc[p.dates[-4]:, "DFII10"] = np.nan
    q = replace(p, macro=m)
    (cond,) = library.entry_board(e, entries, q, library.regimes(q), fps)["today_reading"]
    assert cond["value"] is None and cond["reason"].startswith(f"DFII10 has no value stored for {last.date()}")
    (cond,) = library.entry_board(e, entries, p, library.regimes(p), fps)["today_reading"]
    assert cond["value"] is not None and cond["reason"] is None and cond["carried_from"] is None
    r = library.entry_board(entry(entries, "sahm_rule"), entries, q, library.regimes(q), fps)["reading"]
    assert r["value"] is None and "fetched for the boards only" in r["reason"]
    ok = library.entry_board(entry(entries, "sahm_rule"), entries, p, library.regimes(p), fps)["reading"]
    assert ok["value"] is not None and ok["reason"] is None


@pytest.mark.parametrize("panel_name", ["since_added", "history"])
def test_a_trigger_missing_its_target_for_good_keeps_its_slot(world, panel_name):
    """The reviewer (2026-12-02): a closed window with no outcome is `unscored` with a reason; a later firing inside
    its min_gap is not a new case. The same rule in both panels."""
    p, fps, entries = world
    e = entry(entries, "dollar_up_gold_down")
    spec = e["test_spec"]
    added = pd.Timestamp(e["added"])
    c = history_test.cases(p, spec, first_prints=fps)
    side = (p.dates > added) if panel_name == "since_added" else (p.dates <= added - pd.Timedelta(days=60))
    nxt = c.mask.shift(-1, fill_value=False)
    d1 = next(d for d in library.chain_dates(c, pd.Series(side, index=p.dates)) if nxt[d])
    d2 = p.dates[p.dates.get_loc(d1) + 1]
    close = p.close.copy()
    close.loc[d1, "GLD"] = np.nan                     # GLD's close on the trigger day is missing for good
    q = replace(p, close=close)
    cq = history_test.cases(q, spec, first_prints=fps)
    assert d2 in cq.dates and d1 not in cq.dates      # history_test.run's own rule would count the later firing
    chain = library.chain_dates(cq)
    assert d1 in chain and d2 not in chain
    if panel_name == "since_added":
        card = library.entry_board(e, entries, q, library.regimes(q), fps)["since_added"]
    else:
        card = library.history(e, q, fps)
    assert {"date": d1.date().isoformat(), "reason": f"no close for GLD on {d1.date()}"} in card["unscored"]
    before = (library.entry_board(e, entries, p, library.regimes(p), fps)["since_added"]
              if panel_name == "since_added" else library.history(e, p, fps))
    assert card["n"] == before["n"] - 1 and before["unscored"] == []


@pytest.mark.parametrize("panel_name", ["history", "since_added"])
def test_firings_before_the_target_exists_are_no_cases(world, panel_name):
    """The reviewer's repro (2026-12-02): JETS listed in 2017 must not turn the earlier USO firings into `unscored`
    cases that hold min_gap slots. The chain starts at the target's (and benchmark's) first close."""
    from mca.library_sample import with_industries

    _, fps, entries = world
    q = with_industries(sample_panel(), listed={"JETS": "2017-10-02"})
    e = entry(entries, "oil_up_airlines_under")
    first = q.close["JETS"].first_valid_index()
    card = (library.history(e, q, fps) if panel_name == "history"
            else library.entry_board(e, entries, q, library.regimes(q), fps)["since_added"])
    assert all(pd.Timestamp(u["date"]) >= first for u in card["unscored"])
    if panel_name == "history":
        assert card["unscored"] == [] and pd.Timestamp(card["first_case"]) >= first and card["n"] > 0
        c = history_test.cases(q, e["test_spec"], asof=pd.Timestamp(e["added"]), first_prints=fps)
        chain = library.chain_dates(c)
        assert chain[0] >= first
    assert library.span_start(q, e["test_spec"]) == first


def test_a_window_stretched_over_a_halt_is_unscored_and_one_gap_is_not(world):
    """The reviewer (2026-12-02): on the library's (extended) path, a window over more than h + 2 sessions is
    `unscored` with a reason; a single missing close still stretches the window by one."""
    p, fps, entries = world
    e = entry(entries, "dollar_up_gold_down")
    spec, h = e["test_spec"], e["test_spec"]["horizon"]
    since = library.chain_dates(history_test.cases(p, spec, first_prints=fps),
                                pd.Series(p.dates > pd.Timestamp(e["added"]), index=p.dates))
    d = since[0]
    i = p.dates.get_loc(d)
    halt, one = p.close.copy(), p.close.copy()
    halt.loc[p.dates[i + 3]:p.dates[i + 8], "GLD"] = np.nan     # six sessions without a close inside the window
    one.loc[p.dates[i + 3], "GLD"] = np.nan
    for close, scored in ((halt, False), (one, True)):
        q = replace(p, close=close)
        card = library.entry_board(e, entries, q, library.regimes(q), fps)["since_added"]
        hit = [u for u in card["unscored"] if u["date"] == d.date().isoformat()]
        if scored:
            assert not hit
        else:
            assert hit and hit[0]["reason"] == (f"the GLD window covers {h + 6} sessions for {h} closes (a halt or a "
                                                "gap in the provider's closes)")
    # history_test.run (the owner's principles) keeps its own rule: its golden outputs are pinned in
    # test_history_golden.


def test_a_reading_says_how_old_its_value_is(world):
    p, fps, entries = world
    e = entry(entries, "sahm_rule")
    r = library.entry_board(e, entries, p, library.regimes(p), fps)["reading"]
    assert r["asof"] == p.macro["SAHMREALTIME"].reindex(p.dates).last_valid_index().date().isoformat()
    m = p.macro.copy()
    m.loc[p.dates[-6]:, "SAHMREALTIME"] = np.nan      # the last print is 6 sessions old: still shown, marked stale
    r = library.entry_board(e, entries, replace(p, macro=m), library.regimes(p), fps)["reading"]
    assert r["value"] is not None and r["asof"] == p.dates[-7].date().isoformat() and r["stale"] is True
    m.loc[p.dates[-6]:, "SAHMREALTIME"] = 0.3
    m.loc[p.dates[-1], "SAHMREALTIME"] = np.nan        # 1 session old: not stale
    r = library.entry_board(e, entries, replace(p, macro=m), library.regimes(p), fps)["reading"]
    assert r["asof"] == p.dates[-2].date().isoformat() and r["stale"] is False
    corr = library.entry_board(entry(entries, "stock_bond_corr"), entries, p, library.regimes(p), fps)["reading"]
    assert {"asof", "stale"} <= set(corr) and {"asof", "stale"} <= set(corr["with"])
    # Every reading and its `with` carry units (the planner, 2026-12-02).
    assert (corr["units"], corr["with"]["units"]) == (None, "%")        # a correlation has no unit
    assert r["units"] == "pp"


def test_every_display_series_has_units():
    for e in library.current(library.load()):
        if e["kind"] != "forward":
            for name in filter(None, (e["display"]["series"], e["display"].get("with"))):
                assert name in library.DISPLAY_UNITS, name


def test_an_entry_that_fails_does_not_stop_the_board(world):
    p, fps, entries = world
    b = library.board(entries, p, "h" * 64, {k: v for k, v in fps.items() if k != "PAYEMS"})
    bad = [r for r in b["entries"] if r["id"].startswith("payrolls")]
    assert all(r["error"] and r["since_added"] is None for r in bad)
    assert {m["id"] for m in b["missing"]} == {r["id"] for r in bad}
    assert b["multiple_testing_note"].startswith("20 principles are tested here")


def test_the_multiple_testing_note_counts_only_frozen_claims(world):
    """The planner (2026-12-02): an entry with no frozen history yet (in `refused`, listed in missing) is not a
    tested claim; on a partly frozen night the note counts the frozen ones only, and with none it is empty."""
    p, fps, entries = world
    fwd = [e["id"] for e in library.current(entries) if e["kind"] == "forward"]
    part = library.board(entries, p, "h" * 64, fps, refused={i: "history not frozen yet" for i in fwd[:7]})
    assert part["multiple_testing_note"] == ("15 principles are tested here; at a 5% threshold about 1 would look "
                                             "significant by chance.")
    assert {m["id"] for m in part["missing"]} == set(fwd[:7])
    none = library.board(entries, p, "h" * 64, fps, refused={i: "history not frozen yet" for i in fwd})
    assert none["multiple_testing_note"] == "" and len(none["missing"]) == 22


def test_board_shape(world):
    p, fps, entries = world
    b = library.board(entries, p, "a" * 64, fps)
    assert b["pack_hash"] == "a" * 64 and b["version"] == library.VERSION
    assert b["multiple_testing_note"] == ("22 principles are tested here; at a 5% threshold about 1 would look "
                                          "significant by chance.")
    assert isinstance(b["triggered"], list) and isinstance(b["due"], list)
    for r in b["entries"]:
        if r["kind"] == "forward":
            assert set(r["regime_today"]) == set(library.REGIMES)
            assert len(r["last5"]) <= library.LAST_N
        else:
            assert r["reading"]["series"]
    slow = entry(b["entries"], "curve_inversion_recession")
    assert "days_inverted_last_250" in slow["reading"]


def test_version_rows(world):
    p, fps, entries = world
    rows = [library.version_row(e, entries, p, fps) for e in library.current(entries)]
    fwd = [r for r in rows if r["kind"] == "forward"]
    assert all(r["history"] and r["history_error"] is None for r in fwd)
    assert all(r["claim"].startswith("Claim: ") for r in rows)
    surprise = [r for r in fwd if r["test_spec"]["conditions"][0]["series"].startswith("surprise:")]
    assert len(surprise) == 6
    assert all("naive proxy" in r["spec_text"] and "not a consensus forecast" in r["spec_text"] for r in surprise)
    assert {r["units"] for r in fwd} == {"bp", "pp", "%"}
    assert entry(rows, "cpi_hot_2y_up")["chain"]["event"] == "CPI"


def test_no_restricted_series_anywhere(world):
    p, fps, entries = world
    rows = [library.version_row(e, entries, p, fps) for e in library.current(entries)]
    text = json.dumps(rows, default=str) + json.dumps(library.board(entries, p, "b" * 64, fps), default=str)
    for name in history_test.NO_DISPLAY:
        assert name not in text


def test_spec_text_words():
    assert library.spec_text({"conditions": [{"series": "ratio_chg_20d:HYG/IEF", "op": "<=", "value": -0.03}],
                              "target": "IWM", "benchmark": "SPY", "horizon": 5, "expect": "under"}) == (
        "the HYG/IEF ratio fell 3% or more over 20 sessions → IWM lags SPY over the next 5 sessions")
    assert library.spec_text({"conditions": [{"series": "surprise:ICSA", "op": ">=", "value": 1.0}],
                              "target": "macro:DGS2", "horizon": 1, "expect": "down",
                              "window_from": "prior_close"}) == (
        "Initial jobless claims 1 typical surprise or more above a naive proxy (the previous first print, "
        "not a consensus forecast) → 2-year Treasury yield lower by the close; first prints available from May 2009")
    vix = {"conditions": [{"series": "macro:VIXCLS", "op": ">=", "value": 30},
                          {"series": "feature:vix_chg_1d", "op": ">=", "value": 0.20}],
           "target": "SPY", "horizon": 5, "expect": "up"}
    assert library.spec_text(vix) == ("VIX at 30 or above and VIX rose about 22% or more in a day → SPY higher over "
                                      "the next 5 sessions")
    assert library.spec_text({"conditions": [{"series": "macro_chg_20d_bp:DFII10", "op": ">", "value": 25}],
                              "target": "IGV", "benchmark": "SPY", "horizon": 20, "expect": "under"}) == (
        "10-year real yield (TIPS) rose more than 25 bp over 20 sessions → IGV lags SPY over the next 20 sessions")


def test_every_threshold_is_in_its_series_unit(world):
    """The planner (2026-12-02): a spec value and its series are in the same unit, for every kind the library uses.
    A fraction threshold is below 1 and so is its series' typical size; a bp or log threshold matches its series
    the same way; and the page shows the threshold in words, never the raw 0.03 or 0.20."""
    p, fps, entries = world
    res = history_test.Resolver(p, extended=True, first_prints=fps)
    seen = set()
    for e in library.current(entries):
        for cond in (e.get("test_spec") or {}).get("conditions", []):
            unit = library.condition_unit(cond["series"])
            seen.add(unit)
            v = abs(cond["value"])
            typical = res.series(cond["series"]).abs().quantile(0.95)
            text = library.condition_text(cond)
            if unit in ("fraction", "log"):
                assert v < 1 and typical < 1, (e["id"], cond, typical)
                assert f"{v:g}" not in text and "%" in text, text
            elif unit == "bp":
                assert v >= 1 and typical >= 1, (e["id"], cond, typical)
                assert f"{v:g} bp" in text, text
            elif unit == "typical surprises":
                assert 0.5 <= v <= 5 and 0.5 <= typical <= 10, (e["id"], cond, typical)
            else:
                assert unit == "level" and cond["series"] == "macro:VIXCLS" and 5 < typical < 100
    assert seen == {"fraction", "log", "bp", "typical surprises", "level"}


def test_labels_states_and_base_labels(world):
    p, fps, entries = world
    b = library.board(entries, p, "a" * 64, fps)
    rows = {r["id"]: r for r in b["entries"]}
    assert rows["oil_up_energy_over"]["target_label"] == "XLE vs SPY"
    assert rows["cpi_hot_2y_up"]["target_label"] == "2-year Treasury yield"
    assert rows["sahm_rule"]["target_label"] == "Sahm rule recession indicator"
    assert rows["vix_spike_rebound_5"]["theme"] == {"id": "volatility", "label": "Volatility"}
    assert all("superseded_count" in r and "superseded_versions" not in r for r in rows.values())
    assert rows["cpi_hot_2y_up"]["since_added"]["base_label"] == "all CPI release days"
    assert rows["claims_up_2y_down"]["since_added"]["base_label"] == "all jobless claims release days"
    assert rows["oil_up_energy_over"]["since_added"]["base_label"] == "all sessions with data"
    for r in rows.values():
        if r["kind"] != "forward" or r["error"]:
            continue
        for bucket in r["regime_today"].values():
            assert bucket is None or (set(bucket) == {"id", "label", "detail"}
                                      and bucket["label"] == library.BUCKET_LABELS[bucket["id"]])
        for row in r["since_added"]["by_regime"]["policy"]:
            assert {"id", "label", "detail"} <= set(row)
        for t in r["last5"] + r["open"]:
            assert t["state"] in ("scored", "open", "pending")
            assert (t["state"] == "pending") == (t["reason"] is not None)
    assert library.bucket_label("policy", "hikes_priced")["label"] == "hikes priced"
    last = p.dates[-1]
    assert library._state(True, last, last) == "scored"
    assert library._state(False, last + pd.Timedelta(days=1), last) == "open"
    assert library._state(False, last, last) == "pending"


# ---------------------------------------------------------------- the freeze guard (the reviewer, 2026-12-02)


def _entry(id_):
    return next(e for e in sample_entries() if e["id"] == id_)


def test_a_history_reaching_its_expected_start_may_be_frozen_and_one_short_of_it_may_not(monkeypatch):
    p = sample_panel()
    fps = sample_first_prints(p)
    start = str(p.dates[0].date())
    monkeypatch.setattr(library, "FIRST_DATES", {})
    monkeypatch.setattr(library, "DEPTH_FLOOR", start)
    monkeypatch.setattr(library, "FIRST_PRINT_FLOOR", start)
    e = _entry("cpi_hot_2y_up")
    assert library.depth_gaps(e, p, fps) == [] and library.freeze_refusal(e, p, fps) is None
    # Within the tolerance: a close series starting a week late, first prints a month late, still freeze.
    late = (p.dates[0] + pd.Timedelta(days=7))
    p7 = replace(p, macro=p.macro.assign(DGS2=p.macro["DGS2"].where(p.macro.index >= late)))
    fps30 = {**fps, "CPILFESL": fps["CPILFESL"][fps["CPILFESL"]["released"] >= p.dates[0] + pd.Timedelta(days=30)]}
    assert library.freeze_refusal(e, p7, fps30) is None
    # Beyond it: refused, every short series named, nothing else.
    p30 = replace(p, macro=p.macro.assign(DGS2=p.macro["DGS2"].where(p.macro.index >= p.dates[0] + pd.Timedelta(days=30))))
    fps90 = {**fps, "CPILFESL": fps["CPILFESL"][fps["CPILFESL"]["released"] >= p.dates[0] + pd.Timedelta(days=90)]}
    why = library.freeze_refusal(e, p30, fps90)
    assert why.startswith("history not backfilled yet: ") and "DGS2 starts" in why and f"expected {start}" in why
    assert "CPILFESL first prints starts" in why and len(library.depth_gaps(e, p30, fps90)) == 2
    assert "CPILFESL first prints not stored" in library.freeze_refusal(e, p, {k: v for k, v in fps.items()
                                                                              if k != "CPILFESL"})


def test_the_default_depth_wants_thirty_years_and_each_series_from_its_own_first_day():
    p = sample_panel()
    fps = sample_first_prints(p)
    gaps = library.depth_gaps(_entry("real_yields_up_gold_down"), p, fps)
    assert "DFII10 starts 2010-01-04, expected 2003-01-02" in gaps
    assert "GLD starts 2010-01-04, expected 2004-11-18" in gaps
    assert library.expected_start("close:SPY") == pd.Timestamp("1996-01-01")
    assert library.expected_start("macro:DFEDTARU") == pd.Timestamp("2008-12-16")
    # What ALFRED holds (the planner's firstprints dry run at 5ca16a3).
    assert library.expected_start("first_print:CPILFESL") == pd.Timestamp("1996-12-12")
    assert library.expected_start("first_print:PAYEMS") == pd.Timestamp("1996-01-19")
    assert library.expected_start("first_print:ICSA") == pd.Timestamp("2009-05-28")
    assert library.expected_start("first_print:RSAFS") == pd.Timestamp("2001-06-13")


def test_the_single_funds_target_is_needed_only_when_the_floor_is_before_it_ended(monkeypatch):
    p = sample_panel()
    p = replace(p, macro=p.macro.drop(columns=["DFEDTAR"]))
    e = next(x for x in sample_entries() if "policy" in x.get("regimes", []))
    assert any(g.startswith("DFEDTAR not stored") for g in library.depth_gaps(e, p, sample_first_prints(p)))
    monkeypatch.setattr(library, "DEPTH_FLOOR", "2010-01-04")
    assert not any(g.startswith("DFEDTAR ") for g in library.depth_gaps(e, p, sample_first_prints(p)))


def test_trackers_and_slow_entries_are_never_refused_and_a_forward_entry_added_after_the_data_is():
    p = sample_panel()
    for e in sample_entries():
        if e["kind"] != "forward":
            assert library.freeze_refusal(e, p, {}) is None
    e = dict(_entry("cpi_hot_2y_up"), added=(p.dates[-1] + pd.Timedelta(days=1)).date())
    assert library.freeze_refusal(e, p, {}).startswith("added ")


# ---------------------------------------------------------------- units (the planner, 2026-12-02)


def _stepped(sid: str, at: int, before: float, after: float):
    """The sample panel with `sid` flat at `before` and stepping to `after` at session `at`."""
    p = sample_panel()
    m = p.macro.copy()
    m[sid] = np.where(np.arange(len(p.dates)) >= at, after, before)
    return replace(p, macro=m)


@pytest.mark.parametrize("sid", ["DGS2", "T10YIE"])
@pytest.mark.parametrize("window", ["close", "prior_close"])
def test_a_macro_target_in_percent_moves_in_basis_points(sid, window):
    # prior_close needs a condition known before the move: a jobless claims release, any size.
    spec = {"conditions": [{"series": "surprise:ICSA", "op": ">", "value": -1e9}], "target": f"macro:{sid}",
            "horizon": 1, "expect": "up", "window_from": window}
    p0 = sample_panel()
    fps = sample_first_prints(p0)
    fired = history_test.cases(p0, spec, first_prints=fps).mask
    d = fired[fired].index[-20]
    i = p0.dates.get_loc(d)
    at = i + 1 if window == "close" else i                   # the step falls inside d's window either way
    p = _stepped(sid, at, 2.00, 2.10)
    c = history_test.cases(p, spec, first_prints=fps)
    assert c.outcome[d] == pytest.approx(10.0) and library.units(spec) == "bp"
    assert library._shown(c.outcome[d], "bp") == pytest.approx(10.0)
    assert c.outcome.drop(d).dropna().abs().max() == pytest.approx(0.0)


def test_an_n_session_change_condition_is_in_basis_points_too():
    p = _stepped("DGS2", 300, 2.00, 2.10)
    s = history_test.cases(p, {"conditions": [{"series": "macro_chg_5d_bp:DGS2", "op": ">=", "value": 10}],
                               "target": "macro:DGS10", "horizon": 1, "expect": "up"}).res.series(
        "macro_chg_5d_bp:DGS2")
    assert s.iloc[300:305].round(6).tolist() == [10.0] * 5 and s.iloc[305] == pytest.approx(0.0)


def test_every_forward_entrys_units_match_its_outcome(world):
    """Recomputed from the stored series: a macro: target's move is the level change × 100 (bp); a fund's is its
    return as a fraction, shown in % (or, against a benchmark, the difference, shown in percentage points)."""
    p, fps, entries = world
    checked = 0
    for e in library.current(entries):
        if e["kind"] != "forward":
            continue
        spec = e["test_spec"]
        c = history_test.cases(p, spec, first_prints=fps)
        scored = c.outcome[c.mask & c.outcome.notna()]
        if scored.empty:
            continue
        d = scored.index[len(scored) // 2]
        end = library._end(c.panel, d, spec)
        start = c.panel.dates[c.panel.dates.get_loc(d) - (1 if spec.get("window_from") == "prior_close" else 0)]
        if spec["target"].startswith("macro:"):
            lvl = c.panel.macro[spec["target"].split(":", 1)[1]]
            want, u = (lvl[end] - lvl[start]) * 100, "bp"
        else:
            close = c.panel.close
            want = close[spec["target"]][end] / close[spec["target"]][start] - 1
            if spec.get("benchmark"):
                want -= close[spec["benchmark"]][end] / close[spec["benchmark"]][start] - 1
            u = "pp" if spec["expect"] in ("over", "under") else "%"
        assert library.units(spec) == u, e["id"]
        assert scored[d] == pytest.approx(want, rel=1e-9, abs=1e-12), e["id"]
        checked += 1
    assert checked >= 18


# ---------------------------------------------------------------- recency and completeness (the planner, 2026-12-02)


@pytest.fixture()
def shallow(monkeypatch):
    """The sample panel's own start as the floor, so only the new checks can refuse."""
    p = sample_panel()
    start = str(p.dates[0].date())
    monkeypatch.setattr(library, "FIRST_DATES", {})
    monkeypatch.setattr(library, "FIRST_PRINT_STARTS", {})
    monkeypatch.setattr(library, "DEPTH_FLOOR", start)
    monkeypatch.setattr(library, "FIRST_PRINT_FLOOR", start)
    return p, sample_first_prints(p)


def test_a_series_ending_before_added_is_refused_and_one_a_few_sessions_short_is_not(shallow):
    p, fps = shallow
    e = _entry("dollar_up_gold_down")                     # return_20d:UUP -> GLD
    added = pd.Timestamp(e["added"])
    i = p.dates.get_loc(p.dates[p.dates <= added][-1])
    assert library.freeze_refusal(e, p, fps) is None
    for k, refused in ((5, False), (6, True)):
        close = p.close.copy()
        close.loc[p.dates[i - k + 1]:, "UUP"] = np.nan    # UUP's last value k sessions before added
        why = library.freeze_refusal(e, replace(p, close=close), fps)
        if refused:
            assert why == (f"history not backfilled yet: UUP last value {p.dates[i - k].date()}, expected within 5 "
                           f"sessions of added {added.date()}")
        else:
            assert why is None


def test_first_prints_must_be_recent_at_added_and_no_full_year_badly_short(shallow):
    p, fps = shallow
    e, w = _entry("cpi_hot_2y_up"), _entry("claims_up_2y_down")
    added = pd.Timestamp(e["added"])
    assert library.freeze_refusal(e, p, fps) is None and library.freeze_refusal(w, p, fps) is None
    # The latest print too old: monthly over 45 days, weekly over 10.
    cut = {"CPILFESL": fps["CPILFESL"][fps["CPILFESL"]["released"] <= added - pd.Timedelta(days=46)],
           "ICSA": fps["ICSA"][fps["ICSA"]["released"] <= added - pd.Timedelta(days=11)]}
    assert "CPILFESL first prints end" in library.freeze_refusal(e, p, {**fps, **cut})
    assert "within 10 days of added" in library.freeze_refusal(w, p, {**fps, **cut})
    # A full year with too few prints, in the middle: refused and named.
    cpi = fps["CPILFESL"]
    holey = cpi[~((cpi["released"].dt.year == 2015) & (cpi["released"].dt.month <= 4))]
    assert int((holey["released"].dt.year == 2015).sum()) < 9
    why = library.freeze_refusal(e, p, {**fps, "CPILFESL": holey})
    assert why.startswith("history not backfilled yet: CPILFESL first prints in 2015: ")
    assert why.endswith(", expected at least 9")
    # The start year, entered part way through by design, is not checked.
    assert not any("in 2010" in g for g in library.recency_gaps(e, p, fps))


def test_a_daily_series_with_a_hole_in_a_full_year_is_refused(shallow):
    """The reviewer (2026-12-02): a provider hole in the middle of a condition series would silently drop triggers
    from a frozen history, so each full calendar year needs DAILY_MIN values."""
    p, fps = shallow
    e = _entry("dollar_up_gold_down")                     # return_20d:UUP -> GLD
    y = p.dates[0].year + 2
    counts = library.daily_year_counts("close:UUP", p, e["added"])
    assert p.dates[0].year not in counts or p.dates[0] <= pd.Timestamp(p.dates[0].year, 1, 7)
    assert counts[y] >= library.DAILY_MIN and pd.Timestamp(e["added"]).year not in counts
    close = p.close.copy()
    year = p.dates[p.dates.year == y]
    close.loc[year[100]:year[170], "UUP"] = np.nan        # 71 sessions missing
    n = counts[y] - 71
    assert n < library.DAILY_MIN
    assert library.freeze_refusal(e, replace(p, close=close), fps) == (
        f"history not backfilled yet: UUP values in {y}: {n}, expected at least {library.DAILY_MIN}")
    lines = library.daily_coverage([e], replace(p, close=close))
    full = len(library.daily_year_counts("close:UUP", p, p.last_date()))      # to the last close, not `added`
    assert f"UUP: fewest values in a full year {n} ({y}), over {full} full years" in lines


def test_the_coverage_log_shows_regime_series_ungated(shallow):
    """The planner (2026-12-02): the dry run also prints each regime-only series' fewest values in a full year, to
    its own last value (DFEDTAR ended in 2008), marked as not gated; the freeze guard is unchanged."""
    p, _ = shallow
    e = next(x for x in library.current(library.load())
             if x["kind"] == "forward" and {"policy", "curve"} <= set(x.get("regimes", [])))
    lines = library.daily_coverage([e], p)
    tagged = [ln for ln in lines if ln.endswith(" (regime series: not gated)")]
    regime_only = set(library.stored_series(e)) - set(library.stored_series(e, regimes=False))
    assert {"macro:DFEDTAR", "macro:DFEDTARU", "macro:DFEDTARL", "macro:T10Y2Y"} <= regime_only
    assert {ln.split(":")[0] for ln in tagged} == {n.partition(":")[2] for n in regime_only}
    assert lines[-len(tagged):] == tagged                                  # after the gated series
    # An ended series is counted to its own last value, so the years after it are not read as empty.
    d = p.dates
    last = d[d.year == d[0].year + 3][100]
    macro = p.macro.copy()
    macro["DFEDTAR"] = pd.Series(1.0, index=d[d <= last]).reindex(macro.index)
    ended = replace(p, macro=macro)
    counts = library.daily_year_counts("macro:DFEDTAR", ended, last)
    assert counts and max(counts) == last.year - 1 and min(counts.values()) > 0
    y = min(counts, key=lambda k: (counts[k], k))
    assert (f"DFEDTAR: fewest values in a full year {counts[y]} ({y}), over {len(counts)} full years "
            "(regime series: not gated)") in library.daily_coverage([e], ended)


def test_regime_series_must_be_recent_but_an_ended_one_need_not_be(shallow):
    """The reviewer (2026-12-02): a stale regime series would freeze wrong regime labels for the last days, so
    regime series are checked too; only ended series (DFEDTAR) are exempt."""
    p, fps = shallow
    e = next(x for x in library.current(library.load()) if x["kind"] == "forward" and "curve" in x.get("regimes", []))
    e = dict(e, added=str(p.dates[-30].date()))
    added = pd.Timestamp(e["added"])
    base = library.recency_gaps(e, p, fps)
    m = p.macro.copy()
    m.loc[added - pd.Timedelta(days=20):, "T10Y2Y"] = np.nan
    gaps = library.recency_gaps(e, replace(p, macro=m), fps)
    assert any(g.startswith("T10Y2Y last value ") for g in gaps) and not any("T10Y2Y" in g for g in base)
    assert "DFEDTAR" in library.RECENCY_EXEMPT and not any(g.startswith("DFEDTAR last value") for g in gaps)
