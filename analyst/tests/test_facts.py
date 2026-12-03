"""One test per fact (facts.py): its rendered text, its sign flips (exactly zero included), and the error that
names it when a path it needs is missing. Packs are built by hand, so each expected text is exact."""

import copy

import pytest

from mca.brief import facts
from mca.brief.refs import MINUS, RefError

DAY = "2026-11-27"


def _card(check, detail, cid="c1", ticker="ABC", n=2520, k=2, since="2014-04-22", z=None, **kw):
    lead = {"n_history": n, "n_as_extreme": k, "detail": {"history_since": since, **detail}}
    if z is not None:
        lead["z"] = z
    return {"id": cid, "check": check, "ticker": ticker, "display": ticker, "members": [ticker], "lead": lead, **kw}


def _pack(cards=(), **sections):
    return {"date": DAY, "cards": list(cards), **sections}


def _set(obj, path, value):
    *head, last = path.split(".")
    for k in head:
        obj = obj[int(k)] if isinstance(obj, list) else obj[k]
    if value is _DEL:
        del obj[last]
    else:
        obj[last] = value


_DEL = object()


def text(pack, name):
    return facts.resolve(name, pack).text


def check(name, base, cases, missing):
    """`cases`: [({path: value}, expected text)]; `missing`: a path whose removal makes the fact not exist."""
    for patch, want in cases:
        p = copy.deepcopy(base)
        for path, v in patch.items():
            _set(p, path, v)
        assert text(p, name) == want, patch
    for path in ([missing] if isinstance(missing, str) else missing):
        p = copy.deepcopy(base)
        _set(p, path, _DEL)
        with pytest.raises(RefError, match=rf"fact {name} does not exist today: .*is missing"):
            facts.resolve(name, p)
        # null counts as missing, and a fact that does not exist is not offered to the writer
        p = copy.deepcopy(base)
        _set(p, path, None)
        with pytest.raises(RefError, match=rf"fact {name} does not exist today"):
            facts.resolve(name, p)
        assert name not in {f.name for f in facts.available(p)}


D = "cards.0.lead.detail"


# ------------------------------------------------------------------ size
SIZE = _pack([_card("size", {"return": -0.0202, "typical": 0.002452}, z=-8.21,
                    split={"return": -0.0202, "market": -0.0120, "sector": 0.0010, "leftover": -0.0092,
                           "sector_fund": "XLF", "relation": "explains_flag"},
                    timing={"status": "ok", "move": -0.0202, "reached": {"p50": "2026-11-27T10:50:00-05:00"},
                            "shares": {"overnight": 0.65}})])


def test_fact_size_move():
    check("c1.move", SIZE, [({}, "ABC fell 2.02%"), ({f"{D}.return": 0.0202}, "ABC rose 2.02%"),
                            ({f"{D}.return": 0.0}, "ABC was unchanged"),
                            ({f"{D}.return": 0.00004}, "ABC was unchanged")], f"{D}.return")


def test_fact_size_typical():
    check("c1.typical", SIZE, [({}, "ABC's usual daily swing is about 0.25%")], f"{D}.typical")


def test_fact_size_multiple_is_the_flags_own_z():
    # |z| is measured from the median day, so it is not |return| / typical (8.24 here): the text states z.
    check("c1.multiple", SIZE, [({}, "ABC's fall was 8.2 usual daily swings from its median day"),
                                ({f"{D}.return": 0.0202, "cards.0.lead.z": 8.21},
                                 "ABC's rise was 8.2 usual daily swings from its median day")],
          [f"{D}.return", "cards.0.lead.z"])
    for patch, why in (({f"{D}.return": 0.0}, "no move to compare"),
                       ({"cards.0.lead.z": -0.04}, "lead.z is zero"),
                       ({"cards.0.lead.z": 0.04}, "other side of the median"),
                       ({"cards.0.lead.z": 0.3}, "other side of the median")):
        p = copy.deepcopy(SIZE)
        for path, v in patch.items():
            _set(p, path, v)
        with pytest.raises(RefError, match=why):
            facts.resolve("c1.multiple", p)
    f = facts.resolve("c1.multiple", SIZE)
    assert f.facts[-1] == {"path": "pack.cards[id=c1].lead.z", "value": 8.21, "format": "num1"}


def test_fact_rarity():
    check("c1.rarity", SIZE, [
        ({}, "a move this large in ABC came on only 2 of the past 2,520 trading days, since 2014"),
        ({"cards.0.lead.n_as_extreme": 0}, "a move this large in ABC had no match in the past 2,520 trading days, since 2014"),
        ({"cards.0.lead.n_history": 600, f"{D}.history_since": "2024-01-02"},
         "a move this large in ABC came on only 2 of the past 600 trading days, since 2024"),
    ], ["cards.0.lead.n_history", "cards.0.lead.n_as_extreme", f"{D}.history_since"])


