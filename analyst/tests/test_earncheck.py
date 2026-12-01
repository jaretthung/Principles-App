"""Read-only checks of Alpha Vantage's earnings history (earncheck.py, mca earnbackfill --compare): no network."""

import json

import numpy as np
import pandas as pd
import pytest

from mca import earnbackfill as eb
from mca import earncheck as ec


def _av(rows):
    return pd.DataFrame([{"event_key": f"EARNINGS:{t}", "ticker": t, "date": pd.Timestamp(d), "time_et": tm,
                          "actual": a, "expected": e, "source": "alphavantage"} for t, d, tm, a, e in rows])


def _fin(rows):
    return pd.DataFrame([{"event_key": f"EARNINGS:{t}", "ticker": t, "date": pd.Timestamp(d).date(), "time_et": tm,
                          "actual": a, "expected": e, "source": s} for t, d, tm, a, e, s in rows])


def test_compare_finnhub_counts_agreement_per_field_and_lists_differences():
    av = _av([("AAA", "2026-11-18", "amc", 1.20, 1.10),      # same report, Finnhub a day later, timing differs
              ("BBB", "2026-11-20", "bmo", 0.50, 0.45),      # agrees on everything
              ("CCC", "2026-11-21", "bmo", 2.00, None),      # no AV estimate
              ("DDD", "2026-06-01", "bmo", 1.00, 1.00)])     # no Finnhub row near it
    fin = _fin([("AAA", "2026-11-19", "bmo", 1.20, 1.104, "finnhub"),
                ("BBB", "2026-11-20", "bmo", 0.501, 0.45, "finnhub"),
                ("CCC", "2026-11-21", "bmo", 2.10, 1.90, "finnhub"),
                ("DDD", "2026-06-02", "bmo", 1.00, 1.00, "alphavantage")])   # not Finnhub: not matched
    r = ec.compare_finnhub(av, fin)
    assert r["matched"] == 3
    assert r["fields"]["date"] == {"agree": 2, "differ": 1, "missing": 0}
    assert r["fields"]["time_et"] == {"agree": 2, "differ": 1, "missing": 0}
    assert r["fields"]["actual"] == {"agree": 2, "differ": 1, "missing": 0}
    assert r["fields"]["expected"] == {"agree": 2, "differ": 0, "missing": 1}
    by = {d["ticker"]: d for d in r["differing"]}
    assert set(by) == {"AAA", "CCC"}
    assert by["AAA"]["av_time_et"] == "amc" and by["AAA"]["finnhub_time_et"] == "bmo"
    assert by["AAA"]["finnhub_date"] == "2026-11-19" and by["CCC"]["finnhub_actual"] == 2.10
    assert ec.compare_finnhub(av, None)["matched"] == 0 and ec.compare_finnhub(pd.DataFrame(), fin)["matched"] == 0


def _closes(days, moves, bench_moves=None):
    """Adjusted closes built from daily returns: {ticker: {date: return}}; every other day returns 0."""
    idx = pd.bdate_range(days[0], days[1])
    data = {}
    for t, m in {**moves, "SPY": bench_moves or {}}.items():
        r = pd.Series(0.0, index=idx)
        for d, v in m.items():
            r[pd.Timestamp(d)] = v
        data[t] = 100 * (1 + r).cumprod()
    return pd.DataFrame(data)


def test_timing_check_picks_the_session_the_timing_implies():
    # AAA reports after the close on Tue 2026-11-17: the reaction is Wed 11-18. BBB before the open on Thu 11-19.
    closes = _closes(("2026-11-10", "2026-11-27"), {"AAA": {"2026-11-18": 0.08}, "BBB": {"2026-11-19": -0.06}},
                     bench_moves={"2026-11-18": 0.01})
    av = _av([("AAA", "2026-11-17", "amc", 1, 1), ("BBB", "2026-11-19", "bmo", 1, 1),
              ("BBB", "2026-11-20", None, 1, 1), ("ZZZ", "2026-11-19", "bmo", 1, 1)])
    r = ec.timing_check(av, closes)
    assert r["untimed"] == 1 and r["no_prices"] == 1
    assert r["names"]["AAA"]["2020s"] == {"reports": 1, "non_session": 0, "implied_wins": 1.0, "flipped_wins": 0.0}
    assert r["names"]["BBB"]["2020s"] == {"reports": 1, "non_session": 0, "implied_wins": 1.0, "flipped_wins": 0.0}
    assert r["decades"]["2020s"]["reports"] == 2


