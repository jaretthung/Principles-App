"""library/2: the board's frozen-history block, intervals, outcomes, evidence labels, funds and card_links
(mca/library.py; the planner, 2026-12-03)."""

import json
import math
import re
from itertools import pairwise
from pathlib import Path

import pandas as pd
import pytest

from mca import library
from mca.library_sample import (
    links_example,
    released_today,
    sample_entries,
    sample_first_prints,
    sample_panel,
)


@pytest.fixture(scope="module")
def world():
    p = sample_panel()
    fps = sample_first_prints(p)
    entries = sample_entries()
    stored = {(e["id"], e["version"]): json.loads(json.dumps(library.version_row(e, entries, p, fps)))
              for e in library.current(entries)}
    return p, fps, entries, stored


def _row(b, eid):
    return next(r for r in b["entries"] if r["id"] == eid)


# ---------------------------------------------------------------- library/1 is unchanged

V2_BOARD = {"evidence_rubric", "interval_note", "base_rate_note", "links_note", "card_links", "card_links_error",
            "release_links", "release_links_error", "today_size_note", "today_size_text"}
V2_TODAY_SURPRISE = {"source", "board_value", "sides_differ"}     # on a surprise condition's today_reading
V2_FORWARD = {"history", "evidence", "funds", "expect_words"}
V2_WATCH = {"evidence", "funds", "expect_words"}
V2_SINCE = {"sample", "since", "ci50", "ci95", "outcomes", "quantiles", "p_value_reason"}
V2_SINCE_REGIME = {"hits", "ci50", "ci95"}


def test_every_library_1_number_is_unchanged(world):
    """The board the golden file holds (tests/golden/library_v1_board.json, written by the library/1 code): the
    sample library with one claim refused. library/2 only adds keys; every library/1 value is byte-identical."""
    p, fps, entries, stored = world
    golden = json.loads((Path(__file__).parent / "golden" / "library_v1_board.json").read_text())
    b = json.loads(json.dumps(library.board(entries, p, "a" * 64, fps, stored=stored,
                                            refused={"claims_up_2y_down": "history not frozen yet"}), allow_nan=False))
    assert b["version"] == "library/2" and golden["version"] == "library/1"
    assert set(b) - set(golden) == V2_BOARD and not set(golden) - set(b)
    for r in b["entries"]:
        new = V2_FORWARD if r["kind"] == "forward" else V2_WATCH
        assert new <= set(r)
        for k in new | library.OPTIONAL_ENTRY:
            r.pop(k, None)
        for t in r.get("today_reading") or []:
            assert t.pop("label") == library.reading_label(t["series"])
            if t["series"].startswith("surprise:"):
                assert V2_TODAY_SURPRISE <= set(t)
                for k in V2_TODAY_SURPRISE:
                    del t[k]
        sa = r.get("since_added")
        if sa:
            assert V2_SINCE <= set(sa)
            for k in V2_SINCE:
                del sa[k]
            for rows in sa["by_regime"].values():
                for x in rows:
                    assert V2_SINCE_REGIME <= set(x)
                    for k in V2_SINCE_REGIME:
                        del x[k]
    for k in V2_BOARD:
        del b[k]
    b["version"] = golden["version"]
    # The one library/1 text reworded since (the planner, 2026-12-03: "principle", never "claim", in reader-facing
    # text); the golden file itself stays as library/1 wrote it.
    old, now = " claims are tested here;", " principles are tested here;"
    assert old in golden["multiple_testing_note"] and now in b["multiple_testing_note"]
    golden["multiple_testing_note"] = golden["multiple_testing_note"].replace(old, now)
    assert json.dumps(b, sort_keys=True) == json.dumps(golden, sort_keys=True)


def test_version_rows_keep_their_library_1_shape(world):
    """The frozen row is written once; library/2 adds nothing to it (regime hits are on the board's since-added
    panel only)."""
    stored = world[3]
    for row in stored.values():
        for rows in ((row["history"] or {}).get("by_regime") or {}).values():
            for x in rows:
                assert set(x) == {"id", "label", "detail", "n", "too_few", "hit_rate", "median"}


# ---------------------------------------------------------------- intervals


def _wilson(k, n, z):
    p = k / n
    d = 1 + z * z / n
    mid = (p + z * z / (2 * n)) / d
    half = z * math.sqrt(p * (1 - p) / n + z * z / (4 * n * n)) / d
    return [round(mid - half, 4), round(mid + half, 4)]


def test_intervals_are_wilson_with_pinned_edges_and_none_under_twenty():
    assert library.interval(17, 33, library.Z95) == _wilson(17, 33, 1.96)
    assert library.interval(17, 33, library.Z50) == _wilson(17, 33, 0.6745)
    assert library.interval(0, 20, library.Z95)[0] == 0.0 and library.interval(20, 20, library.Z95)[1] == 1.0
    assert library.interval(5, 19, library.Z95) is None and library.interval(None, 40, library.Z95) is None
    lo50, hi50 = library.interval(30, 64, library.Z50)
    lo95, hi95 = library.interval(30, 64, library.Z95)
    assert lo95 < lo50 < 30 / 64 < hi50 < hi95