def test_fact_split():
    sp = "cards.0.split"
    check("c1.split", SIZE, [
        ({}, "of ABC's 2.02% fall, the market accounted for 1.20 points and 0.92 were specific to ABC, while its "
             "sector fund XLF pushed 0.10 points the other way"),
        # every sign flipped: a rise
        ({f"{sp}.return": 0.0202, f"{sp}.market": 0.0120, f"{sp}.sector": -0.0010, f"{sp}.leftover": 0.0092},
         "of ABC's 2.02% rise, the market accounted for 1.20 points and 0.92 were specific to ABC, while its "
         "sector fund XLF pushed 0.10 points the other way"),
        # the company's part against the move, and a part of exactly zero
        ({f"{sp}.market": -0.0222, f"{sp}.sector": 0.0, f"{sp}.leftover": 0.0020},
         "of ABC's 2.02% fall, the market accounted for 2.22 points, while its sector fund XLF accounted for "
         "none of it and 0.20 points specific to ABC went the other way"),
        ({f"{sp}.market": -0.0212, f"{sp}.leftover": 0.0},
         "of ABC's 2.02% fall, the market accounted for 2.12 points, while its sector fund XLF pushed 0.10 "
         "points the other way and none was specific to ABC"),
        # all three the same way: "points" said once, and a serial comma so "1.63 and 2.96" cannot misread
        ({f"{sp}.sector": -0.0030, f"{sp}.leftover": -0.0052},
         ("of ABC's 2.02% fall, the market accounted for 1.20 points, its sector fund XLF for 0.30, and 0.52 were "
          "specific to ABC")),
        # no sector fund (an ETF measured only against the market)
        ({f"{sp}.sector_fund": None, f"{sp}.sector": 0.0, f"{sp}.leftover": -0.0082},
         "of ABC's 2.02% fall, the market accounted for 1.20 points and 0.82 were specific to ABC"),
    ], [f"{sp}.return", f"{sp}.market", f"{sp}.leftover"])
    p = copy.deepcopy(SIZE)
    _set(p, f"{sp}.leftover", -0.0050)         # parts no longer add to the return
    with pytest.raises(RefError, match="do not add to the return"):
        facts.resolve("c1.split", p)
    assert "c1.split" not in {f.name for f in facts.available(p)}
    p = copy.deepcopy(SIZE)
    for k in ("return", "market", "sector", "leftover"):
        _set(p, f"{sp}.{k}", 0.0)
    with pytest.raises(RefError, match="no move to split"):
        facts.resolve("c1.split", p)


def test_fact_timing():
    check("c1.timing", SIZE, [
        ({}, "half of ABC's fall was in place by 10:50 a.m. ET"),
        ({"cards.0.timing.move": 0.03}, "half of ABC's rise was in place by 10:50 a.m. ET"),
        ({"cards.0.timing.reached.p50": "overnight"}, "half of ABC's fall was already in place at the open"),
    ], ["cards.0.timing.reached.p50", "cards.0.timing.status"])
    p = copy.deepcopy(SIZE)
    p["cards"][0]["timing"]["status"] = "small_move"
    with pytest.raises(RefError, match="not 'ok'"):
        facts.resolve("c1.timing", p)


def test_fact_open_share():
    t = "cards.0.timing"
    check("c1.open_share", SIZE, [
        ({}, "65% of ABC's fall came before the open"),
        ({f"{t}.move": 0.01}, "65% of ABC's rise came before the open"),
        ({f"{t}.shares.overnight": -0.2}, "before the open, ABC moved the other way, by 20% of ABC's fall"),
        ({f"{t}.shares.overnight": 0.0}, "none of ABC's fall came before the open"),
    ], f"{t}.shares.overnight")


def test_fact_group():
    p = copy.deepcopy(SIZE)
    p["cards"][0]["members"] = ["ABC", "DEF", "GHI"]
    assert text(p, "c1.group") == "ABC was one of 3 instruments flagged together"
    assert facts.resolve("c1.group", p).facts == [{"path": "pack.cards[id=c1].members", "value": 3, "format": "count"}]
    with pytest.raises(RefError, match="flagged alone"):
        facts.resolve("c1.group", SIZE)


# ------------------------------------------------------------------ volume
VOL = _pack([_card("volume", {"ratio_to_20d": 3.9488, "avg_days": 20}, k=1)])


def test_fact_volume():
    check("c1.volume", VOL, [({}, "trading in ABC was 3.9 times its 20-day average"),
                             ({f"{D}.avg_days": 30, f"{D}.ratio_to_20d": 0.42}, "trading in ABC was 0.4 times its 30-day average")],
          [f"{D}.ratio_to_20d", f"{D}.avg_days"])
    assert text(VOL, "c1.rarity") == "trading this heavy in ABC came on only 1 of the past 2,520 trading days, since 2014"


# ------------------------------------------------------------------ own_way
OWN = _pack([_card("own_way", {"driver": "QQQ", "actual": -0.0776, "expected": -0.0063, "residual": -0.0713},
                   ticker="SMH", k=1)],
            glance=[{"ticker": "QQQ", "return": -0.0055}])


def test_fact_own_way_move():
    check("c1.move", OWN, [({}, "SMH fell 7.76%"), ({f"{D}.actual": 0.0776}, "SMH rose 7.76%"),
                           ({f"{D}.actual": 0.0}, "SMH was unchanged")], f"{D}.actual")


def test_fact_own_way_expected():
    check("c1.expected", OWN, [({}, "SMH's usual link to QQQ pointed to a 0.63% fall"),
                               ({f"{D}.expected": 0.0063}, "SMH's usual link to QQQ pointed to a 0.63% rise"),
                               ({f"{D}.expected": 0.0}, "SMH's usual link to QQQ pointed to no change")],
          [f"{D}.expected", f"{D}.driver"])
    assert facts.resolve("c1.expected", OWN).owners == {"SMH", "QQQ"}


def test_fact_own_way_gap():
    check("c1.gap", OWN, [
        ({}, "SMH finished 7.13 percentage points below what its usual link to QQQ implied"),
        ({f"{D}.residual": 0.0713}, "SMH finished 7.13 percentage points above what its usual link to QQQ implied"),
        ({f"{D}.residual": 0.0}, "SMH finished in line with what its usual link to QQQ implied"),
    ], [f"{D}.residual", f"{D}.driver"])


def test_fact_own_way_driver_move():
    check("c1.driver_move", OWN, [({}, "QQQ fell 0.55%"), ({"glance.0.return": 0.0055}, "QQQ rose 0.55%"),
                                  ({"glance.0.return": 0.0}, "QQQ was unchanged")], "glance.0.return")
    p = copy.deepcopy(OWN)
    p["glance"] = []
    p["sector_table"] = [{"ticker": "QQQ", "return": 0.01}]
    assert text(p, "c1.driver_move") == "QQQ rose 1.00%"
    assert facts.resolve("c1.driver_move", p).facts[-1]["path"] == "pack.sector_table[ticker=QQQ].return"
    p["glance"] = [{"ticker": "QQQ", "return": 0.5}, {"ticker": "QQQ", "return": -0.5}]   # ambiguous: skipped
    assert text(p, "c1.driver_move") == "QQQ rose 1.00%"
    p["glance"], p["sector_table"] = [], []
    with pytest.raises(RefError, match="in none of glance, sector_table and movers_by_rarity"):
        facts.resolve("c1.driver_move", p)


