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


def test_an_entry_that_fails_does_not_stop_the_board(world):
    p, fps, entries = world
    b = library.board(entries, p, "h" * 64, {k: v for k, v in fps.items() if k != "PAYEMS"})
    bad = [r for r in b["entries"] if r["id"].startswith("payrolls")]
    assert all(r["error"] and r["since_added"] is None for r in bad)
    assert {m["id"] for m in b["missing"]} == {r["id"] for r in bad}
    assert b["multiple_testing_note"].startswith("20 claims are tested here")


def test_board_shape(world):
    p, fps, entries = world
    b = library.board(entries, p, "a" * 64, fps)
    assert b["pack_hash"] == "a" * 64 and b["version"] == library.VERSION
    assert b["multiple_testing_note"] == ("22 claims are tested here; at a 5% threshold about 1 would look "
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
        "not a consensus forecast) → 2-year Treasury yield lower by the close")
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