def test_every_panel_carries_bounds_only_from_twenty_cases(world):
    p, fps, entries, stored = world
    b = library.board(entries, p, "a" * 64, fps, stored=stored)
    for r in b["entries"]:
        if r["kind"] != "forward":
            continue
        for panel in (r["history"], r["since_added"]):
            if panel["n"] < library.MIN_N:
                assert panel["ci50"] is None and panel["ci95"] is None and panel["too_few"]
            else:
                assert panel["ci50"] == library.interval(panel["hits"], panel["n"], library.Z50)
                assert panel["ci95"] == library.interval(panel["hits"], panel["n"], library.Z95)
            for rows in panel["by_regime"].values():
                for x in rows:
                    assert (x["ci95"] is None) == (x["hits"] is None) == (x["n"] < library.MIN_N or x["too_few"])


# ---------------------------------------------------------------- outcomes, quantiles and the check


def test_outcomes_up_to_150_cases_and_quantiles_above(world):
    p, fps, entries, stored = world
    b = library.board(entries, p, "a" * 64, fps, stored=stored)
    seen = set()
    for r in b["entries"]:
        if r["kind"] != "forward":
            continue
        frozen = stored[(r["id"], r["version"])]["history"]
        for panel, full in ((r["history"], frozen), (r["since_added"], r["since_added"])):
            assert (panel["outcomes"] is None) != (panel["quantiles"] is None)
            if panel["outcomes"] is not None:
                seen.add("outcomes")
                assert len(panel["outcomes"]) == panel["n"] <= library.OUTCOMES_MAX
                if not panel["too_few"]:
                    assert sum(o["hit"] for o in panel["outcomes"]) == panel["hits"]
                    moves = pd.Series([o["move"] for o in panel["outcomes"]])
                    assert abs(moves.median() - full["median"]) < 1e-3
                assert [o["date"] for o in panel["outcomes"]] == sorted(o["date"] for o in panel["outcomes"])
            else:
                seen.add("quantiles")
                q = panel["quantiles"]
                assert panel["n"] > library.OUTCOMES_MAX and q["at"] == list(range(0, 101, 5)) and len(q["values"]) == 21
                assert q["values"] == sorted(q["values"])
                assert (q["values"][5], q["values"][10], q["values"][15]) == (full["p25"], full["median"], full["p75"])
    assert seen == {"outcomes", "quantiles"}          # the sample has a claim with more than 150 history cases
    assert _row(b, "steeper_banks_over")["since_added"]["outcomes"] == []      # n 0: an empty list, not null


def test_case_windows_never_overlap(world):
    """INTERVAL_NOTE's "windows do not overlap", by construction: each case's outcome window starts at or after the
    previous case's closes, in either sample; and load() refuses a min_gap below the horizon."""
    p, fps, entries, stored = world
    b = library.board(entries, p, "a" * 64, fps, stored=stored)
    pos = {d.date().isoformat(): i for i, d in enumerate(p.dates)}
    spec = {e["id"]: e["test_spec"] for e in entries if e["kind"] == "forward"}
    checked = 0
    for r in b["entries"]:
        if r["kind"] != "forward":
            continue
        back = 1 if spec[r["id"]].get("window_from") == "prior_close" else 0
        for panel in (r["history"], r["since_added"]):
            out = panel["outcomes"] or []
            for a, c in pairwise(out):
                assert pos[c["date"]] - back >= pos[a["closes"]]
                checked += 1
        if r["history"]["outcomes"] and r["since_added"]["outcomes"]:
            assert pos[r["since_added"]["outcomes"][0]["date"]] - back >= pos[r["history"]["outcomes"][-1]["closes"]]
    assert checked > 300


def test_a_min_gap_below_the_horizon_refuses_the_file(tmp_path):
    text = library.PATH.read_text()
    one = 'horizon = 20, expect = "over" }'
    assert one in text
    bad = tmp_path / "bad.toml"
    bad.write_text(text.replace(one, 'horizon = 20, min_gap = 5, expect = "over" }', 1))
    with pytest.raises(library.LibraryError, match="min_gap below the horizon"):
        library.load(bad)
    ok = tmp_path / "ok.toml"
    ok.write_text(text.replace(one, 'horizon = 20, min_gap = 25, expect = "over" }', 1))
    assert library.load(ok)


def test_the_history_block_copies_the_frozen_row_and_reproduces_it(world):
    p, fps, entries, stored = world
    b = library.board(entries, p, "a" * 64, fps, stored=stored)
    for r in b["entries"]:
        if r["kind"] != "forward":
            continue
        h, frozen = r["history"], stored[(r["id"], r["version"])]
        assert h["sample"] == "history" and h["frozen_at"] == frozen["added"] and h["check"] == library.CHECK_OK
        assert h["check_key"] == library.CHECK_KEY_OK == "ok"
        for k in ("n", "hits", "hit_rate", "too_few", "base_n", "base_rate", "base_label"):
            assert h[k] == frozen["history"][k]
        for block, rows in h["by_regime"].items():
            for x, f in zip(rows, frozen["history"]["by_regime"][block]):
                assert {k: x[k] for k in f} == f
                assert x["hits"] == (None if f["hit_rate"] is None else round(f["hit_rate"] * f["n"]))
    assert all(r.get("history") is None for r in library.board(entries, p, "a" * 64, fps)["entries"])


def test_a_history_that_does_not_reproduce_shows_no_outcomes(world):
    p, fps, entries, stored = world
    e = next(x for x in entries if x["id"] == "oil_up_energy_over")
    row = json.loads(json.dumps(stored[(e["id"], 1)]))
    row["history"]["hits"] += 1
    h = library.history_block(e, row, p, fps)
    assert h["outcomes"] is None and h["quantiles"] is None and h["hits"] == row["history"]["hits"]
    n, hits = row["history"]["n"], row["history"]["hits"]
    assert h["check"] == (f"history list differs from the frozen version (frozen: n {n}, hits {hits}; tonight: n {n}, "
                          f"hits {hits - 1})")
    assert h["check_key"] == library.HISTORY_DIFFERS_KEY == "history_differs"


