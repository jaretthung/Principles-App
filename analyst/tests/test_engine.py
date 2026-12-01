"""The engine on a synthetic market with planted shocks.

Phase 1's gate, in miniature: it flags what we know happened, and it stays
quiet on ordinary days. The same replays run on real data once keys exist
(see `mca replay`).
"""

import json

import numpy as np
import pandas as pd
import pytest

from mca.pipeline import run_day
from mca.report import render
from mca.stats import decompose, flags
from mca.stats.types import CheckResult
from mca.synthetic import CHIPS


def test_chip_crash_is_one_event_led_by_chips(day_results, plants):
    r = day_results[plants.chip_crash]
    lead = r.clusters[0]
    chips_in_lead = {s for s in lead.subjects if s in CHIPS}
    assert lead.lead.subject in CHIPS
    assert len(chips_in_lead) >= 10, lead.subjects
    assert r.chance.verdict == "unusual"
    # Grouping keeps the card count small even with dozens of flags.
    assert len(r.cards) <= 8
    assert r.chance.flags > len(r.clusters)


def test_stocks_and_bonds_falling_together_is_flagged(day_results, plants):
    r = day_results[plants.stock_bond_break]
    pairs = [x for x in r.results if x.check == "broken_pair" and x.subject == "SPY|TLT"]
    assert pairs and pairs[0].flagged
    assert pairs[0].detail["usually"] == "opposite"
    assert r.cards[0]["subject"] == "SPY|TLT"


def test_volume_spike_on_a_normal_price_day(day_results, plants):
    r = day_results[plants.volume_spike]
    vol = next(x for x in r.results if x.check == "volume" and x.subject == plants.volume_ticker)
    size = next(x for x in r.results if x.check == "size" and x.subject == plants.volume_ticker)
    assert vol.flagged and vol.detail["ratio_to_20d"] > 4
    assert not size.flagged


def test_quiet_days_stay_near_chance(day_results, plants):
    for d in plants.quiet:
        r = day_results[d]
        assert r.chance.flags <= 2 * r.chance.expected + 3, (d, r.chance.headline)
        assert r.chance.verdict == "quiet"


def test_expected_count_is_the_sum_of_each_tests_alpha(day_results, plants):
    """Arithmetic only: "expected by chance" adds up each test's alpha. Whether the alphas are honest (ordinary
    days flag about that many) is the calibration baseline's job (calibration/), not this test's."""
    r = day_results[plants.quiet[0]]
    assert r.chance.expected == pytest.approx(sum(x.alpha for x in r.results))
    assert r.chance.tests == len(r.results)
    assert 3 < r.chance.expected < 10


def test_no_look_ahead(panel, plants):
    """The result for a day cannot change when later data changes."""
    d = plants.quiet[0]
    a = run_day(panel, d).data_pack()
    mutated = panel.asof(panel.dates[-1])
    mutated.close = panel.close.copy()
    mutated.close.loc[mutated.close.index > d] *= 3.0
    b = run_day(mutated, d).data_pack()
    assert json.dumps(a, sort_keys=True, default=str) == json.dumps(b, sort_keys=True, default=str)


@pytest.mark.parametrize("day", ["chip_crash", "stock_bond_break"])
def test_no_look_ahead_with_random_noise_after_the_day(panel, plants, day):
    """V5. Replace everything after the day (prices, volume, macro, news, bars) with random noise: the day's pack,
    relationship rows and timings do not move by a single bit."""
    d = getattr(plants, day)
    a = run_day(panel, d, with_relationships=True)
    rng = np.random.default_rng(7)
    noisy = panel.asof(panel.dates[-1])
    later = noisy.close.index > d
    noisy.close = panel.close.copy()
    noisy.close.loc[later] = rng.lognormal(4, 1, size=noisy.close.loc[later].shape)
    noisy.volume = panel.volume.copy()
    noisy.volume.loc[noisy.volume.index > d] = rng.integers(1, 10**8, size=noisy.volume.loc[noisy.volume.index > d].shape)
    if not panel.macro.empty:
        noisy.macro = panel.macro.copy()
        m = noisy.macro.index > d
        noisy.macro.loc[m] = rng.normal(0, 50, size=noisy.macro.loc[m].shape)
    if not panel.news_volume.empty:
        noisy.news_volume = panel.news_volume.copy()
        m = noisy.news_volume.index > d
        noisy.news_volume.loc[m] = rng.random(size=noisy.news_volume.loc[m].shape)
    nxt = panel.dates[panel.dates > d][0]
    idx = pd.date_range(nxt + pd.Timedelta(hours=9, minutes=30), periods=78, freq="5min")
    noisy.intraday = {**panel.intraday, "SPY": pd.DataFrame({c: rng.lognormal(4, 1, 78) for c in
                                                             ("open", "high", "low", "close", "volume")}, index=idx)}
    b = run_day(noisy, d, with_relationships=True)
    dump = lambda r: json.dumps(r.data_pack(), sort_keys=True, default=str)  # noqa: E731
    assert dump(a) == dump(b)
    pd.testing.assert_frame_equal(a.relationship_rows, b.relationship_rows)


