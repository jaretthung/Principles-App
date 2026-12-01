"""Past cases and the card chart (stats/past_cases.py): stored prices only, as of the pack's day."""

import json
from dataclasses import replace
from itertools import pairwise
from pathlib import Path

import numpy as np
import pandas as pd
import pytest

from mca.brief import cost, writer
from mca.pipeline import run_day
from mca.stats import past_cases as pc
from mca.stats.analogs import move_cut

SEMIS = ["NVDA", "AMD", "AVGO", "QCOM", "MU"]


@pytest.fixture(scope="module")
def semis(panel):
    meta = panel.meta.copy()
    meta.loc[SEMIS, "industry"] = "Semiconductors"
    return replace(panel, meta=meta)


@pytest.fixture(scope="module")
def day(semis, plants):
    asof = plants.chip_crash
    p = semis.asof(asof)
    return p, asof, pc.Cache(p)


def _nvda(day):
    p, asof, cache = day
    return pc.for_card(p, {"ticker": "NVDA", "members": ["NVDA"]}, asof, cache)


def test_cases_are_similar_moves_own_first_then_peers_and_far_apart(day):
    p, asof, cache = day
    past, _ = _nvda(day)
    items = past["items"]
    today = cache.get("NVDA").z[asof]
    rel = [c["relation"] for c in items]
    assert 0 < len(items) <= pc.TOTAL and rel == sorted(rel, key=lambda r: r != "own")
    assert sum(r == "own" for r in rel) <= pc.OWN_MAX + (pc.TOTAL - pc.PEER_MAX)
    assert {c["ticker"] for c in items if c["relation"] != "own"} <= set(SEMIS) - {"NVDA"}
    assert all(c["relation"] == "industry_peer" and c["group"] == "Semiconductors" for c in items if c["relation"] != "own")
    for c in items:                                          # same direction, at least the cut
        assert np.sign(c["move"]["z"]) == np.sign(today) and abs(c["move"]["z"]) >= move_cut(today) - 1e-9
        assert pd.Timestamp(c["date"]) < asof and c["label"] == pc.LABEL and c["cause"] is None
    pos = {d: i for i, d in enumerate(p.dates)}
    idx = sorted(pos[pd.Timestamp(c["date"])] for c in items)
    assert all(b - a >= pc.GAP for a, b in pairwise(idx))   # own or peer, never the same episode twice
    # Own cases: the largest first (no events stored here).
    own = [abs(c["move"]["z"]) for c in items if c["relation"] == "own"]
    assert own == sorted(own, reverse=True)


def test_a_day_with_a_stored_event_comes_first_and_one_event_type_does_not_take_every_slot(semis, plants):
    asof = plants.chip_crash
    p0 = semis.asof(asof)
    cache0 = pc.Cache(p0)
    s = cache0.get("NVDA")
    today = s.z[asof]
    cands = pc._candidates(cache0, "NVDA", today, asof, "own", None)
    pos = {d: i for i, d in enumerate(p0.dates)}
    # Four own days far apart, the smallest ones given earnings.
    far = []
    for c in sorted(cands, key=lambda c: -abs(c["z"])):
        if all(abs(pos[c["date"]] - pos[x["date"]]) >= pc.GAP for x in far):
            far.append(c)
    assert len(far) >= pc.OWN_MAX + 2
    small = far[pc.OWN_MAX:pc.OWN_MAX + 3]          # never among the largest OWN_MAX
    ev = pd.DataFrame([{"event_key": "EARNINGS:NVDA", "name": "NVDA earnings", "date": c["date"], "time_et": "bmo",
                        "ticker": "NVDA"} for c in small])
    p = replace(semis, events=ev).asof(asof)
    own = [c for c in pc.select(p, {"ticker": "NVDA", "members": ["NVDA"]}, asof, pc.Cache(p)) if c["relation"] == "own"]
    with_event = [c for c in own if c["event"]]
    plain = pc.select(p0, {"ticker": "NVDA", "members": ["NVDA"]}, asof, cache0)
    small_days = {c["date"] for c in small}
    assert not small_days & {c["date"] for c in plain if c["relation"] == "own"}   # too small without an event
    # Ranked: the three event days first; spread: the first pass takes one of them and the largest plain day,
    # the second fills the last slot with the next event day. 2, never 1 (no priority) or 3 (no spread).
    assert len(own) == pc.OWN_MAX and len(with_event) == 2
    assert with_event[0]["event"]["event_key"] == "EARNINGS:NVDA"


def test_a_market_day_carries_the_move_net_of_its_benchmark(day):
    _, _, cache = day
    past, _ = _nvda(day)
    spy = cache.get("SPY")
    for c in past["items"]:
        d = pd.Timestamp(c["date"])
        assert c["market_day"] == (abs(spy.z[d]) >= pc.MARKET_Z)
        m = c["move"]
        assert m["benchmark"] == "SOXX" if c["ticker"] in SEMIS else True
        assert m["net_return"] == pytest.approx(m["return"] - m["benchmark_return"])
        w = c["window"]
        assert len(w["benchmark_pct"]) == len(w["pct"]) == len(w["offsets"])
    assert any(c["market_day"] for c in past["items"])


