"""Past cases and the card chart (stats/past_cases.py): stored prices only, as of the pack's day."""

import json
import logging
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


# Keys added after the real fixture was captured (run 46553781292, commit d23c74d); add here when the code
# grows a key, and empty again once evalpacks re-runs and the fixture is refreshed. The snapshot is never
# edited by hand.
ADDED_SINCE_FIXTURE: dict[str, set] = {"item": set(), "move": set(), "chart": set()}


def test_the_real_fixture_has_the_shape_the_code_builds_today(panel, plants):
    """web/fixtures/pack-2026-11-24.real.json is a snapshot of a real pack; it must not drift from the shape."""
    real = Path(__file__).resolve().parents[2] / "web" / "fixtures" / "pack-2026-11-24.real.json"
    if not real.exists():
        pytest.skip("no web/ on this branch")
    fixture = json.loads(real.read_text())
    pack = run_day(panel, plants.chip_crash).data_pack()
    card = next(c for c in pack["cards"] if c.get("past_cases", {}).get("items"))
    for c in fixture["cards"]:
        assert set(c["past_cases"]) == set(card["past_cases"]) and set(c["chart"]) | ADDED_SINCE_FIXTURE["chart"] == set(card["chart"])
        for item in c["past_cases"]["items"]:
            built = card["past_cases"]["items"][0]
            assert set(item) | ADDED_SINCE_FIXTURE["item"] == set(built)
            assert set(item["move"]) | ADDED_SINCE_FIXTURE["move"] == set(built["move"])
            assert set(item["window"]) == set(card["past_cases"]["items"][0]["window"])


def _gap_day(panel, plants, ticker="XLV", after=10):
    asof = panel.dates[panel.dates > plants.spy_gap][after]
    p = panel.asof(asof)
    return p, asof, pc.Cache(p), plants.spy_gap


def test_a_case_on_a_benchmark_gap_day_is_flagged_and_carries_the_move_net_of_the_index(panel, plants):
    p, asof, cache, d = _gap_day(panel, plants)
    s, spy = cache.get("XLV"), cache.get("SPY")
    c = {"ticker": "XLV", "date": d, "z": float(s.z[d]), "relation": "own", "group": None, "event": None}
    case = pc._case(cache, p, c, asof, spy)
    bc, m = case["benchmark_check"], case["move"]
    assert case["benchmark_gap"] and bc["fund"] == "SPY" and bc["state"] == "gap"
    g = next(g for g in bc["gaps"] if g["offset"] == 0)
    assert g["date"] == str(d.date()) and g["against"] == "members" and g["gap"] == pytest.approx(-0.006, abs=1e-3)
    assert m["index_return"] == pytest.approx(g["index_return"])
    assert m["net_of_index"] == pytest.approx(m["return"] - g["index_return"])
    assert m["net_of_index"] - m["net_return"] == pytest.approx(g["gap"])    # net of SPY is off by the gap
    assert any("SPY closed" in line and "rebuilt from its members" in line and str(d.date()) in line
               for line in bc["lines"])
    # A day in the window, not the case day: flagged, but the case day's own move needs no index stand-in.
    before = p.dates[p.dates.get_loc(d) - 3]
    c2 = {**c, "date": before, "z": float(s.z[before])}
    case2 = pc._case(cache, p, c2, asof, spy)
    assert case2["benchmark_gap"] and [g["offset"] for g in case2["benchmark_check"]["gaps"]] == [3]
    assert case2["move"]["net_of_index"] is None and case2["move"]["index_return"] is None