def test_edges_leave_out_a_held_back_name(panel, plants):
    """I. A held-back name is never listed at a 52-week high or low: by edges() itself, and in the day's pack."""
    from mca.pipeline import run_day as rd

    d = plants.chip_crash
    p = panel.asof(d)
    listed = set(decompose.edges(p, d)["ticker"])
    assert listed
    t = sorted(listed)[0]
    assert t not in set(decompose.edges(p, d, exclude={t})["ticker"])
    assert t not in {e["ticker"] for e in rd(panel, d, held_back={t: "test"}).data_pack()["edges"]}


def test_split_parts_add_up(panel, plants):
    d = plants.chip_crash
    rets = panel.asof(d).returns()
    sp = decompose.split_move(panel.asof(d), "NVDA", d, rets)
    assert sp["market"] + sp["sector"] + sp["leftover"] == pytest.approx(sp["return"])
    assert sp["sector_fund"] == "SOXX"
    assert sp["sector"] < -0.03  # most of the crash is the chip group, not NVDA itself


def test_index_drivers_rank_by_contribution(day_results, plants):
    dr = day_results[plants.chip_crash].drivers
    assert not dr.empty
    c = dr["contribution"].abs().to_numpy()
    assert np.all(c[:-1] >= c[1:])
    assert np.allclose(dr["contribution"], dr["weight"] * dr["return"])


def test_cluster_joins_checks_on_same_ticker():
    rets = pd.DataFrame({"A": [0.0, -0.05]}, index=pd.bdate_range("2024-01-01", periods=2))
    mk = lambda check, subj, tail: CheckResult(check, subj, -0.05, -5, 1 - tail, 1000, -1, 0.01, True)
    cl = flags.cluster_flags([mk("size", "A", 0.001), mk("volume", "A", 0.002), mk("fear_gauge", "VIX", 0.003)],
                             rets, rets.index[-1])
    assert len(cl) == 2
    assert {len(c.members) for c in cl} == {2, 1}


def test_report_renders(day_results, plants):
    txt = render(day_results[plants.chip_crash])
    assert "flags today" in txt and "ANOMALY CARDS" in txt and "SECTORS" in txt
    assert "HISTORICAL ANALOGS" in txt
    quiet = render(day_results[plants.quiet[1]])
    assert "A quiet day is a valid result" in quiet


def test_data_pack_is_json(day_results, plants):
    pack = day_results[plants.stock_bond_break].data_pack()
    s = json.dumps(pack, allow_nan=False)
    assert pack["chance"]["flags"] == day_results[plants.stock_bond_break].chance.flags
    assert len(json.loads(s)["analogs"]["days"]) == 15


def test_suspect_moves_are_held_back(panel, plants):
    from mca.pipeline import run_day

    p = panel.asof(panel.dates[-1])
    p.close = panel.close.copy()
    d = plants.quiet[2]
    p.close.loc[d:, "AAPL"] = p.close.loc[d:, "AAPL"] / 4  # an unadjusted 4-for-1 split
    r = run_day(p, d)
    assert "AAPL" in set(r.suspects["ticker"])
    assert not any(x.subject == "AAPL" and x.flagged for x in r.results)


def test_a_split_error_outside_the_universe_is_screened_and_never_ranked(panel, plants):
    # index_drivers and movers_by_rarity rank every S&P 500 member, so the screen covers them too.
    from mca.pipeline import run_day

    p = panel.asof(panel.dates[-1])
    p.close, p.meta = panel.close.copy(), panel.meta.copy()
    d = plants.quiet[2]
    t = next(m for m in p.sp500_members() if m != "AAPL")
    p.meta.loc[t, "in_universe"] = False
    assert t not in p.tickers() and t in p.sp500_members()
    p.close.loc[d:, t] = p.close.loc[d:, t] / 4
    r = run_day(p, d)
    assert t in set(r.suspects["ticker"])
    pack = r.data_pack()
    assert t not in {m["ticker"] for m in pack["movers_by_rarity"]}
    assert t not in {m["ticker"] for m in pack["index_drivers"]}
    assert t not in {e["ticker"] for e in pack["edges"]}