def test_a_regime_count_off_its_frozen_rate_is_never_shown(world):
    p, fps, entries, stored = world
    e = next(x for x in entries if x["id"] == "cpi_hot_2y_up")
    row = json.loads(json.dumps(stored[(e["id"], 1)]))
    bucket = next(x for x in row["history"]["by_regime"]["policy"] if not x["too_few"])
    bucket["hit_rate"] = round(bucket["hit_rate"] + 0.3 / bucket["n"], 4)     # between two counts
    h = library.history_block(e, row, p, fps)
    got = next(x for x in h["by_regime"]["policy"] if x["id"] == bucket["id"])
    assert got["hits"] is None and got["ci50"] is None and got["ci95"] is None
    assert h["outcomes"] is None and h["check"].startswith("a regime count cannot be recovered from its frozen rate")
    assert f"policy {bucket['label']}: n {bucket['n']}, rate {bucket['hit_rate']}" in h["check"]
    assert h["check_key"] == library.REGIME_UNRECOVERABLE_KEY == "regime_unrecoverable"
    other = [x for b, rows in h["by_regime"].items() if b != "policy" for x in rows if not x["too_few"]]
    assert other and all(x["hits"] is not None for x in other)


def test_a_history_that_cannot_be_recomputed_says_so(world, monkeypatch):
    p, fps, entries, stored = world
    e = next(x for x in entries if x["id"] == "cpi_hot_2y_up")

    def broken(*_a, **_k):
        raise ValueError("no panel")

    monkeypatch.setattr(library, "_history_cases", broken)
    h = library.history_block(e, stored[(e["id"], 1)], p, fps)
    assert h["n"] == stored[(e["id"], 1)]["history"]["n"] and h["outcomes"] is None
    assert h["check"] == library.HISTORY_NOT_RECOMPUTED == "history not recomputed tonight"   # the error is logged
    assert h["check_key"] == library.NOT_RECOMPUTED_KEY == "not_recomputed"


def test_the_check_key_is_the_first_problem_the_check_names(world):
    """check_key (the planner, 2026-12-05, P2v): a stable key beside the unchanged `check` text, one of CHECK_KEYS,
    for the first problem the text names when it names more than one."""
    p, fps, entries, stored = world
    e = next(x for x in entries if x["id"] == "cpi_hot_2y_up")
    row = json.loads(json.dumps(stored[(e["id"], 1)]))
    row["history"]["hits"] += 1
    bucket = next(x for x in row["history"]["by_regime"]["policy"] if not x["too_few"])
    bucket["hit_rate"] = round(bucket["hit_rate"] + 0.3 / bucket["n"], 4)
    h = library.history_block(e, row, p, fps)
    assert h["check"].startswith("history list differs") and "; a regime count cannot be recovered" in h["check"]
    assert h["check_key"] == library.HISTORY_DIFFERS_KEY
    # CHECK_KEYS fixes the order once: the order `check` names the problems in, and the key is the first.
    assert library.CHECK_KEYS == ("ok", "first_prints_differ", "not_recomputed", "history_differs",
                                  "regime_unrecoverable")
    assert h["check"].index("history list differs") < h["check"].index("a regime count cannot be recovered")


def test_the_check_key_is_ok_exactly_when_the_check_text_is_ok(world, monkeypatch):
    """The planner (2026-12-05): the page lets the key decide alone when it is present, so on every history block
    history_block can produce, check_key == "ok" if and only if check == "ok": every board entry tonight, and each
    problem alone and in every combination (first prints, not recomputed or differs, regime)."""
    import itertools

    p, fps, entries, stored = world
    seen = []
    for r in library.board(entries, p, "a" * 64, fps, stored=stored)["entries"]:
        if r.get("history"):
            seen.append(r["history"])
    e = next(x for x in entries if x["id"] == "cpi_hot_2y_up")
    good = stored[(e["id"], 1)]

    def broken(*_a, **_k):
        raise ValueError("no panel")

    real_cases = library._history_cases
    for differs, recompute_fails, regime_off, prints_off in itertools.product([False, True], repeat=4):
        row = json.loads(json.dumps(good))
        if differs:
            row["history"]["hits"] += 1
        if regime_off:
            b = next(x for x in row["history"]["by_regime"]["policy"] if not x["too_few"])
            b["hit_rate"] = round(b["hit_rate"] + 0.3 / b["n"], 4)
        kw = {}
        if prints_off:
            rows = [{"series": s, "release_date": r.released, "period": r.observed, "value": float(r.value),
                     "vintage_date": r.released, "created_at": "2026-12-01T00:00:00+00:00"}
                    for s, df in fps.items() for r in df.itertuples()]
            row["created_at"] = "2026-12-02T00:00:00+00:00"
            row["history"][library.FIRST_PRINTS_READ] = {"CPILFESL": 1}
            kw = {"first_print_rows": rows}
        monkeypatch.setattr(library, "_history_cases", broken if recompute_fails else real_cases)
        h = library.history_block(e, row, p, fps, **kw)
        seen.append(h)
        expect = [k for k, on in ((library.FIRST_PRINTS_DIFFER_KEY, prints_off),
                                  (library.NOT_RECOMPUTED_KEY, recompute_fails),
                                  (library.HISTORY_DIFFERS_KEY, differs and not recompute_fails),
                                  (library.REGIME_UNRECOVERABLE_KEY, regime_off)) if on]
        assert h["check_key"] == (expect[0] if expect else "ok"), (expect, h["check"])
        assert len(h["check"].split("; ")) >= len(expect)          # the text still names every problem
    assert len(seen) > 16
    assert all((h["check_key"] == "ok") == (h["check"] == "ok") for h in seen)
    assert all(h["check_key"] in library.CHECK_KEYS for h in seen)