def test_fact_own_way_rarity_and_timing():
    p = copy.deepcopy(OWN)
    p["cards"][0]["timing"] = {"status": "ok", "move": -0.07, "reached": {"p50": "overnight"}, "shares": {"overnight": 0.65}}
    assert text(p, "c1.rarity") == ("a gap this large between SMH and what its usual link to QQQ implied came on "
                                    "only 1 of the past 2,520 trading days, since 2014")
    assert text(p, "c1.timing") == ("half of SMH's fall beyond what its usual link to QQQ implied was already in "
                                    "place at the open")
    p["cards"][0]["timing"]["move"] = 0.02
    assert text(p, "c1.open_share") == "65% of SMH's rise beyond what its usual link to QQQ implied came before the open"


# ------------------------------------------------------------------ broken_pair
PAIR = _pack([_card("broken_pair", {"a": "SPY", "b": "TLT", "return_a": -0.0442, "return_b": -0.0425,
                                    "rho_60d": -0.466, "corr_days": 60, "usually": "opposite"},
                    ticker=None, n=2287, k=0, since="2010-04-30")])


def test_fact_pair_moves():
    check("c1.moves", PAIR, [({}, "SPY fell 4.42% and TLT fell 4.25%"),
                             ({f"{D}.return_a": 0.0442, f"{D}.return_b": 0.0}, "SPY rose 4.42% and TLT was unchanged")],
          [f"{D}.return_a", f"{D}.return_b"])
    assert facts.resolve("c1.moves", PAIR).owners == {"SPY", "TLT"}


def test_fact_pair_usual():
    check("c1.usual", PAIR, [
        ({}, f"SPY and TLT usually move in opposite directions, with a correlation of {MINUS}0.47 over the 60 "
             "sessions before today"),
        ({f"{D}.rho_60d": 0.61}, "SPY and TLT usually move together, with a correlation of 0.61 over the 60 sessions "
                                 "before today"),
        ({f"{D}.rho_60d": 0.0}, "SPY and TLT had no correlation over the 60 sessions before today"),
    ], [f"{D}.rho_60d", f"{D}.corr_days"])


def test_fact_pair_rarity():
    check("c1.rarity", PAIR, [
        ({}, "a break this large between SPY and TLT had no match in the 2,287 earlier days on which they had a "
             "steady relationship to break, since 2010"),
        ({"cards.0.lead.n_as_extreme": 3}, "a break this large between SPY and TLT came on only 3 of the 2,287 "
                                           "earlier days on which they had a steady relationship to break, since 2010"),
    ], "cards.0.lead.n_history")


# ------------------------------------------------------------------ streaks
RUN = _pack([_card("streak", {"measure": "run length", "run": -9, "ended_run": 0}, ticker="PM", k=6,
                   split={"return": -0.0397, "market": -0.0346, "sector": 0.0007, "leftover": -0.0058,
                          "sector_fund": "XLP", "relation": "context"})])


def test_fact_streak_run():
    check("c1.run", RUN, [({}, "PM fell for 9 trading days in a row"), ({f"{D}.run": 4}, "PM rose for 4 trading days in a row"),
                          ({f"{D}.run": 1}, "PM rose for 1 trading day in a row"),
                          ({f"{D}.run": 0}, "PM was unchanged today, so it is on no run")], f"{D}.run")
    assert text(RUN, "c1.rarity") == "a run this long in PM came on only 6 of the past 2,520 trading days, since 2014"


def test_fact_streak_ended():
    check("c1.ended", RUN, [({f"{D}.ended_run": 5, f"{D}.run": 1}, "PM's run of 5 down days ended today"),
                            ({f"{D}.ended_run": 3, f"{D}.run": -1}, "PM's run of 3 up days ended today"),
                            ({f"{D}.ended_run": 1, f"{D}.run": 0}, "PM's run of 1 day ended today")], f"{D}.ended_run")
    with pytest.raises(RefError, match="no run ended today"):
        facts.resolve("c1.ended", RUN)


def test_fact_streak_today():
    check("c1.today", RUN, [({}, "PM fell 3.97% today"), ({"cards.0.split.return": 0.0397}, "PM rose 3.97% today"),
                            ({"cards.0.split.return": 0.0}, "PM was unchanged today")], "cards.0.split.return")


DIST = _pack([_card("streak", {"measure": "distance from 200-day average", "distance": 0.3037, "ma_days": 200},
                    ticker="PEP", k=23, since="2015-02-13")])


def test_fact_streak_distance():
    check("c1.distance", DIST, [({}, "PEP closed 30.37% above its 200-day average"),
                                ({f"{D}.distance": -0.3037}, "PEP closed 30.37% below its 200-day average"),
                                ({f"{D}.distance": 0.0}, "PEP closed at its 200-day average"),
                                ({f"{D}.ma_days": 100}, "PEP closed 30.37% above its 100-day average")],
          [f"{D}.distance", f"{D}.ma_days"])
    assert text(DIST, "c1.rarity") == ("a distance this large between PEP and its 200-day average came on only 23 of "
                                       "the past 2,520 trading days, since 2015")


# ------------------------------------------------------------------ fear gauge
FEAR = _pack([_card("fear_gauge", {"vix": 29.094, "vix_change_pct": 0.1099, "expected_change_pct": 0.0401,
                                   "spy_return": -0.0215}, ticker="VIX")])