def test_a_quiet_benchmark_window_is_ok_and_other_benchmarks_are_not_compared(panel, plants):
    p, asof, cache, d = _gap_day(panel, plants)
    s = cache.get("XLV")
    calm = p.dates[p.dates.get_loc(d) - 60]
    bc = pc.bench_check(cache, "SPY", s, calm, asof)
    assert bc["state"] == "ok" and bc["gaps"] == [] and bc["days_compared"] == pc.BEFORE + pc.AFTER + 1
    assert pc.bench_check(cache, "XLK", s, calm, asof) is None          # no index twin: nothing compared
    assert pc.bench_check(cache, "QQQ", s, calm, asof)["state"] == "ok"  # FRED's Nasdaq-100
    # Window days after the pack's day are never read, even when the panel holds them: a gap two sessions on
    # is not known on the pack's day.
    full = pc.Cache(panel)
    i = panel.dates.get_loc(plants.spy_gap)
    before, on = panel.dates[i - 5], panel.dates[i - 1]
    bc = pc.bench_check(full, "SPY", full.get("XLV"), before, on)
    assert bc["state"] == "ok" and bc["days_compared"] == pc.BEFORE + 5
    assert pc.bench_check(full, "SPY", full.get("XLV"), before, plants.spy_gap)["state"] == "gap"
    # The member rebuild never reads past the pack's day: later prices (here: noise) leave every verdict as is.
    rng = np.random.default_rng(3)
    noisy = panel.asof(panel.dates[-1])
    later = noisy.close.index > on
    noisy.close = panel.close.copy()
    noisy.close.loc[later] = rng.lognormal(4, 1, size=noisy.close.loc[later].shape)
    cut, cut_noisy = pc.Cache(panel.asof(on)), pc.Cache(noisy.asof(on))
    for d in panel.dates[i - 400:i - 1:7]:
        a = pc.bench_check(cut, "SPY", cut.get("XLV"), d, on)
        b = pc.bench_check(cut_noisy, "SPY", cut_noisy.get("XLV"), d, on)
        assert a == b


def test_without_member_weights_spy_is_checked_against_fred(panel, plants):
    p, asof, _, d = _gap_day(panel, plants)
    q = replace(p, meta=p.meta.drop(columns=["index_weight"]))
    cache = pc.Cache(q)
    bc = pc.bench_check(cache, "SPY", cache.get("XLV"), d, asof)
    g = next(g for g in bc["gaps"] if g["offset"] == 0)
    assert bc["state"] == "gap" and g["against"] == "SP500" and "FRED SP500" in bc["lines"][-1]
    nothing = replace(q, macro=q.macro.drop(columns=["SP500", "NASDAQ100"]))
    cache = pc.Cache(nothing)
    for fund in ("SPY", "QQQ"):                                  # a twin with nothing to compare: unchecked, not ok
        bc = pc.bench_check(cache, fund, cache.get("XLV"), d, asof)
        assert bc["state"] == "unchecked" and bc["days_compared"] == 0 and bc["gaps"] == []


