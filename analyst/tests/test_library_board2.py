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
            "release_links", "release_links_error"}
V2_FORWARD = {"history", "evidence", "funds"}
V2_WATCH = {"evidence", "funds"}
V2_SINCE = {"sample", "since", "ci50", "ci95", "outcomes", "quantiles"}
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
        for k in new:
            del r[k]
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
    assert h["check"] == "history not recomputed tonight: ValueError: no panel"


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
    assert all(set(x) == {"claim", "key", "fired", "reason"} for x in b["release_links"])
    reasons = {x["claim"]: x["reason"] for x in b["release_links"]}
    assert reasons["claims_up_2y_down"] is None
    assert re.fullmatch(r"Core CPI, m/m surprise was [+-]\d\.\d\d typical surprises; the claim needs 1 or more",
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
        "Initial jobless claims surprise was +0.50 typical surprises; the claim needs 1 or more")
    also = f"the claim also needs {library.condition_text(ret)}"
    assert why(two, ["ICSA"], today(2.0, 0.0)) == f"{also}, and that was not met today"
    assert why(two, ["ICSA"], today(2.0, None)) == f"{also}, and that has no reading for today"
    assert why(two, ["ICSA"], today(2.0, -0.02)) == "not every condition of the claim was met at today's close"


def test_card_links_go_only_through_the_cards_own_ticker(links):
    b = links["board"]
    day = links["board"]["asof"]
    got = [(x["card"], x["via"], x["claim"], x["fired"], x["opened"]) for x in b["card_links"]]
    assert ("synthetic-xle", "target", "oil_up_energy_over", True, day) in got
    assert [g for g in got if g[0] == "synthetic-uso"] == [
        ("synthetic-uso", "condition", c, True, None)
        for c in ("oil_up_airlines_under", "oil_up_breakevens_up", "oil_up_energy_over")]
    assert all(x["via"] in library.LINK_VIAS for x in b["card_links"])
    assert all(set(x) == {"card", "claim", "via", "key", "fired", "opened"} for x in b["card_links"])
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
                    "fired": False, "opened": gld[0]["opened"]}]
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