def test_fact_fear_move():
    check("c1.move", FEAR, [({}, "the VIX rose 11.0% to 29.09"), ({f"{D}.vix_change_pct": -0.08}, "the VIX fell 8.0% to 29.09"),
                            ({f"{D}.vix_change_pct": 0.0}, "the VIX was unchanged at 29.09")],
          [f"{D}.vix_change_pct", f"{D}.vix"])


def test_fact_fear_expected():
    check("c1.expected", FEAR, [
        ({}, "SPY's 2.15% fall would usually lift the VIX by about 4.0%"),
        ({f"{D}.spy_return": 0.0215, f"{D}.expected_change_pct": -0.03}, "SPY's 2.15% rise would usually lower the VIX by about 3.0%"),
        ({f"{D}.spy_return": 0.0, f"{D}.expected_change_pct": 0.0}, "an unchanged SPY would usually leave the VIX about unchanged"),
    ], [f"{D}.spy_return", f"{D}.expected_change_pct"])


# ------------------------------------------------------------------ the pack
PACK = _pack(
    chance={"tests": 514, "flags": 29, "expected": 5.14,
            "by_check": {"size": {"tests": 106, "flags": 18, "expected": 1.06}}},
    glance=[{"ticker": "SPY", "return": -0.0215, "n_history": 2520, "n_as_extreme": 104, "history_since": "2014-04-22"}],
    movers_by_rarity=[{"ticker": "ASML", "return": -0.0916, "n_history": 2520, "n_as_extreme": 1, "history_since": "2014-04-22"}],
    sector_table=[{"ticker": "XLV", "sector": "Health Care", "return": 0.0128, "vs_spy": 0.0342}],
    index_drivers=[{"ticker": "TSM", "weight": 0.0507, "return": -0.0708, "contribution": -0.0036}],
    edges=[{"ticker": "USO", "edge": "52-week low", "close": 112.9}],
    macro_glance={"vix": 29.094, "vix_change": 3.028, "y10": 4.25, "y10_change_bp": 3.4, "y10_as_of": DAY},
    features={"spy_ret_5d": 0.0077, "spy_dist_200d": -0.0425, "curve_2s10s": 0.5478, "hy_oas": 3.773},
    events_today=[{"event_key": "CPI", "name": "CPI", "date": DAY, "time_et": "08:30", "actual": 0.3, "prior": 0.2,
                   "unit": "%"}],
    events_prior=[{"event_key": "EARNINGS:NVDA", "name": "NVDA earnings (Q3 2026)", "date": "2026-11-26",
                   "time_et": "amc", "ticker": "NVDA", "actual": 0.81, "unit": "EPS"}],
    reactions=[{"event_key": "CPI", "ticker": "SPY", "timing": "pre", "r_30m": 0.004, "r_close": -0.0215,
                "r_next_day": None}],
    events_next=[{"event_key": "JOBS", "name": "the jobs report", "date": "2026-12-04", "time_et": "08:30"}],
    session={"half_day": True, "close": "2026-11-27T13:00:00-05:00"},
    news={"check": "partial", "topics": 10, "with_data_today": 7},
    held_back={"AAA": "suspect", "BBB": "suspect"},
)


def test_fact_pack_verdict_and_tests():
    check("pack.verdict", PACK, [({}, "29 checks flagged, against about 5 expected by chance"),
                                 ({"chance.flags": 1, "chance.expected": 0.2}, "1 check flagged, against fewer than 1 expected by chance"),
                                 ({"chance.flags": 0}, "0 checks flagged, against about 5 expected by chance")],
          ["chance.flags", "chance.expected"])
    check("pack.tests", PACK, [({}, "514 checks ran"), ({"chance.tests": 1}, "1 check ran")], "chance.tests")


def test_fact_pack_by_check():
    check("pack.by_check.size", PACK, [({}, "18 of the 106 one-day move checks flagged, against about 1 expected"),
                                       ({"chance.by_check.size.flags": 0}, "0 of the 106 one-day move checks flagged, against about 1 expected")],
          "chance.by_check.size.flags")


def test_fact_pack_glance_and_movers():
    check("pack.glance.SPY.move", PACK, [({}, "SPY fell 2.15%"), ({"glance.0.return": 0.0215}, "SPY rose 2.15%"),
                                         ({"glance.0.return": 0.0}, "SPY was unchanged")], "glance.0.return")
    check("pack.glance.SPY.rarity", PACK, [({}, "a move this large in SPY came on only 104 of the past 2,520 trading days, since 2014")],
          "glance.0.n_as_extreme")
    check("pack.mover.ASML.move", PACK, [({}, "ASML fell 9.16%"), ({"movers_by_rarity.0.return": 0.0}, "ASML was unchanged")],
          "movers_by_rarity.0.return")
    check("pack.mover.ASML.rarity", PACK, [({}, "a move this large in ASML came on only 1 of the past 2,520 trading days, since 2014")],
          "movers_by_rarity.0.history_since")
    assert facts.resolve("pack.glance.SPY.move", PACK).facts == [
        {"path": "pack.glance[ticker=SPY].return", "value": -0.0215, "format": "move"}]


def test_fact_pack_sector():
    check("pack.sector.XLV.move", PACK, [({}, "the Health Care fund XLV rose 1.28%"),
                                         ({"sector_table.0.return": -0.0128}, "the Health Care fund XLV fell 1.28%")],
          ["sector_table.0.return", "sector_table.0.sector"])
    check("pack.sector.XLV.vs_spy", PACK, [({}, "XLV beat SPY by 3.42 percentage points"),
                                           ({"sector_table.0.vs_spy": -0.0342}, "XLV lagged SPY by 3.42 percentage points"),
                                           ({"sector_table.0.vs_spy": 0.0}, "XLV matched SPY")], "sector_table.0.vs_spy")