# ---------------------------------------------------------------- evidence and funds


def test_evidence_labels_count_cases_only():
    ev = library.evidence
    assert ev({"n": 19}, {"n": 0})["label"] == "too few cases, not yet tested since added"
    assert ev({"n": 20}, {"n": 1})["label"] == "thin history, few cases since added"
    assert ev({"n": 59}, {"n": 19})["label"] == "thin history, few cases since added"
    assert ev({"n": 60}, {"n": 20}) == {"history": "long history", "since_added": "tested since added",
                                        "label": "long history, tested since added"}
    assert ev(None, {"n": 3}) == {"history": None, "since_added": "few cases since added",
                                  "label": "few cases since added"}
    assert ev(None, None)["label"] is None


def test_watch_entries_have_no_evidence_or_funds_and_the_rubric_has_words_for_them(world):
    p, fps, entries, stored = world
    b = library.board(entries, p, "a" * 64, fps, stored=stored)
    for r in b["entries"]:
        if r["kind"] != "forward":
            assert r["evidence"] is None and r["funds"] is None
    rub = b["evidence_rubric"]
    assert rub["watch_text"] == "Watched, not scored: no forward test is defined for this entry."
    assert rub["joiner"] == ", " and rub["history"] == library.EVIDENCE_HISTORY
    assert b["interval_note"] == library.INTERVAL_NOTE and b["base_rate_note"] == library.BASE_RATE_NOTE


def test_funds_are_the_tickers_a_spec_names():
    f = library.funds
    assert f({"conditions": [{"series": "return_20d:USO"}], "target": "XLE", "benchmark": "SPY"}) == {
        "target": "XLE", "benchmark": "SPY", "conditions": ["USO"]}
    assert f({"conditions": [{"series": "ratio_chg_20d:HYG/IEF"}], "target": "IWM", "benchmark": "SPY"}) == {
        "target": "IWM", "benchmark": "SPY", "conditions": ["HYG", "IEF"]}
    assert f({"conditions": [{"series": "surprise:CPILFESL"}], "target": "macro:DGS2"}) == {
        "target": None, "benchmark": None, "conditions": []}
    assert f({"conditions": [{"series": "macro:VIXCLS"}, {"series": "feature:vix_chg_1d"},
                             {"series": "macro_chg_20d_bp:DFII10"}], "target": "SPY"})["conditions"] == []


# ---------------------------------------------------------------- card_links and release_links


def _card(cid, ticker, *keys):
    return {"id": cid, "ticker": ticker,
            "cause_candidates": {"items": [{"kind": "release", "event_key": k} for k in keys]
                                 + [{"kind": "own_event", "event_key": "EARNINGS", "ticker": ticker}], "more": 0}}


@pytest.fixture(scope="module")
def links():
    return links_example()


def test_release_links_belong_to_the_day(links):
    """Every claim a day's release tests, fired or not, once at board level (not per card): claims released far
    above trend fires; core CPI came out a little above its trend, so the two CPI claims did not, with the size as
    the reason; FOMC is a release no claim reads."""
    b = links["board"]
    assert {"claims_up_2y_down", "oil_up_energy_over", "oil_up_breakevens_up", "oil_up_airlines_under"} <= set(
        b["triggered"])
    got = [(x["key"], x["claim"], x["fired"]) for x in b["release_links"]]
    assert got == [("JOBLESS_CLAIMS", "claims_up_2y_down", True), ("CPI", "cpi_hot_2y_up", False),
                   ("CPI", "cpi_hot_spx_down", False)]
    assert all(set(x) == {"claim", "key", "name", "fired", "reason", "sides_differ"} for x in b["release_links"])
    assert not any(x["sides_differ"] for x in b["release_links"])
    reasons = {x["claim"]: x["reason"] for x in b["release_links"]}
    assert reasons["claims_up_2y_down"] is None
    assert re.fullmatch(r"Core CPI, m/m surprise was [+-]\d\.\d\d typical surprises; the principle needs 1 or more",
                        reasons["cpi_hot_2y_up"])
    assert b["links_note"] == library.LINKS_NOTE and "release_links" in b["links_note"]
    assert not [x for x in b["release_links"] if not x["fired"] and x["reason"] is None]


def test_a_release_link_that_did_not_fire_always_says_why():
    """Every way a release's claim can miss today has a reader's sentence, never a null (the planner, 2026-12-03):
    no reading, no first print, too small a surprise, and a large enough surprise with another condition unmet."""
    sur = {"series": "surprise:ICSA", "op": ">=", "value": 1.0}
    ret = {"series": "return_1d:SPY", "op": "<=", "value": -0.01}
    one, two = {"conditions": [sur]}, {"conditions": [sur, ret]}

    def today(*vals):
        return [{"series": c["series"], "value": v} for c, v in zip(two["conditions"], vals)]

    why = library._release_reason
    assert why(one, ["ICSA"], []) == "Initial jobless claims: no reading stored for today"
    assert why(one, ["ICSA"], today(None)) == (
        "Initial jobless claims: no first print stored for today, so the surprise has no size")
    assert why(one, ["ICSA"], today(0.5)) == (
        "Initial jobless claims surprise was +0.50 typical surprises; the principle needs 1 or more")
    also = f"the principle also needs {library.condition_text(ret)}"
    assert why(two, ["ICSA"], today(2.0, 0.0)) == f"{also}, and that was not met today"
    assert why(two, ["ICSA"], today(2.0, None)) == f"{also}, and that has no reading for today"
    assert why(two, ["ICSA"], today(2.0, -0.02)) == "not every condition of the principle was met at today's close"