def _with_weekend_crypto(panel):
    """The real store: BTC trades every day, so Saturday and Sunday rows exist with only BTC filled."""
    from mca.panel import Panel

    days = pd.date_range(panel.close.index[0], panel.close.index[-1], freq="D")
    close = panel.close.reindex(days)
    volume = panel.volume.reindex(days)
    weekend = days[days.day_of_week >= 5]
    btc = panel.close["BTC-USD"].reindex(days).interpolate()
    close.loc[weekend, "BTC-USD"] = btc.loc[weekend]
    volume.loc[weekend, "BTC-USD"] = 1.0
    return Panel(close=close, volume=volume, macro=panel.macro, meta=panel.meta, events=panel.events)


def test_weekend_crypto_rows_do_not_blank_monday(panel, plants):
    """2020-03-16 and 2024-08-05 were Mondays: a Sunday BTC row made every stock's Monday return NaN."""
    from mca.pipeline import run_day

    wk = _with_weekend_crypto(panel)
    assert (wk.dates.day_of_week < 5).all()  # only trading days survive
    monday = next(d for d in reversed(panel.dates[:-60]) if d.day_of_week == 0)
    assert np.isfinite(wk.returns().at[monday, "SPY"])
    assert wk.returns().at[monday, "SPY"] == pytest.approx(panel.returns().at[monday, "SPY"])
    a, b = run_day(panel, monday), run_day(wk, monday)
    assert b.chance.tests >= 0.95 * a.chance.tests


def test_data_pack_carries_counted_rarity(day_results, plants):
    pack = day_results[plants.chip_crash].data_pack()
    rows = pack["glance"] + pack["sector_table"] + pack["movers_by_rarity"]
    assert rows
    for row in rows:
        assert {"n_history", "n_as_extreme", "history_since"} <= set(row)
    for c in pack["cards"]:
        for chk in [c["lead"], *c.get("member_checks", [])]:
            n, k = chk["n_history"], chk["n_as_extreme"]
            assert isinstance(k, int) and 0 <= k <= n
            # The count agrees with the stored percentile: no more than the share above, ties aside.
            assert k >= round((1 - chk["percentile"]) * n - 1e-9)


def test_rarity_phrase_uses_counted_days():
    from mca.report import rarity_phrase

    base = {"n_history": 2520, "history_since": "2016-06-01", "z": -6.0}
    assert rarity_phrase({**base, "percentile": 0.9998, "n_as_extreme": 0}).startswith(
        "the most extreme of the 2,520 days on record (since 2016)")
    assert "as extreme on 3 of the past 2,520 days (about 1 in 840)" in rarity_phrase(
        {**base, "percentile": 0.9988, "n_as_extreme": 3})
    # Older packs without the count: a near-record never rounds up to 100.0%.
    assert "99.9%" in rarity_phrase({"percentile": 0.9997, "n_history": 10_000, "z": 5.0})


def test_card_ids_are_slugs_unique_and_stable(day_results, panel, plants):
    import re

    from mca.pipeline import run_day

    for res in day_results.values():
        ids = [c["id"] for c in res.cards]
        assert len(set(ids)) == len(ids)
        assert all(re.fullmatch(r"[a-z0-9]+(-[a-z0-9]+)*", i) for i in ids), ids
    again = run_day(panel, plants.chip_crash)
    assert [c["id"] for c in again.cards] == [c["id"] for c in day_results[plants.chip_crash].cards]


def test_card_id_clashes_get_suffixes():
    from mca.pipeline import assign_card_ids, card_slug

    assert card_slug("broken_pair", "XLK|IGV") == "broken-pair-xlk-igv"
    assert card_slug("streak", "NOW:200d") == "streak-now-200d"
    cards = [{"check": "size", "subject": s} for s in ["BRK.B", "BRK-B", "brk b"]] + [{"check": "size", "subject": "BRK.B-2"}]
    assign_card_ids(cards)
    assert [c["id"] for c in cards] == ["size-brk-b", "size-brk-b-2", "size-brk-b-3", "size-brk-b-2-2"]