def test_windows_use_only_closes_up_to_the_pack_day_and_grow_without_changing(semis, day):
    _, asof, cache = day
    s = cache.get("NVDA")
    i = s.pos[asof]
    recent = s.close.index[i - 8]
    w = pc.window(s, recent, asof)
    assert w["offsets"] == list(range(-5, 9)) and not w["complete"] and w["sessions_after"] == 8
    assert w["pct"][5] == pytest.approx(round(s.rets[recent] * 100, 2))        # offset 0: the day's own move
    assert pc.window(pc.Cache(semis).get("NVDA"), recent, asof) == w            # later closes exist, never read
    later = semis.asof(semis.dates[semis.dates > asof][15])
    w2 = pc.window(pc.Cache(later).get("NVDA"), recent, later.last_date())
    assert w2["complete"] and w2["offsets"] == list(range(-5, 21)) and w2["pct"][:len(w["pct"])] == w["pct"]
    today = _nvda(day)[0]["today"]
    assert today["offsets"] == list(range(-5, 1)) and today["sessions_after"] == 0


def test_the_outcome_counts_from_the_case_days_close_in_its_usual_swings(day):
    _, _, cache = day
    past, _ = _nvda(day)
    c = next(x for x in past["items"] if x["relation"] == "own")
    s = cache.get("NVDA")
    d = pd.Timestamp(c["date"])
    i = s.pos[d]
    want = (s.close.iloc[i + 5] / s.close.iloc[i] - 1) / s.scale[d]
    assert c["outcome"]["swings_5"] == pytest.approx(round(want, 2)) and c["outcome"]["pending"] is False


def test_the_chart_is_two_years_of_closes_ending_on_the_pack_day_with_its_own_cases_marked(day):
    p, asof, _ = day
    past, ch = _nvda(day)
    assert len(ch["dates"]) == len(ch["closes"]) == pc.CHART_SESSIONS and ch["dates"][-1] == str(asof.date())
    own = [c["date"] for c in past["items"] if c["relation"] == "own"]
    assert ch["markers"] == [d for d in own if d >= ch["dates"][0]]                # only dates on the line
    assert ch["markers"] != own                                                     # this panel has older ones
    assert ch["closes"][-1] == pytest.approx(p.close["NVDA"][asof], rel=1e-3)


def test_a_small_move_has_no_cases_and_says_why(day):
    p, asof, cache = day
    small = next(t for t in ("XLU", "XLP", "XLV", "TLT", "GLD")
                 if cache.get(t) is not None and abs(cache.get(t).z[asof]) < pc.MIN_TODAY)
    past, ch = pc.for_card(p, {"ticker": small, "members": [small]}, asof, cache)
    assert past["items"] == [] and "no similar-move base" in past["note"] and ch["dates"]
    assert pc.for_card(p, {"ticker": None, "members": []}, asof, cache) == (None, None)


def test_the_pack_carries_them_and_the_model_never_sees_them(panel, plants):
    pack = run_day(panel, plants.chip_crash).data_pack()
    with_t = [c for c in pack["cards"] if c.get("ticker")]
    assert with_t and all("past_cases" in c and "chart" in c for c in with_t)
    req = writer.build_requests(pack)
    bare = {**pack, "cards": [{k: v for k, v in c.items() if k not in ("past_cases", "chart")} for c in pack["cards"]]}
    req0 = writer.build_requests(bare)
    for m in cost.PRICES:
        assert cost.estimate(req, m) == cost.estimate(req0, m)               # not one token more
    text = json.dumps([c["body"] for c in req["calls"]])
    assert '\\"past_cases\\"' not in text and '\\"chart\\"' not in text


def test_hindsight_cases_never_reach_the_cause_counts():
    src = Path(pc.__file__).with_name("causes.py").read_text()
    assert "past_cases" not in src and "case_studies" not in src


def test_built_from_a_longer_history_the_card_is_the_same_as_of_its_day(semis, day):
    """Nothing after the pack's day leaks in: a panel that runs on past it gives the same cases, windows,
    outcomes and chart."""
    p, asof, cache = day
    card = {"ticker": "NVDA", "members": ["NVDA"]}
    full = pc.for_card(semis, card, asof, pc.Cache(semis))
    assert semis.last_date() > asof
    assert json.dumps(full, sort_keys=True) == json.dumps(pc.for_card(p, card, asof, cache), sort_keys=True)


def test_only_the_major_releases_make_a_fund_day_an_event_day(semis, plants):
    asof = plants.chip_crash
    p0 = semis.asof(asof)
    d = p0.dates[-30]
    for key, want in (("JOBLESS_CLAIMS", None), ("UMICH_SENTIMENT", None), ("CPI", "CPI"), ("FOMC", "FOMC")):
        ev = pd.DataFrame([{"event_key": key, "name": key, "date": d, "time_et": "08:30", "ticker": None}])
        p = replace(semis, events=ev).asof(asof)
        got = pc._event_on(p, "XLK", d, p.dates[-31], own_releases=True)
        assert (got or {}).get("event_key") == want


def test_the_real_fixture_has_the_shape_the_code_builds_today(panel, plants):
    """web/fixtures/pack-2026-11-24.real.json is a snapshot of a real pack; it must not drift from the shape."""
    real = Path(__file__).resolve().parents[2] / "web" / "fixtures" / "pack-2026-11-24.real.json"
    if not real.exists():
        pytest.skip("no web/ on this branch")
    fixture = json.loads(real.read_text())
    pack = run_day(panel, plants.chip_crash).data_pack()
    card = next(c for c in pack["cards"] if c.get("past_cases", {}).get("items"))
    for c in fixture["cards"]:
        assert set(c["past_cases"]) == set(card["past_cases"]) and set(c["chart"]) == set(card["chart"])
        for item in c["past_cases"]["items"]:
            assert set(item) == set(card["past_cases"]["items"][0])
            assert set(item["window"]) == set(card["past_cases"]["items"][0]["window"])