def test_card_links_go_only_through_the_cards_own_ticker(links):
    b = links["board"]
    day = links["board"]["asof"]
    got = [(x["card"], x["via"], x["claim"], x["fired"], x["opened"]) for x in b["card_links"]]
    assert ("synthetic-xle", "target", "oil_up_energy_over", True, day) in got
    assert [g for g in got if g[0] == "synthetic-uso"] == [
        ("synthetic-uso", "condition", c, True, None)
        for c in ("oil_up_airlines_under", "oil_up_breakevens_up", "oil_up_energy_over")]
    assert all(x["via"] in library.LINK_VIAS for x in b["card_links"])
    assert all(set(x) == {"card", "claim", "via", "key", "name", "fired", "opened"} for x in b["card_links"])
    order = [(x["card"], library.LINK_VIAS.index(x["via"]), x["claim"]) for x in b["card_links"]]
    cards_at = {c["id"]: i for i, c in enumerate(links["cards"])}
    assert order == sorted(order, key=lambda t: (cards_at[t[0]], t[1], t[2]))


def test_a_target_link_after_an_earlier_firing_is_not_fired_and_says_when(links):
    """UUP jumped three sessions before the last close: dollar_up_gold_down fired then, not today, and its window
    takes in today, so GLD's card links to it with `opened` that day; no condition link on a day it did not fire."""
    b = links["board"]
    assert "dollar_up_gold_down" not in b["triggered"]
    gld = [x for x in b["card_links"] if x["claim"] == "dollar_up_gold_down"]
    assert gld == [{"card": "synthetic-gld", "claim": "dollar_up_gold_down", "via": "target", "key": "GLD",
                    "name": "Gold trust (synthetic)", "fired": False, "opened": gld[0]["opened"]}]
    assert gld[0]["opened"] < b["asof"]


def test_a_release_in_a_cards_items_is_not_a_card_link(world):
    p, fps, entries, stored = world
    fps = released_today(fps, p, "ICSA", float(fps["ICSA"]["value"].max() * 2))
    b = library.board(entries, p, "a" * 64, fps, stored=stored, cards=[_card("spy", None, "JOBLESS_CLAIMS")])
    assert b["card_links"] == [] and b["release_links"] == []          # no releases passed: none listed


def test_the_surprise_size_is_never_rounded_onto_the_threshold():
    assert library._short_of(0.4213, ">=", 1.0) == "+0.42"
    assert library._short_of(0.9996, ">=", 1.0) == "+0.9996"
    assert library._short_of(-0.99999, "<=", -1.0) == "-0.99999"
    assert library._short_of(-0.001, ">=", 1.0) == "+0.00"


def test_claims_not_frozen_are_not_linked(world):
    p, fps, entries, stored = world
    fps = released_today(fps, p, "ICSA", float(fps["ICSA"]["value"].max() * 2))
    keys = ["JOBLESS_CLAIMS"]
    b = library.board(entries, p, "a" * 64, fps, stored=stored, releases=keys,
                      refused={"claims_up_2y_down": "history not frozen yet"})
    assert b["release_links"] == []
    assert library.board(entries, p, "a" * 64, fps, stored=stored, releases=keys)["release_links"][0]["claim"] == (
        "claims_up_2y_down")
    assert library.board(entries, p, "a" * 64, fps, releases=keys)["release_links"] == []     # no stored rows


def test_a_link_list_that_could_not_be_built_is_null_with_its_error(world):
    """[] means looked and found none; null means could not look, with the exception type (the planner, 2026-12-03)."""
    p, fps, entries, stored = world
    b = library.board(entries, p, "a" * 64, fps, stored=stored, cards=[], releases=[])
    assert (b["card_links"], b["card_links_error"], b["release_links"], b["release_links_error"]) == ([], None, [], None)
    b = library.board(entries, p, "a" * 64, fps, stored=stored, cards=[1], release_error="KeyError")
    assert (b["card_links"], b["card_links_error"]) == (None, "AttributeError")
    assert (b["release_links"], b["release_links_error"]) == (None, "KeyError")
    assert b["entries"] == library.board(entries, p, "a" * 64, fps, stored=stored)["entries"]


def test_the_release_keys_are_the_packs_event_keys_the_candidates_rule_allows():
    from mca import boards
    pack = {"date": "2024-12-03", "session": {}, "events_prior": [], "events_today": [
        {"event_key": "CPI", "name": "CPI", "date": "2024-12-03", "time_et": "08:30"},
        {"event_key": "EARN_X", "name": "X earnings", "ticker": "X", "date": "2024-12-03", "time_et": "08:00"},
        {"event_key": "JOBLESS_CLAIMS", "name": "Claims", "date": "2024-12-03", "time_et": "08:30"}]}
    from mca.stats import candidates
    allowed = [e["event_key"] for e in candidates.in_window(pack) if not e.get("ticker")]
    assert boards.release_keys(pack) == allowed