def test_fact_pack_index_driver():
    i = "index_drivers.0"
    check("pack.index_driver.TSM", PACK, [
        ({}, "TSM fell 7.08% and, at 5.1% of the index, took 0.36 percentage points off the S&P 500"),
        ({f"{i}.return": 0.0708, f"{i}.contribution": 0.0036},
         "TSM rose 7.08% and, at 5.1% of the index, added 0.36 percentage points to the S&P 500"),
        ({f"{i}.return": 0.0, f"{i}.contribution": 0.0},
         "TSM was unchanged and, at 5.1% of the index, made no difference to the S&P 500"),
    ], [f"{i}.return", f"{i}.weight", f"{i}.contribution"])


def test_fact_pack_edge():
    check("pack.edge.USO", PACK, [({}, "USO closed at a 52-week low"), ({"edges.0.edge": "52-week high"}, "USO closed at a 52-week high")],
          "edges.0.edge")


def test_fact_pack_macro():
    check("pack.macro.vix", PACK, [({}, "the VIX closed at 29.09, up 3.03 points"),
                                   ({"macro_glance.vix_change": -3.028}, "the VIX closed at 29.09, down 3.03 points"),
                                   ({"macro_glance.vix_change": 0.0}, "the VIX closed at 29.09, unchanged")],
          ["macro_glance.vix", "macro_glance.vix_change"])
    check("pack.macro.y10", PACK, [
        ({}, "the 10-year Treasury yield ended at 4.25%, up 3 bp"),
        ({"macro_glance.y10_change_bp": -3.4}, "the 10-year Treasury yield ended at 4.25%, down 3 bp"),
        ({"macro_glance.y10_change_bp": 0.3}, "the 10-year Treasury yield ended at 4.25%, unchanged"),
        # not the pack's day, and this pack holds no count for the change (no display): the day named, no session
        # claimed (the planner, 2026-12-03; was ", as of November 26, 2026")
        ({"macro_glance.y10_as_of": "2026-11-26"},
         "the 10-year Treasury yield ended at 4.25% on November 26, 2026, up 3 bp from the previous stored value"),
    ], ["macro_glance.y10", "macro_glance.y10_change_bp"])


def test_fact_pack_features():
    check("pack.features.spy_5d", PACK, [({}, "SPY rose 0.77% over the past 5 sessions"),
                                         ({"features.spy_ret_5d": -0.0077}, "SPY fell 0.77% over the past 5 sessions"),
                                         ({"features.spy_ret_5d": 0.0}, "SPY was unchanged over the past 5 sessions")],
          "features.spy_ret_5d")
    check("pack.features.spy_200d", PACK, [({}, "SPY closed 4.25% below its 200-day average"),
                                           ({"features.spy_dist_200d": 0.0425}, "SPY closed 4.25% above its 200-day average"),
                                           ({"features.spy_dist_200d": 0.0}, "SPY closed at its 200-day average")],
          "features.spy_dist_200d")
    # the curve's day is the 2-year's (the hy_oas unit): PACK stores no 2-year, so this one does
    two = copy.deepcopy(PACK)
    two["macro_glance"] |= {"y2": 3.7, "y2_change_bp": 1.0, "y2_as_of": DAY}
    check("pack.features.curve", two, [({}, "the 10-year yield sits 0.55 percentage points above the 2-year"),
                                        ({"features.curve_2s10s": -0.3}, "the 10-year yield sits 0.30 percentage points below the 2-year"),
                                        ({"features.curve_2s10s": 0.0}, "the 10-year yield sits level with the 2-year")],
          "features.curve_2s10s")
    # level and day from macro_glance (the hy_oas unit; was features.hy_oas, which the fact no longer reads)
    hy = copy.deepcopy(PACK)
    hy["macro_glance"] |= {"hy_oas": 3.773, "hy_oas_as_of": DAY}
    check("pack.features.hy_oas", hy, [({}, "high-yield bond spreads stand at 377 bp"),
                                       ({"features.hy_oas": 9.0}, "high-yield bond spreads stand at 377 bp"),
                                       ({"macro_glance.hy_oas_as_of": "2026-11-26"},
                                        "high-yield bond spreads stood at 377 bp on November 26, 2026")], [])
    assert [x["path"] for x in facts.resolve("pack.features.hy_oas", hy).facts] == ["pack.macro_glance.hy_oas"]


def test_fact_pack_event_time():
    check("pack.event.CPI.time", PACK, [({}, "CPI was scheduled for 8:30 a.m. ET"),
                                        ({"events_today.0.time_et": "bmo"}, "CPI was scheduled for before the open")],
          "events_today.0.time_et")
    assert text(PACK, "pack.event.EARNINGS:NVDA.time") == ("NVDA earnings (Q3 2026) was scheduled for after the close "
                                                           "on November 26, 2026")


def test_fact_pack_event_value():
    check("pack.event.CPI.value", PACK, [
        ({}, "CPI came in at 0.30%, against 0.20% the month before"),
        ({"events_today.0.actual": -0.1, "events_today.0.prior": None}, f"CPI came in at {MINUS}0.10%"),
        ({"events_today.0.actual": 0.0}, "CPI came in at 0.00%, against 0.20% the month before"),
        ({"events_today.0.event_key": "CPI", "events_today.0.unit": None}, "CPI came in at 0.30, against 0.20 the month before"),
    ], "events_today.0.actual")
    assert text(PACK, "pack.event.EARNINGS:NVDA.value") == "NVDA earnings (Q3 2026) reported earnings per share of 0.81"
    p = copy.deepcopy(PACK)
    p["events_today"][0]["event_key"] = "NEW_RELEASE"
    assert text(p, "pack.event.NEW_RELEASE.value") == "CPI came in at 0.30%, against 0.20% previously"