def test_real_timings_beat_their_flip_and_default_filled_ones_do_not():
    # 2000s: the stated timing is a random label (as if filled by default); 2010s: the true one.
    rng = np.random.default_rng(7)
    idx = pd.bdate_range("2000-01-03", "2019-12-31")
    rets = pd.DataFrame({"AAA": rng.normal(0, 0.01, len(idx)), "SPY": rng.normal(0, 0.005, len(idx))}, index=idx)
    rows = []
    for i, d in enumerate(idx[30:-30:40]):
        truth = "amc" if i % 2 else "bmo"
        react = idx[idx.get_loc(d) + (1 if truth == "amc" else 0)]
        rets.loc[react, "AAA"] += 0.08 * (1 if i % 3 else -1)           # the real reaction
        stated = truth if d.year >= 2010 else str(rng.choice(["bmo", "amc"]))
        rows.append(("AAA", d, stated, 1, 1))
    r = ec.timing_check(_av(rows), 100 * (1 + rets).cumprod())["names"]["AAA"]
    assert r["2010s"]["implied_wins"] > 0.9 and r["2010s"]["implied_wins"] - r["2010s"]["flipped_wins"] > 0.5
    assert abs(r["2000s"]["implied_wins"] - r["2000s"]["flipped_wins"]) < 0.25


def test_a_report_dated_on_a_non_session_day_is_counted_apart_and_left_out_of_the_shares():
    # Sat 2026-11-21: before the open and after the close both point at Mon 11-23 against Fri 11-20.
    closes = _closes(("2026-11-10", "2026-11-27"), {"AAA": {"2026-11-18": 0.08, "2026-11-23": 0.05}})
    av = _av([("AAA", "2026-11-17", "amc", 1, 1), ("AAA", "2026-11-21", "bmo", 1, 1),
              ("AAA", "2026-11-22", "amc", 1, 1), ("AAA", "2027-03-01", "bmo", 1, 1)])     # the last: no prices
    r = ec.timing_check(av, closes)
    assert r["names"]["AAA"]["2020s"] == {"reports": 1, "non_session": 2, "implied_wins": 1.0, "flipped_wins": 0.0}
    assert r["decades"]["2020s"]["non_session"] == 2 and r["no_prices"] == 1
    only = ec.timing_check(av.iloc[[1]], closes)["names"]["AAA"]["2020s"]
    assert only == {"reports": 0, "non_session": 1, "implied_wins": None, "flipped_wins": None}


def test_timing_from_keeps_numbers_and_leaves_earlier_times_not_known():
    add = _av([("AAA", "2004-04-20", "bmo", 1.0, 0.9), ("AAA", "2012-04-20", "amc", 1.1, 1.0)])
    x = ec.timing_from(add, 2010)
    assert x["time_et"].tolist() == [None, "amc"] and x["actual"].tolist() == [1.0, 1.1]
    assert x["expected"].tolist() == [0.9, 1.0] and ec.timing_from(add, None) is add


def test_pick_puts_preferred_names_first():
    assert eb.pick(["A", "B", "C", "D"], None, limit=2, day="2026-12-01", prefer={"D", "C"}) == ["C", "D"]
    got = eb.pick(["A", "B", "C", "D"], None, limit=3, day="2026-12-01", prefer={"D"})
    assert got[0] == "D" and len(got) == 3


def test_compare_is_read_only_and_cannot_be_combined_with_write(monkeypatch, capsys, tmp_path):
    from mca import cli

    monkeypatch.setattr(cli, "_store", lambda s: (_ for _ in ()).throw(AssertionError("no store opened")))
    a = type("A", (), {"write": True, "compare": True, "asof": None, "limit": 2, "timing_from": None,
                       "reports": str(tmp_path)})()
    assert cli.cmd_earnbackfill(a, type("S", (), {"alphavantage_key": "k"})()) == 2
    assert "read-only" in capsys.readouterr().out