# ---------------------------------------------------------------- today's surprise size is the pack's


def _today_board(world, size=None, item=None, fps=None):
    """The links world's day: core CPI's first print sized about 0.55 by the stored first prints, and the pack's
    surprises item for it (`size`, or `item` as given) as today_sizes."""
    p, base_fps, entries, stored = world
    fps = base_fps if fps is None else fps
    day = p.dates[-1]
    cpi = fps["CPILFESL"]
    fps = released_today(fps, p, "CPILFESL", float(cpi[cpi["released"] < day]["value"].tail(3).mean()) + 0.05)
    it = item if item is not None else {"series": "CPILFESL", "released": str(day.date()), "size": size,
                                        "n_history": 40, "typical": 0.09}
    cards = [{"id": "synthetic-spy", "ticker": "SPY", "cause_candidates": {"items": [], "more": 0}}]
    return day, fps, library.board(entries, p, "s" * 64, fps, stored=stored, cards=cards, releases=["CPI"],
                                   today_sizes={"CPILFESL": it})


def _cpi_reading(b, eid="cpi_hot_spx_down"):
    return next(t for t in _row(b, eid)["today_reading"] if t["series"] == "surprise:CPILFESL")


def test_todays_surprise_is_sized_as_the_pack_sized_it(world):
    """The planner (2026-12-03): one release, one size on the page. The pack's size decides today's firing, the
    release link and the number in its reason; the stored first prints' reading is kept beside it (board_value), and
    a condition whose two readings fall on opposite sides of the threshold says so (sides_differ). The case lists
    are not touched: the board's own reading of the day stays on the stored first prints."""
    day, _fps, plain = _today_board(world, size=0.3)
    t = _cpi_reading(plain)
    assert (t["value"], t["source"], t["sides_differ"]) == (0.3, "pack", False)
    assert 0.5 < t["board_value"] < 1                                   # the stored prints' own reading, kept
    links = {x["claim"]: x for x in plain["release_links"]}
    assert links["cpi_hot_spx_down"]["reason"] == (
        "Core CPI, m/m surprise was +0.30 typical surprises; the principle needs 1 or more")
    assert plain["today_size_note"] == library.TODAY_SIZE_NOTE

    _, _, hot = _today_board(world, size=1.5)
    t = _cpi_reading(hot)
    assert (t["value"], t["source"], t["sides_differ"]) == (1.5, "pack", True)
    assert t["board_value"] == _cpi_reading(plain)["board_value"]
    links = {x["claim"]: x for x in hot["release_links"]}
    assert all(links[c]["fired"] and links[c]["reason"] is None and links[c]["sides_differ"]
               for c in ("cpi_hot_2y_up", "cpi_hot_spx_down"))
    assert {"cpi_hot_2y_up", "cpi_hot_spx_down"} <= set(hot["triggered"])
    assert _row(hot, "cpi_hot_spx_down")["triggered_today"] is True
    # The card whose ticker is the claim's target opens today, as the firing does.
    spy = [x for x in hot["card_links"] if x["claim"] == "cpi_hot_spx_down"]
    assert spy == [{"card": "synthetic-spy", "claim": "cpi_hot_spx_down", "via": "target", "key": "SPY",
                    "name": "SPY", "fired": True, "opened": str(day.date())}]
    assert not [x for x in plain["card_links"] if x["claim"] == "cpi_hot_spx_down" and x["opened"] == str(day.date())]
    # The case lists stay on the stored first prints: since_added and history are the same on both boards.
    for eid in ("cpi_hot_2y_up", "cpi_hot_spx_down"):
        assert _row(hot, eid)["since_added"] == _row(plain, eid)["since_added"]
        assert _row(hot, eid)["history"] == _row(plain, eid)["history"]


def test_a_release_with_no_size_says_why_never_no_first_print(world):
    """A pack item with no size carries the reader's reason (typical 0, or too few earlier releases), and so does a
    release the stored first prints cannot size; "no first print stored for today" is only for a release with none
    (the planner, 2026-12-03)."""
    from mca import surprises

    day, _fps, b = _today_board(world, item={"series": "CPILFESL", "released": "x", "size": None, "n_history": 40,
                                             "typical": 0.0})
    t = _cpi_reading(b)
    assert (t["value"], t["reason"]) == (None, surprises.TYPICAL_ZERO)
    links = {x["claim"]: x for x in b["release_links"]}
    assert links["cpi_hot_2y_up"]["reason"] == f"Core CPI, m/m: the surprise has no size ({surprises.TYPICAL_ZERO})"

    # The stored first prints hold 8 earlier prints (5 earlier surprises): released today, with no size.
    p, fps, entries, stored = world
    cpi = fps["CPILFESL"]
    short = dict(fps, CPILFESL=cpi[cpi["released"] < day].tail(8).reset_index(drop=True))
    short = released_today(short, p, "CPILFESL", 0.3)
    b = library.board(entries, p, "s" * 64, short, stored=stored, releases=["CPI"])
    t = _cpi_reading(b)
    assert (t["value"], t["source"], t["reason"]) == (None, "stored first prints", "5 earlier releases, 12 needed")
    links = {x["claim"]: x for x in b["release_links"]}
    assert links["cpi_hot_2y_up"]["reason"] == "Core CPI, m/m: the surprise has no size (5 earlier releases, 12 needed)"
    # No print today at all: as before.
    b = library.board(entries, p, "s" * 64, fps, stored=stored, releases=["CPI"])
    assert _cpi_reading(b)["reason"] == "no release today"
    assert {x["claim"]: x for x in b["release_links"]}["cpi_hot_2y_up"]["reason"] == (
        "Core CPI, m/m: no first print stored for today, so the surprise has no size")