def test_fact_pack_event_reaction():
    r = "reactions.0"
    check("pack.event.CPI.reaction.SPY.30m", PACK, [
        ({}, "SPY rose 0.40% from the close before CPI to 30 minutes into the session that followed it"),
        ({f"{r}.timing": "during", f"{r}.r_30m": -0.004}, "SPY fell 0.40% from the close before CPI to 30 minutes after it"),
        ({f"{r}.r_30m": 0.0}, "SPY was unchanged from the close before CPI to 30 minutes into the session that followed it"),
    ], f"{r}.r_30m")
    p = copy.deepcopy(PACK)
    p["reactions"][0]["timing"] = "post"
    with pytest.raises(RefError, match="no 30-minute window"):
        facts.resolve("pack.event.CPI.reaction.SPY.30m", p)
    check("pack.event.CPI.reaction.SPY.day", PACK, [
        ({}, "SPY fell 2.15% from the close before CPI to the close of the first session that traded on it")], f"{r}.r_close")
    with pytest.raises(RefError, match="r_next_day is missing"):     # a window not closed yet
        facts.resolve("pack.event.CPI.reaction.SPY.next_day", PACK)


def test_fact_pack_next_event():
    check("pack.next_event.JOBS", PACK, [
        ({}, "the jobs report is due on Friday, December 4, 2026, at 8:30 a.m. ET"),
        ({"events_next.0.time_et": "amc"}, "the jobs report is due on Friday, December 4, 2026, after the close"),
        # 12-09: an event our data lists with no time is still due that day; the fact says only that no time is
        # given (it does not claim none was announced, nor guess before the open or after the close)
        ({"events_next.0.time_et": None}, "the jobs report is due on Friday, December 4, 2026 (time not given)"),
        ({"events_next.0.time_et": ""}, "the jobs report is due on Friday, December 4, 2026 (time not given)"),
    ], ["events_next.0.date", "events_next.0.name"])


def test_fact_pack_next_groups_the_events_due_at_the_same_time():
    p = copy.deepcopy(PACK)
    jobs = p["events_next"][0]
    p["events_next"] = [jobs, {**jobs, "event_key": "JOLTS", "name": "job openings"},
                        {**jobs, "event_key": "EARNINGS:DE", "name": "DE earnings", "time_et": "bmo"},
                        {**jobs, "event_key": "GDP", "name": "GDP", "date": "2026-12-07"}]
    f = facts.resolve("pack.next", p)
    assert f.text == ("the jobs report and job openings are due on Friday, December 4, 2026, at 8:30 a.m. ET; "
                      "DE earnings is due before the open the same day; GDP is due on Monday, December 7, 2026, "
                      "at 8:30 a.m. ET")
    assert len([x for x in f.facts if x["path"].endswith(".name")]) == 4
    assert facts.resolve("pack.next", PACK).text == "the jobs report is due on Friday, December 4, 2026, at 8:30 a.m. ET"
    p["events_next"] = []
    with pytest.raises(RefError, match="nothing scheduled"):
        facts.resolve("pack.next", p)


def test_fact_pack_next_keeps_an_event_with_no_time_given():
    """12-09: one next event with no time_et (an earnings report whose hour our calendar does not give) made
    pack.next not exist, while the watch_next description still pointed the writer at it. Untimed events are
    grouped by date like timed ones, and the fact still exists."""
    p = copy.deepcopy(PACK)
    jobs = p["events_next"][0]
    orcl = {**jobs, "event_key": "EARNINGS:ORCL", "name": "ORCL earnings", "time_et": None}
    p["events_next"] = [jobs, {**jobs, "event_key": "JOLTS", "name": "job openings"}, orcl,
                        {**orcl, "event_key": "EARNINGS:ADBE", "name": "ADBE earnings"},
                        {**orcl, "event_key": "GDP", "name": "GDP", "date": "2026-12-07"}]
    f = facts.resolve("pack.next", p)
    assert f.text == ("the jobs report and job openings are due on Friday, December 4, 2026, at 8:30 a.m. ET; "
                      "ORCL earnings and ADBE earnings are due the same day (time not given); "
                      "GDP is due on Monday, December 7, 2026 (time not given)")
    assert len([x for x in f.facts if x["path"].endswith(".name")]) == 5
    assert not any(x["path"].endswith(".time_et") and x["path"].startswith("pack.events_next[2]") for x in f.facts)
    offered = {x.name for x in facts.available(p)}
    assert {"pack.next", "pack.next_event.EARNINGS:ORCL", "pack.next_event.JOBS"} <= offered
    assert facts.resolve("pack.next_event.EARNINGS:ORCL", p).text == \
        "ORCL earnings is due on Friday, December 4, 2026 (time not given)"
    # an untimed event listed first, or between two timed ones on its date: it goes last within the date, so the
    # date's clauses stay together and "the same day" always follows the clause that names the date
    p["events_next"] = [orcl, jobs]
    assert facts.resolve("pack.next", p).text == ("the jobs report is due on Friday, December 4, 2026, at 8:30 a.m. "
                                                  "ET; ORCL earnings is due the same day (time not given)")
    ism = {**jobs, "event_key": "ISM", "name": "ISM manufacturing", "time_et": "10:00"}
    p["events_next"] = [jobs, orcl, ism]
    assert facts.resolve("pack.next", p).text == (
        "the jobs report is due on Friday, December 4, 2026, at 8:30 a.m. ET; ISM manufacturing is due at "
        "10:00 a.m. ET the same day; ORCL earnings is due the same day (time not given)")
    # and so for events listed out of date order
    gdp = {**jobs, "event_key": "GDP", "name": "GDP", "date": "2026-12-07"}
    p["events_next"] = [jobs, gdp, orcl]
    assert facts.resolve("pack.next", p).text == (
        "the jobs report is due on Friday, December 4, 2026, at 8:30 a.m. ET; ORCL earnings is due the same day "
        "(time not given); GDP is due on Monday, December 7, 2026, at 8:30 a.m. ET")
    assert not any(w in facts.resolve("pack.next", p).text for w in ("before the open", "after the close", "None"))
    # only the hour may be missing: an event with no date still makes the fact not exist
    p["events_next"] = [jobs, {**orcl, "date": None}]
    with pytest.raises(RefError, match=r"events_next\[1\]\.date is missing"):
        facts.resolve("pack.next", p)