def test_named_busy_day_scores_busy(panel, plants):
    from mca.pipeline import run_day

    res = run_day(panel, plants.busy)
    assert res.chance.verdict == "busy", (res.chance.flags, res.chance.expected)


def test_cards_rank_by_the_count_they_show(day_results):
    for res in day_results.values():
        shown = [c["lead"]["n_as_extreme"] / c["lead"]["n_history"] for c in res.cards]
        assert shown == sorted(shown), shown


def test_card_evidence_says_whether_it_explains_the_flag(day_results):
    """Today's split explains a size or own-way flag; under a volume or streak flag it is context."""
    seen = set()
    for r in day_results.values():
        for c in r.data_pack()["cards"]:
            assert c["flag_measures"]
            for key in ("split", "similar_trigger"):
                ev = c.get(key)
                if not ev:
                    continue
                want = "explains_flag" if c["check"] in ("size", "own_way") else "context"
                assert ev["relation"] == want and ev["about"] == "today's one-day move"
                seen.add(ev["relation"])
    assert "explains_flag" in seen


def test_similar_trigger_lists_cases_and_counts_every_match(day_results):
    from mca.pipeline import SHOWN_CASES

    seen = 0
    for r in day_results.values():
        asof = r.date.date().isoformat()
        for c in r.data_pack()["cards"]:
            st = c.get("similar_trigger")
            if not st:
                continue
            seen += 1
            assert st["n_matches"] >= len(st["dates"]) == len(st["cases"]) and len(st["dates"]) <= SHOWN_CASES
            assert st["first_date"] <= st["dates"][0] and [k["date"] for k in st["cases"]] == st["dates"]
            assert st["outcomes"]["1"]["analogs"]["n"] <= st["n_matches"]
            for k in st["cases"]:
                assert set(k["returns"]) == {"1", "5", "20", "60"} and k["date"] < asof
    assert seen


def test_case_returns_are_null_until_the_window_ends():
    import pandas as pd
    from mca.stats import analogs

    close = pd.Series([100.0, 101, 102, 103, 104], index=pd.bdate_range("2024-01-01", periods=5))
    out = analogs.cases(close, close.index[[1, 3]], close.index[-1], horizons=(1, 5))
    assert out[0] == {"date": "2024-01-02", "returns": {"1": 102 / 101 - 1, "5": None}}
    assert out[1]["returns"] == {"1": 104 / 103 - 1, "5": None}


def test_news_section_names_topics_without_data(panel, plants):
    from dataclasses import replace

    from mca.data.gkg import CITATION, NOT_COVERED, THEME_MAP
    from mca.pipeline import news_status

    d = plants.quiet[0]
    assert news_status(panel, d)["missing_today"] == list(THEME_MAP)  # the synthetic panel has no news
    topics = list(THEME_MAP)
    nv = pd.DataFrame({t: [1.0, 1.0] for t in topics[:-1]}, index=[panel.dates[panel.dates.get_loc(d) - 1], d])
    nv[topics[-1]] = [1.0, float("nan")]  # fetched before, not today
    st = news_status(replace(panel, news_volume=nv), d)
    assert st["missing_today"] == [topics[-1]] and st["with_data_today"] == len(topics) - 1
    assert topics[-1] in st["note"] and st["check"] == "partial" and "would not show" in st["note"]
    assert news_status(panel, d)["check"] == "did_not_run"
    # Topics with no theme code are named in every pack and in the note, and the citation is an object.
    assert st["not_covered"] == list(NOT_COVERED)
    assert st["note"].endswith("recession, export controls, Taiwan, AI spending and bank stress are not measured at all "
                               "(no news theme of their own), so no flag there means nothing.")
    assert "not measured at all" in st["note"] and st["citation"] == CITATION
    assert set(st["citation"]) == {"text", "url"} and st["citation"]["url"].startswith("https://")
    full = news_status(replace(panel, news_volume=nv.fillna(1.0)), d)
    assert full["check"] == "ran" and full["missing_today"] == [] and "not measured at all" in full["note"]


def _floats(o, skip=("data_quality", "held_back")):
    if isinstance(o, dict):
        for k, v in o.items():
            if k not in skip:
                yield from _floats(v, skip)
    elif isinstance(o, list):
        for v in o:
            yield from _floats(v, skip)
    elif isinstance(o, float):
        yield o