def test_size_reason_in_the_readers_words():
    from mca import surprises

    assert surprises.size_reason(1, None) == "1 earlier release, 12 needed"
    assert surprises.size_reason(0, None) == "0 earlier releases, 12 needed"
    assert surprises.size_reason(11, 0.2) == "11 earlier releases, 12 needed"
    assert surprises.size_reason(40, 0.0) == surprises.TYPICAL_ZERO
    # A release score did size has no "no size" reason: a fixed sentence (the reviewer, 2026-12-03).
    assert surprises.size_reason(40, 0.2) == surprises.SIZED_ELSEWHERE


def test_each_night_logs_both_sizes_of_every_release(world):
    """One line per series released today: the pack's size and the stored first prints', with the gap (the planner,
    2026-12-03: measured from the live rows over a few weeks)."""
    day, fps, b = _today_board(world, size=1.5)
    board_value = _cpi_reading(b)["board_value"]
    (line,) = library.size_pairs({"CPILFESL": {"size": 1.5}}, fps, day)
    assert line == f"surprise CPILFESL: pack 1.5, stored first prints {board_value}, gap {board_value - 1.5:+.2f}"
    assert library.size_pairs({"CPILFESL": {"size": None}}, fps, day) == [
        f"surprise CPILFESL: pack None, stored first prints {board_value}"]
    assert library.size_pairs({"PPIFIS": {"size": 0.4}}, fps, day) == [
        "surprise PPIFIS: pack 0.4, stored first prints None"]


def test_pack_sizes_today_reads_the_days_items_only():
    pack = {"surprises": {"items": [{"series": "ICSA", "released": "2026-12-03", "size": 2.0},
                                    {"series": "CPILFESL", "released": "2026-12-02", "size": 1.0}]}}
    assert library.pack_sizes_today(pack, "2026-12-03") == {"ICSA": pack["surprises"]["items"][0]}
    assert library.pack_sizes_today({}, "2026-12-03") == {}


# ---------------------------------------------------------------- stored words for the page (ask B)


def test_move_is_judged_against_expect_for_every_claim(world):
    """`move` is the target's change, minus the benchmark's for over/under; a hit is move > 0 for up and over and
    move < 0 for down and under, for every claim, relative ones included (the planner, 2026-12-03). expect_words
    names that side."""
    p, fps, entries, stored = world
    b = library.board(entries, p, "a" * 64, fps, stored=stored)
    spec = {e["id"]: e.get("test_spec") for e in library.current(entries)}
    seen = 0
    for r in b["entries"]:
        s = spec[r["id"]]
        if s is None:
            assert r["expect_words"] is None
            continue
        up = s["expect"] in ("up", "over")
        for x in ((r.get("since_added") or {}).get("outcomes") or []) + ((r.get("history") or {}).get("outcomes")
                                                                          or []):
            assert x["hit"] == (x["move"] > 0 if up else x["move"] < 0), (r["id"], x)
            seen += 1
    assert seen > 100
    words = {r["id"]: r["expect_words"] for r in b["entries"]}
    assert words["retail_weak_xly_under"] == "XLY behind SPY" and spec["retail_weak_xly_under"]["expect"] == "under"
    assert words["oil_up_energy_over"] == "XLE ahead of SPY"
    assert words["cpi_hot_2y_up"] == "higher" and words["claims_up_2y_down"] == "lower"


def test_every_tracked_release_has_a_reader_name():
    """release_links' name is the glossary's (explainers.toml), the name the release's explainer shows."""
    from mca import explainers, surprises

    for k in [*surprises.RELEASES, "FOMC"]:
        assert library.release_name(k) == explainers.text()[k]["name"] != k
    assert library.release_name("NOT_A_RELEASE") == "NOT_A_RELEASE"


def test_link_rows_carry_stored_names(links):
    b = links["board"]
    assert {x["key"]: x["name"] for x in b["release_links"]} == {"JOBLESS_CLAIMS": "Weekly jobless claims",
                                                                 "CPI": "Consumer prices (CPI)"}
    names = {x["key"]: x["name"] for x in b["card_links"]}
    assert names["USO"] == "Oil fund (synthetic)" and names["GLD"] == "Gold trust (synthetic)"
    assert names["XLE"] == "XLE"           # no display name: the ticker
    assert set(names) == {"XLE", "GLD", "USO"}


def test_a_since_added_panel_without_p_says_why(world):
    """p_value_reason is null exactly when p_value_vs_base is given; else why (the planner, 2026-12-03). Board only:
    the frozen version rows keep their shape."""
    f = library.p_value_reason
    card = {"p_value_vs_base": None, "too_few": False, "base_rate": 0.5}
    assert f(card | {"p_value_vs_base": 0.2}) is None
    assert f(card | {"too_few": True, "base_rate": 1.0}) == library.P_TOO_FEW == "too few cases to test"
    assert f(card | {"base_rate": None}) == library.P_NO_BASE == "no comparable days"
    assert f(card | {"base_rate": 1.0}) == library.P_BASE_ALL and f(card | {"base_rate": 0.0}) == library.P_BASE_NONE
    p, fps, entries, stored = world
    b = library.board(entries, p, "a" * 64, fps, stored=stored)
    for r in b["entries"]:
        sa = r.get("since_added")
        if sa:
            assert (sa["p_value_vs_base"] is None) == (sa["p_value_reason"] is not None), r["id"]
    for row in stored.values():
        assert "p_value_reason" not in (row["history"] or {})