def test_compare_command_writes_only_its_report(monkeypatch, capsys, tmp_path):
    from mca import cli
    from mca.data import earnhist

    class Store:
        def instruments(self):
            return pd.DataFrame({"asset_class": ["stock", "stock"], "in_universe": [True, True]},
                                index=["AAA", "BBB"])

        def stored_events(self):
            return _fin([("BBB", "2026-11-19", "bmo", 1.0, 0.9, "finnhub")])

        def price_rows(self, tickers, start, end):
            c = _closes(("2026-11-10", "2026-11-27"), {"BBB": {"2026-11-19": 0.05}})
            return (c.stack().rename("adj_close").reset_index().rename(columns={"level_0": "date", "level_1": "ticker"}))

        def insert_events_if_absent(self, df):
            raise AssertionError("never written")

    monkeypatch.setattr(cli, "_store", lambda s: Store())
    monkeypatch.setattr(cli.jobs, "today_et", lambda: pd.Timestamp("2026-12-01").date())
    monkeypatch.setattr(eb, "PAUSE", 0)
    asked = []
    monkeypatch.setattr(earnhist, "av_fetch", lambda t, key: asked.append(t) or {"quarterlyEarnings": [
        {"fiscalDateEnding": "2026-09-30", "reportedDate": "2026-11-19", "reportedEPS": "1.0", "estimatedEPS": "0.9",
         "reportTime": "pre-market"}]})
    a = type("A", (), {"write": False, "compare": True, "asof": None, "limit": 1, "timing_from": None,
                       "reports": str(tmp_path)})()
    assert cli.cmd_earnbackfill(a, type("S", (), {"alphavantage_key": "k"})()) == 0
    assert asked == ["BBB"]                                           # the name with a Finnhub row first
    res = json.loads((tmp_path / "earnbackfill_compare.json").read_text())
    assert res["written"] == 0 and res["finnhub"]["matched"] == 1
    assert res["finnhub"]["fields"]["time_et"] == {"agree": 1, "differ": 0, "missing": 0}
    assert res["prices"]["names"]["BBB"]["2020s"]["implied_wins"] == pytest.approx(1.0)
    assert [p.name for p in tmp_path.iterdir()] == ["earnbackfill_compare.json"]