def _records_of(o, t):
    """Every dict in the pack that is about ticker t."""
    if isinstance(o, dict):
        if t in (o.get("ticker"), o.get("a"), o.get("b"), o.get("sector_fund"), o.get("driver")):
            yield o
        for k, v in o.items():
            if k not in ("data_quality", "held_back"):
                yield from _records_of(v, t)
    elif isinstance(o, list):
        for v in o:
            yield from _records_of(v, t)


@pytest.mark.parametrize("held", ["XLV", "SMH", "SPY"])
def test_a_held_back_name_reaches_no_part_of_the_day(panel, plants, held):
    """H. One held-back set and one blanked panel: today's move of a held-back name appears nowhere in the
    pack (cards, splits, glance, sector table, drivers, movers, co-movement, features, reactions, benchmark,
    edges) and in no relationship row; it is listed in data_quality and held_back."""
    from mca.pipeline import run_day

    d = plants.chip_crash
    r_today = float(panel.close[held].pct_change(fill_method=None).loc[d])
    res = run_day(panel, d, with_relationships=True, held_back={held: "test: held back"})
    pack = res.data_pack()
    assert pack["held_back"] == {held: "test: held back"}
    assert held in {q["ticker"] for q in pack["data_quality"]}
    assert not any(abs(x - r_today) < 1e-12 for x in _floats(pack)), "today's return leaked"
    for rec in _records_of(pack, held):
        for k in ("return", "return_a" if rec.get("a") == held else "", "return_b" if rec.get("b") == held else ""):
            assert rec.get(k) is None, (k, rec)
    assert all(held not in (c.get("members") or []) and c.get("ticker") != held for c in pack["cards"])
    # without the hold the same day does show it
    free_res = run_day(panel, d, with_relationships=True)
    assert any(abs(x - r_today) < 1e-12 for x in _floats(free_res.data_pack()))
    # Relationship rows hold correlations over a window ending today: for a held-back name, today's
    # return must not enter them, so each differs from the unheld run's (or is missing).
    key = ["a", "b", "window"]
    held_rows = res.relationship_rows
    free_rows = free_res.relationship_rows
    mine = free_rows[(free_rows["a"] == held) | (free_rows["b"] == held)]
    assert held == "XLV" or not mine.empty     # XLV is in no tracked pair on this panel
    both = mine.merge(held_rows, on=key, how="left", suffixes=("_free", "_held"))
    same = (both["correlation_free"] - both["correlation_held"]).abs() < 1e-12
    assert not same.any(), both[same]


def _bars_for(day, tickers, rng, level=None):
    idx = pd.date_range(pd.Timestamp(day) + pd.Timedelta(hours=9, minutes=30), periods=78, freq="5min")
    out = {}
    for t in tickers:
        px = (level[t] if level is not None else rng.lognormal(4, 1)) * np.cumprod(1 + rng.normal(0, 0.001, 78))
        out[t] = pd.DataFrame({"open": px, "high": px * 1.001, "low": px * 0.999, "close": px,
                               "volume": rng.integers(1, 10**6, 78).astype(float)}, index=idx)
    return out