def test_a_second_mention_of_the_last_instrument_named_is_short():
    sh = facts.shorten
    assert sh("TXN's usual daily swing is about 2.02%", "TXN") == "its usual daily swing is about 2.02%"
    assert sh("a move this large in TXN came on only 5 of the past 2,520 trading days, since 2016", "TXN") == \
        "a move this large came on only 5 of the past 2,520 trading days, since 2016"
    assert sh("a run this long in TXN had no match in the past 2,520 trading days, since 2016", "TXN") == \
        "a run this long had no match in the past 2,520 trading days, since 2016"
    assert sh("half of TXN's fall was in place by 9:40 a.m. ET", "TXN") == "half of its fall was in place by 9:40 a.m. ET"
    long = "16% of XLV's rise beyond what its usual link to SPY implied came before the open"
    assert sh(long, "XLV") == "16% of its rise beyond what its usual link to SPY implied came before the open"
    assert sh(long, "XLV", link_seen=True) == "16% of the gap came before the open"
    assert sh("a gap this large between XLV and what its usual link to SPY implied came on only 7 of", "XLV") == \
        "a gap this large came on only 7 of"
    assert sh("a break this large between SPY and TLT came on only 3", "SPY and TLT") == "a break this large came on only 3"
    assert sh("a distance this large between JNJ and its 200-day average came on only 11", "JNJ") == \
        "a distance this large came on only 11"
    # another instrument's name, or a clause that does not start with the subject, is left alone
    assert sh("XLV rose 2.95%", "XLV") == "XLV rose 2.95%"
    # inside a sentence, a clause led by its subject says "it"
    assert sh("XLU beat SPY by 0.29 percentage points", "XLU", mid_sentence=True) == "it beat SPY by 0.29 percentage points"
    assert sh("XLU's usual daily swing", "XLU", mid_sentence=True) == "its usual daily swing"
    assert sh("TXN's usual daily swing", "TX") == "TXN's usual daily swing"


def test_fact_pack_session_news_held_back():
    check("pack.session.early_close", PACK, [({}, "the market closed early, at 1:00 p.m. ET")], "session.close")
    p = copy.deepcopy(PACK)
    p["session"]["half_day"] = False
    with pytest.raises(RefError, match="a full session"):
        facts.resolve("pack.session.early_close", p)
    check("pack.news.coverage", PACK, [({}, "news coverage came back for 7 of 10 topics"),
                                       ({"news.check": "did_not_run", "news.with_data_today": 0}, "news coverage came back for 0 of 10 topics")],
          ["news.with_data_today", "news.topics"])
    p["news"]["check"] = "ran"
    with pytest.raises(RefError, match="every topic"):
        facts.resolve("pack.news.coverage", p)
    assert text(PACK, "pack.held_back") == "2 names were held back for data problems: AAA, BBB"
    p["held_back"] = {"AAA": "x"}
    assert text(p, "pack.held_back") == "1 name was held back for a data problem: AAA"
    p["held_back"] = {}
    with pytest.raises(RefError, match="nothing was held back"):
        facts.resolve("pack.held_back", p)


# ------------------------------------------------------------------ names, leads, the writer's list
def test_unknown_facts_and_formats_are_errors():
    with pytest.raises(RefError, match="no card 'nope'"):
        facts.resolve("nope.move", SIZE)
    with pytest.raises(RefError, match="no such fact"):
        facts.resolve("c1.gap", SIZE)
    with pytest.raises(RefError, match="no such fact"):
        facts.resolve("pack.glance.QQQ.move", PACK)
    from mca.brief import render

    d = {"date": DAY, "headline": "{{fact:c1.move|pct}}", "summary": "x", "watch_next": "", "sources": [],
         "cards": [{"id": "c1", "title": "t", "what_happened": "w", "reported": "", "reading": "e",
                   "basis": "unexplained", "cause_type": "none_found", "channel": "", "channel_sourced": False}]}
    r = render(d, SIZE)
    assert any("a fact takes no format" in p["reason"] for p in r.problems)


def test_every_lead_fact_exists_on_its_kind():
    wide = [_pack([{**_card(k, {}, ticker=None), "display": "market breadth"}]) for k in
            ("under_surface", "news_spike", "data_surprise")]
    for pk in (SIZE, VOL, OWN, PAIR, RUN, DIST, FEAR, *wide):
        c = pk["cards"][0]
        assert facts.lead_name(c, pk) in {f.name for f in facts.available(pk)}, c["check"]
    # with no measure on the card (under_surface) or no facts of their own yet, they lead with rarity, said
    # of their display
    assert [facts.lead_name(w["cards"][0], w) for w in wide] == ["c1.rarity"] * 3
    assert [facts.resolve("c1.rarity", w).text for w in wide] == [
        "a reading this extreme in market breadth came on only 2 of the past 2,520 trading days, since 2014",
        "a reading this extreme in market breadth came on only 2 of the 2,520 earlier days with news coverage on "
        "record, since 2014",
        "a reading this extreme in market breadth came on only 2 of the 2,520 earlier releases on record, since 2014"]


def test_every_fact_lists_the_paths_it_read():
    for pk in (SIZE, VOL, OWN, PAIR, RUN, DIST, FEAR, PACK):
        for f in facts.available(pk):
            assert f.facts and all(set(x) == {"path", "value", "format"} and x["path"].startswith("pack.")
                                   for x in f.facts), f.name


def test_writer_lists_the_available_facts_rendered():
    from mca.brief.writer import facts_text, write_request

    t = facts_text(SIZE)
    assert "- {{fact:c1.move}} (lead): ABC fell 2.02%" in t and "c1.group" not in t
    body = write_request(SIZE)
    assert any(b["text"] == t for b in body["messages"][0]["content"])