def test_a_case_day_in_a_calm_stretch_carries_the_swing_note(panel, plants):
    p, asof, _, _ = _gap_day(panel, plants, after=0)
    cache = pc.Cache(p)
    s = cache.get("NVDA")
    sc = s.scale.loc[:asof].dropna()
    cut = cache.calm_cut("NVDA", asof)
    assert cut == pytest.approx(np.percentile(sc, pc.SWING_PCTILE))
    early = p.dates[len(p.dates) // 3]                                   # up to the pack's day only
    assert cache.calm_cut("NVDA", early) == pytest.approx(np.percentile(s.scale.loc[:early].dropna(),
                                                                        pc.SWING_PCTILE))
    assert cache.calm_cut("NVDA", early) != pytest.approx(cut)
    calm, busy = sc.idxmin(), sc.idxmax()
    assert pc._swing_note(cache, "NVDA", s, calm, asof) == pc.SWING_NOTE
    assert pc._swing_note(cache, "NVDA", s, busy, asof) is None
    just_above = sc[sc >= cut].idxmin()
    assert pc._swing_note(cache, "NVDA", s, just_above, asof) is None
    short = pc.Cache(p.asof(p.dates[pc.SWING_MIN]))                      # too little history: no note
    assert short.calm_cut("NVDA", p.dates[pc.SWING_MIN]) is None


def _earnings_case(panel, plants, time_et, on_prior=False, actual=1.10, expected=1.00):
    """A past case on XLV's gap day with a stored earnings report (that day, or the prior session)."""
    p, asof, cache, d = _gap_day(panel, plants)
    prev = p.dates[p.dates.get_loc(d) - 1]
    ev = pd.DataFrame([{"event_key": "EARNINGS:XLV", "name": "XLV earnings (Q3 2026)", "date": prev if on_prior else d,
                        "time_et": time_et, "ticker": "XLV", "actual": actual, "expected": expected}])
    p = replace(p, events=ev)
    s = cache.get("XLV")
    event = pc._event_on(p, "XLV", d, prev, own_releases=False)
    c = {"ticker": "XLV", "date": d, "z": float(s.z[d]), "relation": "own", "group": None, "event": event}
    return pc._case(cache, p, c, asof, cache.get("SPY")), d


def test_an_earnings_past_case_carries_eps_against_finnhubs_estimate_and_the_reaction(panel, plants):
    case, d = _earnings_case(panel, plants, "bmo")
    e = case["event"]["earnings"]
    assert (e["eps_actual"], e["eps_estimate"], e["direction"]) == (1.10, 1.00, "beat")
    assert e["label"] == "beat Finnhub's estimate" and e["source"] == "Finnhub earnings calendar"
    assert e["estimate_note"] == "Finnhub's EPS estimate" and e["missing"] is None
    r = e["reaction"]
    assert r["session"] == str(d.date()) and "before the open" in r["note"]
    assert r["return"] == case["move"]["return"] and r["net_return"] == case["move"]["net_return"]
    # Missed, and in line within half a cent (the explainers' rule).
    assert _earnings_case(panel, plants, "bmo", actual=0.90)[0]["event"]["earnings"]["direction"] == "missed"
    assert _earnings_case(panel, plants, "bmo", actual=1.004)[0]["event"]["earnings"]["direction"] == "inline"
    # No estimate stored: no direction, and the page is told why.
    e = _earnings_case(panel, plants, "bmo", expected=None)[0]["event"]["earnings"]
    assert e["direction"] is None and e["label"] is None and e["missing"] == "no estimate stored for this report"


def test_an_earnings_reaction_is_the_first_session_after_the_report(panel, plants):
    # After the prior close: the case day reacted.
    case, d = _earnings_case(panel, plants, "amc", on_prior=True)
    r = case["event"]["earnings"]["reaction"]
    assert r["session"] == str(d.date()) and "after the prior close" in r["note"]
    # During the session (Finnhub's dmh is stored as 12:00).
    r = _earnings_case(panel, plants, "12:00")[0]["event"]["earnings"]["reaction"]
    assert "during the session" in r["note"] and r["return"] is not None
    # After the case day's own close: that day's move came first, so it is not the reaction.
    r = _earnings_case(panel, plants, "amc")[0]["event"]["earnings"]["reaction"]
    assert r["session"] is None and r["return"] is None and "came before the report" in r["note"]


def test_a_release_past_case_has_no_earnings_fields(panel, plants):
    p, _, _, d = _gap_day(panel, plants)
    ev = pd.DataFrame([{"event_key": "CPI", "name": "CPI", "date": d, "time_et": "08:30", "ticker": None,
                        "actual": 0.3, "expected": None}])
    got = pc._event_on(replace(p, events=ev), "XLV", d, None, own_releases=True)
    assert got["event_key"] == "CPI" and "earnings" not in got


def test_the_long_chart_is_the_whole_history_weekly_with_every_similar_day_marked(day):
    p, asof, cache = day
    past, ch = _nvda(day)
    h, s = ch["history"], cache.get("NVDA")
    assert h["freq"] == "weekly" and len(h["dates"]) == len(h["closes"])
    assert h["dates"][0] == str(s.close.index[0].date()) or h["dates"][0] <= str(s.close.index[6].date())
    assert h["dates"][-1] == str(asof.date()) and h["closes"][-1] == pytest.approx(p.close["NVDA"][asof], rel=1e-3)
    assert all(b > a for a, b in pairwise(h["dates"]))
    days = pd.to_datetime(h["dates"])
    assert (days.to_period("W-FRI").value_counts() == 1).all()                    # one point a week
    # Every own similar-move day before today is marked, more than the cases shown; the shown ones name their case.
    similar = pc._candidates(cache, "NVDA", s.z[asof], asof, "own", None)
    assert [m["date"] for m in h["markers"]] == sorted(str(c["date"].date()) for c in similar)
    shown = {c["date"] for c in past["items"] if c["relation"] == "own"}
    assert len(h["markers"]) > len(shown) and shown
    assert {m["case"] for m in h["markers"] if m["case"]} == {f"NVDA:{d}" for d in shown}
    for m in h["markers"]:
        assert m["point"] in h["dates"] and m["point"] >= m["date"]               # the week's point on the line
        assert (pd.Timestamp(m["point"]) - pd.Timestamp(m["date"])).days < 7
    # A small move has no similar days, but still the long line.
    small = next(t for t in ("XLU", "XLP", "XLV", "TLT", "GLD")
                 if cache.get(t) is not None and abs(cache.get(t).z[asof]) < pc.MIN_TODAY)
    _, ch2 = pc.for_card(p, {"ticker": small, "members": [small]}, asof, cache)
    assert ch2["history"]["markers"] == [] and ch2["history"]["dates"]


def test_a_stored_result_is_labelled_by_its_own_source():
    from mca.stats import earnings as eps
    from mca.stats.past_cases import _eps

    fh = _eps({"actual": 2.10, "expected": 1.95, "source": "finnhub"})
    assert fh["label"] == "beat Finnhub's estimate" and fh["source"] == "Finnhub earnings calendar"
    assert fh["source_url"] == "https://finnhub.io/docs/api/earnings-calendar" and fh["eps_note"] == eps.EPS_NOTE
    assert _eps({"actual": 2.10, "expected": 1.95}) == fh          # rows stored before the backfill: Finnhub's
    av = _eps({"actual": 0.80, "expected": 0.95, "source": "alphavantage"})
    assert av["label"] == "missed Alpha Vantage's estimate" and av["source"] == "Alpha Vantage earnings history"
    assert av["source_url"] == "https://www.alphavantage.co/documentation/#earnings"
    assert av["estimate_note"] == "Alpha Vantage's EPS estimate" and "adjusted or GAAP" in av["eps_note"]
    none = _eps({"actual": 0.80, "expected": None, "source": "alphavantage"})
    assert none["direction"] is None and none["label"] is None and none["missing"] == "no estimate stored for this report"
    odd = _eps({"actual": 1.0, "expected": 0.9, "source": "elsewhere"})
    assert odd["label"] == "beat the estimate from elsewhere" and odd["source_url"] is None and odd["eps_note"] is None


def test_an_unconfirmed_report_date_never_makes_a_case_day_an_event_day(semis, plants):
    """The planner (2026-12-03): a stored result dated on or before the quarter end it prints (a calendar-quarter
    name) is not a case's event. Given such rows on three small days, the cases are the cases with no events
    stored; dated after the quarter end, the same rows put their days first, as before."""
    asof = plants.chip_crash
    p0 = semis.asof(asof)
    cache0 = pc.Cache(p0)
    cands = pc._candidates(cache0, "NVDA", cache0.get("NVDA").z[asof], asof, "own", None)
    pos = {d: i for i, d in enumerate(p0.dates)}
    far = []
    for c in sorted(cands, key=lambda c: -abs(c["z"])):
        if all(abs(pos[c["date"]] - pos[x["date"]]) >= pc.GAP for x in far):
            far.append(c)
    small = far[pc.OWN_MAX:pc.OWN_MAX + 3]
    card = {"ticker": "NVDA", "members": ["NVDA"]}

    def picked(months_back: int):
        # The printed end is a month end (a calendar-quarter name): the day's own month, or one before it.
        ends = [c["date"] + pd.offsets.MonthEnd(0) - pd.offsets.MonthEnd(months_back) for c in small]
        ev = pd.DataFrame([{"event_key": "EARNINGS:NVDA", "date": c["date"], "time_et": "bmo", "ticker": "NVDA",
                            "name": f"NVDA earnings (quarter ended {e.date()})"} for c, e in zip(small, ends)])
        p = replace(semis, events=ev).asof(asof)
        return [(c["date"], c["event"]) for c in pc.select(p, card, asof, pc.Cache(p))]

    plain = [(c["date"], c["event"]) for c in pc.select(p0, card, asof, cache0)]
    assert picked(0) == plain                                   # dated on or before the printed end: left out
    confirmed = picked(2)                                       # dated after it: an event day, first
    assert confirmed != plain and sum(e is not None for _, e in confirmed) == 2


def test_a_report_dated_on_a_weekend_never_attaches_to_a_case(panel, plants):
    """Stored results dated on a Saturday or Sunday (BRK-B's releases) match no session: never `day`, and never
    the prior session either, whatever their timing."""
    p, _, _, _ = _gap_day(panel, plants)
    dates = list(p.dates)
    weekends = [d + pd.Timedelta(days=k) for d in dates[-60:] if d.day_of_week == 4 for k in (1, 2)]
    assert weekends
    ev = pd.DataFrame([{"event_key": "EARNINGS:XLV", "name": "XLV earnings", "date": w, "time_et": te,
                        "ticker": "XLV", "actual": 1.0, "expected": 1.0}
                       for w in weekends for te in (None, "amc", "bmo")])
    q = replace(p, events=ev)
    for i in range(len(dates) - 62, len(dates)):
        assert pc._event_on(q, "XLV", dates[i], dates[i - 1], own_releases=False) is None


def test_an_untimed_report_that_day_names_this_day_or_the_next_as_the_first_that_could_react(panel, plants):
    """The planner (2026-12-03): with no time stored, a report on the case day may have come after the close, so the
    note does not claim this day reacted; the numbers stay the case day's. An untimed report on the prior session
    is not matched to the case day at all (conservative: no case is invented)."""
    case, d = _earnings_case(panel, plants, None)
    r = case["event"]["earnings"]["reaction"]
    assert r["note"] == pc.UNTIMED_NOTE == ("reported that day, time not stored: this day or the next session was "
                                            "the first that could react")
    assert r["session"] == str(d.date()) and r["return"] == case["move"]["return"]
    assert _earnings_case(panel, plants, None, on_prior=True)[0]["event"] is None


def test_the_unconfirmed_count_is_logged_once_per_process_in_the_planners_words(semis, plants, monkeypatch, caplog):
    """The reviewer's nit, the planner's wording (2026-12-03): the count is the stored panel's, so it is said once per
    process, not on every day of a replay."""
    monkeypatch.setattr(pc, "_SAID_UNCONFIRMED", False)
    days = semis.dates[-30:-27]
    ev = pd.DataFrame([{"event_key": "EARNINGS:NVDA", "date": d, "time_et": "bmo", "ticker": "NVDA",
                        "name": f"NVDA earnings (quarter ended {(d + pd.offsets.MonthEnd(0)).date()})"} for d in days])
    p = replace(semis, events=ev)
    with caplog.at_level(logging.WARNING, logger=pc.__name__):
        for asof in semis.dates[-3:]:
            pc.attach([], p.asof(asof), asof)
    said = [r.getMessage() for r in caplog.records if r.name == pc.__name__]
    assert said == ["3 stored company results are not used as events (report date not confirmed)"]