def _history(seed=3):
    """Prices 1995-2019 for AAA (true timings), BBB (labels the wrong way round), CCC (few reports); and reports."""
    rng = np.random.default_rng(seed)
    idx = pd.bdate_range("1995-01-02", "2019-12-31")
    rets = pd.DataFrame({t: rng.normal(0, 0.01, len(idx)) for t in ("AAA", "BBB", "CCC", "SPY")}, index=idx)
    rows = []
    for t, n, wrong in (("AAA", 60, False), ("BBB", 60, True), ("CCC", 4, False)):
        for i, d in enumerate(idx[40:-40:(len(idx) - 80) // n][:n]):
            truth = "amc" if i % 2 else "bmo"
            rets.loc[idx[idx.get_loc(d) + (1 if truth == "amc" else 0)], t] += 0.08
            stated = {"amc": "bmo", "bmo": "amc"}[truth] if wrong else truth
            rows.append((t, d, stated, 1.0, 1.0))
    rows.append(("DDD", pd.Timestamp("2012-04-20"), "bmo", 1.0, 1.0))           # a name with no prices
    return _av(rows), 100 * (1 + rets).cumprod()


def test_timing_rule_keeps_supported_decades_and_says_why_others_are_not_known():
    fetched, closes = _history()
    out, dec = ec.timing_rule(fetched, fetched, closes, 2000)
    # Kept: AAA after 2000, real timings, enough reports.
    assert dec["AAA"]["2010s"]["kept"] and dec["AAA"]["2000s"]["kept"]
    assert out[(out["ticker"] == "AAA") & (out["date"].dt.year >= 2000)]["time_et"].notna().all()
    # Before --timing-from: not known whatever the evidence.
    assert not dec["AAA"]["1990s"]["kept"] and dec["AAA"]["1990s"]["reason"] == "before --timing-from 2000"
    assert out[(out["ticker"] == "AAA") & (out["date"].dt.year < 2000)]["time_et"].isna().all()
    # Nulled by gap: BBB's labels point at the session before the move.
    assert not dec["BBB"]["2010s"]["kept"] and "does not pick the session" in dec["BBB"]["2010s"]["reason"]
    assert out[out["ticker"] == "BBB"]["time_et"].isna().all()
    # Nulled by small n: CCC has a handful of reports per decade.
    assert all(not v["kept"] and ("fewer than 10" in v["reason"] or "before" in v["reason"])
               for v in dec["CCC"].values())
    # No price history: every timing not known.
    assert dec["DDD"]["2010s"] == {"kept": False, "reason": "no price history for this name", "reports": 0,
                                   "implied_wins": None, "flipped_wins": None}
    assert out[out["ticker"] == "DDD"]["time_et"].isna().all()
    # Only the time changes: dates, EPS and estimates are untouched, and no row is dropped.
    assert len(out) == len(fetched) and (out["actual"] == fetched["actual"]).all()
    assert (out["date"] == fetched["date"]).all()


def test_timing_rule_without_a_year_or_prices():
    fetched, closes = _history()
    out, dec = ec.timing_rule(fetched, fetched, closes, None)
    assert dec["AAA"]["1990s"]["kept"]                                 # no cutoff: the evidence decides
    out, dec = ec.timing_rule(fetched, fetched, None, 2000)
    assert out["time_et"].isna().all() and not any(v["kept"] for d in dec.values() for v in d.values())
    assert ec.timing_rule(pd.DataFrame(), fetched, closes, 2000)[1] == {}


def test_a_decade_straddling_the_year_keeps_only_rows_from_that_year():
    fetched, closes = _history()
    out, dec = ec.timing_rule(fetched, fetched, closes, 2005)
    aaa = out[out["ticker"] == "AAA"]
    assert dec["AAA"]["2000s"]["kept"]
    assert aaa[aaa["date"].dt.year < 2005]["time_et"].isna().all()
    assert aaa[(aaa["date"].dt.year >= 2005)]["time_et"].notna().all()


def test_the_dry_run_prints_the_timing_decisions_and_writes_nothing(monkeypatch, capsys, tmp_path):
    from mca import cli
    from mca.data import earnhist

    fetched, closes = _history()
    long = closes.stack().rename("adj_close").reset_index().rename(columns={"level_0": "date", "level_1": "ticker"})

    class Store:
        def instruments(self):
            return pd.DataFrame({"asset_class": ["stock"], "in_universe": [True]}, index=["AAA"])

        def stored_events(self):
            return pd.DataFrame(columns=["event_key", "date", "source", "ticker"])

        def price_rows(self, tickers, start, end):
            return long[long["ticker"].isin(tickers)]

        def insert_events_if_absent(self, df):
            raise AssertionError("dry run")

    aaa = fetched[fetched["ticker"] == "AAA"]
    answer = {"quarterlyEarnings": [{"fiscalDateEnding": str(d.date()), "reportedDate": str(d.date()),
                                     "reportedEPS": "1.0", "estimatedEPS": "1.0",
                                     "reportTime": {"bmo": "pre-market", "amc": "post-market"}[tm]}
                                    for d, tm in zip(aaa["date"], aaa["time_et"], strict=True)]}
    monkeypatch.setattr(cli, "_store", lambda s: Store())
    monkeypatch.setattr(cli.jobs, "today_et", lambda: pd.Timestamp("2026-12-01").date())
    monkeypatch.setattr(eb, "PAUSE", 0)
    monkeypatch.setattr(earnhist, "av_fetch", lambda t, key: answer)
    a = type("A", (), {"write": False, "compare": False, "asof": None, "limit": 1, "timing_from": 2000,
                       "reports": str(tmp_path)})()
    assert cli.cmd_earnbackfill(a, type("S", (), {"alphavantage_key": "k"})()) == 0
    out = capsys.readouterr().out
    assert "AAA: 1990s not known (before --timing-from 2000); 2000s kept" in out
    res = json.loads((tmp_path / "earnbackfill.json").read_text())
    assert res["written"] == 0 and res["timing_from"] == 2000 and res["timing"]["AAA"]["2010s"]["kept"]
    assert 0 < res["timed"] < res["to_add"]
    assert res["names"]["AAA"]["timed"] < 1.0                          # per-name share after the rule


def test_missing_benchmark_prices_are_named_as_such():
    fetched, closes = _history()
    out, dec = ec.timing_rule(fetched, fetched, closes.drop(columns="SPY"), 2000)
    assert out["time_et"].isna().all()
    assert dec["AAA"]["2010s"]["reason"] == "no SPY prices to measure the move against"
    assert ec.timing_rule(fetched, fetched, None, 2000)[1]["AAA"]["2010s"]["reason"].startswith("no SPY")


def test_names_fetches_exactly_those_tracked_names_and_refuses_others(monkeypatch, capsys, tmp_path):
    from mca import cli
    from mca.data import earnhist

    class Store:
        def instruments(self):
            return pd.DataFrame({"asset_class": ["stock"] * 3, "in_universe": [True] * 3}, index=["AAA", "BBB", "CCC"])

        def stored_events(self):
            return pd.DataFrame(columns=["event_key", "date", "source", "ticker"])

        def price_rows(self, tickers, start, end):
            return pd.DataFrame(columns=["ticker", "date", "adj_close"])

    asked = []
    monkeypatch.setattr(cli, "_store", lambda s: Store())
    monkeypatch.setattr(cli.jobs, "today_et", lambda: pd.Timestamp("2026-12-01").date())
    monkeypatch.setattr(eb, "PAUSE", 0)
    monkeypatch.setattr(earnhist, "av_fetch", lambda t, key: asked.append(t) or {"quarterlyEarnings": []})
    a = type("A", (), {"write": False, "compare": False, "asof": None, "limit": 25, "timing_from": 2000,
                       "names": "CCC,AAA", "reports": str(tmp_path)})()
    assert cli.cmd_earnbackfill(a, type("S", (), {"alphavantage_key": "k"})()) == 0
    assert asked == ["CCC", "AAA"]
    asked.clear()
    a.names = "AAA,AAA, AAA,CCC"                                         # a repeated name is fetched once
    assert cli.cmd_earnbackfill(a, type("S", (), {"alphavantage_key": "k"})()) == 0
    assert asked == ["AAA", "CCC"]
    a.names = "AAA,ZZZ"
    asked.clear()
    assert cli.cmd_earnbackfill(a, type("S", (), {"alphavantage_key": "k"})()) == 2
    assert "ZZZ" in capsys.readouterr().out and asked == []
    a.names, a.compare = "AAA", True
    assert cli.cmd_earnbackfill(a, type("S", (), {"alphavantage_key": "k"})()) == 2
    assert "cannot be combined with --names" in capsys.readouterr().out and asked == []


def test_a_decade_with_a_gap_but_a_weak_implied_share_is_not_known():
    # TSM 2020s on 2026-12-01: implied 0.50 vs flipped 0.286 -> the gap passes (0.214), the floor (0.6) fails.
    add = _av([("TSM", "2021-04-15", "bmo", 1.0, 1.0), ("TSM", "2012-04-15", "bmo", 1.0, 1.0)])
    check = {"names": {"TSM": {"2020s": {"reports": 28, "non_session": 0, "implied_wins": 0.5, "flipped_wins": 0.286},
                               "2010s": {"reports": 40, "non_session": 0, "implied_wins": 0.8, "flipped_wins": 0.3}}}}
    closes = pd.DataFrame({"TSM": [1.0], "SPY": [1.0]}, index=[pd.Timestamp("2021-01-04")])
    orig = ec.timing_check
    try:
        ec.timing_check = lambda fetched, closes: check
        out, dec = ec.timing_rule(add, add, closes, 2000)
    finally:
        ec.timing_check = orig
    assert not dec["TSM"]["2020s"]["kept"] and "only 0.5 of reports" in dec["TSM"]["2020s"]["reason"]
    assert dec["TSM"]["2010s"]["kept"]
    assert out["time_et"].tolist() == [None, "bmo"]


def test_repeated_reports_would_inflate_n_so_names_are_deduped_before_fetching():
    # The rule's n counts reports; fetching a name twice would double it. Deduping --names keeps n as fetched once.
    fetched, closes = _history()
    once = ec.timing_rule(fetched, fetched, closes, 2000)[1]["AAA"]["2010s"]["reports"]
    twice = ec.timing_rule(fetched, pd.concat([fetched, fetched]), closes, 2000)[1]["AAA"]["2010s"]["reports"]
    assert twice == 2 * once                                           # why the CLI must fetch each name once