def test_the_rates_noise_moves_only_the_2_year_yield():
    """sample_panel(rates_noise=True), for web/fixtures/library.json: DGS2 gets daily noise from its own generator,
    T10Y2Y follows it, and every other series is the plain panel's (the plain panel stays the tests' and the golden
    board's)."""
    a, b = sample_panel(), sample_panel(rates_noise=True)
    assert not a.macro["DGS2"].equals(b.macro["DGS2"])
    assert (b.macro["T10Y2Y"] - (b.macro["DGS10"] - b.macro["DGS2"])).abs().max() < 1e-12
    for c in a.macro.columns.drop(["DGS2", "T10Y2Y"]):
        assert a.macro[c].equals(b.macro[c]), c
    assert a.close.equals(b.close)


def test_every_reading_has_a_reader_label(world):
    """A today_reading row's label is the reader's name for its series, never the raw id, and two readings of one
    claim never share one (the planner, 2026-12-03)."""
    p, fps, entries, stored = world
    b = library.board(entries, p, "a" * 64, fps, stored=stored)
    seen = 0
    for r in b["entries"]:
        labels = [t["label"] for t in r.get("today_reading") or []]
        assert len(set(labels)) == len(labels), r["id"]
        for t in r.get("today_reading") or []:
            assert t["label"] != t["series"] and ":" not in t["label"], t
            seen += 1
    assert seen > 20
    assert library.reading_label("surprise:CPILFESL") == "Core CPI, m/m surprise"
    assert library.reading_label("feature:vix_chg_1d") == "VIX, 1-day change"
    assert {library.reading_label(c["series"]) for e in library.current(entries) if e["id"] == "vix_spike_rebound_5"
            for c in e["test_spec"]["conditions"]} == {"VIX", "VIX, 1-day change"}


def test_the_board_says_the_today_size_rule_to_a_reader(world):
    """today_size_note is for code; today_size_text is the page's sentence for the same rule, with no key in it."""
    p, fps, entries, stored = world
    b = library.board(entries, p, "a" * 64, fps, stored=stored)
    assert b["today_size_text"] == library.TODAY_SIZE_TEXT
    keys = ("triggered_today", "release_links", "since_added", "board_value", "sides_differ", "today_reading", "_")
    assert not any(k in b["today_size_text"] for k in keys)


def test_an_up_or_down_claim_with_a_benchmark_is_worded_as_relative():
    """history_test lets up/down take a benchmark, and then judges target minus benchmark exactly as over/under do
    (the same cases, hits and base rate): the words must say so, never "higher" against a relative chart (the
    reviewer, 2026-12-03). A test-only claim: no library claim does this today."""
    from mca.stats import history_test

    p = sample_panel()
    over = next(e for e in library.current(sample_entries()) if e["id"] == "oil_up_energy_over")["test_spec"]
    spec = dict(over) | {"expect": "up"}                 # XLE vs SPY, as an up claim
    history_test.validate(spec)
    keys = ("n", "hits", "hit_rate", "ordinary_hit_rate")
    for plain, rel in (("up", "over"), ("down", "under")):
        a, b = history_test.run(p, spec | {"expect": plain}), history_test.run(p, spec | {"expect": rel})
        assert a["n"] > 0 and {k: a[k] for k in keys} == {k: b[k] for k in keys}
        assert library.expect_words(spec | {"expect": plain}) == library.expect_words(spec | {"expect": rel})
    assert library.expect_words(spec) == "XLE ahead of SPY"
    assert library.expect_words(spec | {"expect": "down"}) == "XLE behind SPY"


# ---------------------------------------------------------------- the board's note


def test_the_board_rewords_a_stored_note_and_never_adds_one(world):
    """The planner (2026-12-03): the nightly board carries an entry's note as library.toml words it tonight, only for
    an entry whose stored version row has a note; the stored row keeps the note it was frozen with (the record)."""
    p, fps, entries, stored = world
    noted = {k for k, row in stored.items() if row.get("note")}
    assert noted and len(noted) < len(stored)               # the sample has entries with a note and without one
    old = dict(stored)
    k0 = sorted(noted)[0]
    k1 = sorted(set(stored) - noted)[0]
    old[k0] = stored[k0] | {"note": "the wording the version was frozen with"}
    by_id = {(e["id"], e["version"]): e for e in library.current(entries)}
    tonight = {k: e | {"note": "a caveat library.toml gained later"} if k == k1 else e for k, e in by_id.items()}
    b = library.board(list(tonight.values()), p, "a" * 64, fps, stored=old)
    for r in b["entries"]:
        k = (r["id"], r["version"])
        if old.get(k, {}).get("note") and tonight[k].get("note"):
            assert r["note"] == tonight[k]["note"]          # tonight's words, not the stored ones
        else:
            assert "note" not in r                          # a note the stored row never had is never added
    assert next(r for r in b["entries"] if (r["id"], r["version"]) == k0)["note"] == by_id[k0]["note"]
    assert old[k0]["note"] == "the wording the version was frozen with"          # the record is not touched
    assert "note" not in next(r for r in b["entries"] if (r["id"], r["version"]) == k1)
    assert library.OPTIONAL_ENTRY == {"note"}