@pytest.mark.parametrize("day", ["chip_crash", "stock_bond_break"])
def test_no_look_ahead_in_any_tickers_later_bars_or_later_events(panel, plants, day):
    """G4-4. Every ticker's bars after the day, and the outcomes (actual and expected) of events after the day,
    replaced with noise: the day's pack and relationship rows do not move by a single bit.
    The day's own bars and events (and the prior session's) are the same in both panels, so the event
    reactions, which read bars, are measured. (Card timing is attached later, from the store's bars for the
    day alone: jobs.attach_timing.)"""
    from dataclasses import replace as dc_replace

    d = pd.Timestamp(getattr(plants, day))
    rng = np.random.default_rng(11)
    tickers = list(panel.close.columns)
    prev, nxt, nxt2 = panel.dates[panel.dates < d][-1], *panel.dates[panel.dates > d][:2]
    today_bars = _bars_for(d, tickers, rng, level=panel.close.loc[prev])
    ev = pd.DataFrame([
        {"id": 1, "event_key": "CPI", "name": "Consumer Price Index", "date": d, "time_et": "08:30",
         "actual": 0.4, "expected": 0.3, "prior": 0.2, "unit": "%"},
        {"id": 2, "event_key": "FOMC", "name": "FOMC decision", "date": d, "time_et": "14:00",
         "actual": 4.5, "expected": 4.5, "prior": 4.75, "unit": "%"},
        {"id": 3, "event_key": "NVDA_EARNINGS", "name": "NVDA earnings", "date": prev, "time_et": "amc",
         "actual": 0.8, "expected": 0.7, "prior": None, "unit": "USD"},
        {"id": 4, "event_key": "JOBS", "name": "Employment Situation", "date": nxt, "time_et": "08:30",
         "actual": 150.0, "expected": 180.0, "prior": 200.0, "unit": "K"},
        {"id": 5, "event_key": "PPI", "name": "Producer Price Index", "date": nxt2, "time_et": "08:30",
         "actual": 0.1, "expected": 0.2, "prior": 0.3, "unit": "%"},
    ])
    base = dc_replace(panel, events=ev, intraday={t: b.copy() for t, b in today_bars.items()})
    noisy_bars = {t: pd.concat([today_bars[t], _bars_for(nxt, [t], rng)[t], _bars_for(nxt2, [t], rng)[t]])
                  for t in tickers}
    noisy_ev = ev.copy()
    later = pd.to_datetime(noisy_ev["date"]) > d
    noisy_ev.loc[later, ["actual", "expected"]] = rng.normal(0, 1000, size=(int(later.sum()), 2))
    noisy = dc_replace(base, events=noisy_ev, intraday=noisy_bars)
    a = run_day(base, d, with_relationships=True)
    b = run_day(noisy, d, with_relationships=True)
    pa, pb = a.data_pack(), b.data_pack()
    assert len(pa["reactions"]) and pa["events_today"] and pa["events_next"]   # the day's events were measured
    # A replay: a later event's actual and its stored consensus (perhaps a later revision) are both blank.
    assert all(e["actual"] is None and e["expected"] is None for e in pa["events_next"])
    dump = lambda pk: json.dumps(pk, sort_keys=True, default=str)
    assert dump(pa) == dump(pb)
    pd.testing.assert_frame_equal(a.relationship_rows, b.relationship_rows)


def test_the_next_events_consensus_is_kept_on_the_live_day_only():
    """G4-4. On the panel's last day (the live run) a future event's consensus is what was known that evening;
    on a replay it may be a later revision, so it is blank. Its actual is blank on both."""
    from mca.panel import Panel

    days = pd.bdate_range("2025-06-02", "2025-06-13")
    close = pd.DataFrame({"SPY": 100.0 + np.arange(len(days))}, index=days)
    ev = pd.DataFrame([{"id": 1, "event_key": "CPI", "date": pd.Timestamp("2025-06-20"), "actual": 0.4,
                        "expected": 0.3}])
    p = Panel(close=close, volume=close * 0 + 1, events=ev)
    live = p.asof(days[-1]).events.iloc[0]
    replay = p.asof(days[-3]).events.iloc[0]
    assert np.isnan(live["actual"]) and live["expected"] == 0.3
    assert np.isnan(replay["actual"]) and np.isnan(replay["expected"])



def test_checks_store_what_their_z_measures_and_the_fields_facts_need(panel, plants):
    """Shape change 10: median and z_days on every check; n_stocks on breadth; event_key and unit on a data
    surprise."""
    from dataclasses import replace

    from mca.config import Thresholds, Windows
    from mca.stats import checks

    day = plants.quiet[0]
    specs = checks.default_specs(Thresholds(), Windows())
    rets = panel.close.pct_change(fill_method=None)
    sized = checks.check_size(panel, day, specs["size"], rets, set())
    assert sized and all({"median", "z_days"} <= set(r.detail) for r in sized)
    assert {r.detail["z_days"] for r in sized} == {specs["size"].z_lookback}
    share, have = checks.breadth_series(panel, rets, counts=True)
    assert 20 <= int(have.at[day]) <= len(panel.tickers()) and np.isfinite(share.at[day])
    # a release with a consensus: 14 monthly releases, the last today
    dates = pd.date_range(end=day, periods=14, freq="28D")
    ev = pd.DataFrame({"event_key": "CPI", "name": "CPI", "date": dates, "actual": np.linspace(0.1, 0.4, 14),
                       "expected": 0.2, "unit": "%"})
    got = checks.check_data_surprises(replace(panel, events=ev), dates[-1], specs["data_surprise"])
    assert len(got) == 1
    d = got[0].detail
    assert d["event_key"] == "CPI" and d["unit"] == "%" and d["z_days"] == 13
    assert d["median"] == pytest.approx(np.median((np.linspace(0.1, 0.4, 14) - 0.2)[:-1]))