# ------------------------------------------------------------------ under the surface (asked when SPY is calm)
CALM = {"spy_return": 0.0012, "spy_z": 0.41}


def _under(subject, detail, value=None, **kw):
    c = _card("under_surface", {**CALM, **detail}, cid="u1", ticker=None, subject=subject,
              display={"market:breadth": "market breadth"}.get(subject, subject), **kw)
    c["members"] = [subject]
    if value is not None:
        c["lead"]["value"] = value
    return c


SECTORS = [{"ticker": t, "sector": n, "return": r} for t, n, r in
           (("XLE", "Energy", 0.021), ("XLK", "Technology", -0.020), ("XLF", "Financials", 0.004))]
BREADTH = _pack([_under("market:breadth", {"share_up": 0.6123, "expected_share_up": 0.5187, "n_stocks": 487},
                        value=0.0936)])
EQW = _pack([_under("market:equal_weight_gap", {"gap": 0.0120})])
SPREAD = _pack([_under("market:sector_spread", {"spread": 0.041, "best": "XLE", "worst": "XLK"})],
               sector_table=SECTORS)


def test_fact_under_surface_calm():
    check("u1.calm", BREADTH, [({}, "SPY rose 0.12%, 0.4 usual daily swings from its median day"),
                               ({f"{D}.spy_return": -0.0012, f"{D}.spy_z": -0.41},
                                "SPY fell 0.12%, 0.4 usual daily swings from its median day")], f"{D}.spy_z")
    for patch in ({f"{D}.spy_z": 0.02}, {f"{D}.spy_z": -0.41}, {f"{D}.spy_return": 0.0}):
        p = copy.deepcopy(BREADTH)
        for k, v in patch.items():
            _set(p, k, v)
        assert "u1.calm" not in {f.name for f in facts.available(p)}, patch


def test_fact_breadth_measure_expected_and_gap():
    check("u1.measure", BREADTH, [({}, "61% of the 487 stocks checked rose")], [f"{D}.share_up", f"{D}.n_stocks"])
    check("u1.expected", BREADTH, [({}, "SPY's 0.12% rise usually comes with about 52% of the stocks checked rising"),
                                   ({f"{D}.spy_return": 0.0},
                                    "an unchanged SPY usually comes with about 52% of the stocks checked rising")],
          f"{D}.expected_share_up")
    above = "the share of stocks rising was 9 percentage points above what SPY's move usually implies"
    check("u1.gap", BREADTH, [({}, above),
                              ({"cards.0.lead.value": -0.0936, f"{D}.share_up": 0.4251},
                               above.replace("above", "below"))], "cards.0.lead.value")


def test_breadth_shows_one_decimal_when_whole_numbers_would_not_add_up():
    # 61.4 - 51.6 = 9.8: whole numbers would show 61 - 52 = 9 beside a gap of 10. One decimal on all three.
    p = copy.deepcopy(BREADTH)
    for k, v in {f"{D}.share_up": 0.614, f"{D}.expected_share_up": 0.516, "cards.0.lead.value": 0.098}.items():
        _set(p, k, v)
    shown = [text(p, f"u1.{n}") for n in ("measure", "expected", "gap")]
    assert shown[0] == "61.4% of the 487 stocks checked rose"
    assert shown[1] == "SPY's 0.12% rise usually comes with about 51.6% of the stocks checked rising"
    assert shown[2] == "the share of stocks rising was 9.8 percentage points above what SPY's move usually implies"
    # a gap that shows as zero, and an expected share that is not a share, are no fact
    for patch, gone in (({f"{D}.expected_share_up": 0.6123, "cards.0.lead.value": 0.0}, {"u1.gap"}),
                        ({f"{D}.expected_share_up": 1.2}, {"u1.measure", "u1.expected", "u1.gap"})):
        q = copy.deepcopy(BREADTH)
        for k, v in patch.items():
            _set(q, k, v)
        assert not gone & {f.name for f in facts.available(q)}, patch


def test_fact_equal_weight_gap():
    check("u1.measure", EQW, [({}, "RSP beat SPY by 1.20 percentage points"),
                              ({f"{D}.gap": -0.012}, "RSP lagged SPY by 1.20 percentage points")], f"{D}.gap")
    p = copy.deepcopy(EQW)
    _set(p, f"{D}.gap", 0.00004)
    assert "u1.measure" not in {f.name for f in facts.available(p)}
    assert facts.lead_name(p["cards"][0], p) == "u1.rarity"


def test_fact_sector_spread():
    want = "the best sector fund, XLE, finished 4.10 percentage points ahead of the worst, XLK"
    check("u1.measure", SPREAD, [({}, want)], [f"{D}.best", f"{D}.spread"])
    f = facts.resolve("u1.measure", SPREAD)
    assert f.owners == {"XLE", "XLK"}
    assert {"pack.sector_table[ticker=XLE].return", "pack.sector_table[ticker=XLK].return"} <= {x["path"] for x in f.facts}
    # no fact: a fund with no row in the pack, a tie for best or worst, a spread that shows as zero
    for patch in ({f"{D}.best": "XLU"}, {"sector_table.2.return": 0.021}, {"sector_table.2.return": -0.020},
                  {"sector_table.0.return": None}, {f"{D}.spread": 0.00004}):
        p = copy.deepcopy(SPREAD)
        for k, v in patch.items():
            _set(p, k, v)
        assert "u1.measure" not in {x.name for x in facts.available(p)}, patch
        assert facts.lead_name(p["cards"][0], p) == "u1.rarity"
    assert facts.lead_name(SPREAD["cards"][0], SPREAD) == "u1.measure"


def test_a_stored_pack_without_the_new_fields_has_no_measure():
    p = copy.deepcopy(BREADTH)
    _set(p, f"{D}.n_stocks", _DEL)
    assert facts.lead_name(p["cards"][0], p) == "u1.rarity"
    assert "u1.expected" in {f.name for f in facts.available(p)}
