"""Earnings backfill: Alpha Vantage parsing and the backfill planner (no network, no keys)."""

import pandas as pd
import pytest

from mca import earnbackfill as eb
from mca.data import earnhist, http
from mca.stats import earnings

# A hand-made answer in Alpha Vantage's EARNINGS shape (field names as in the documented IBM demo).
AV = {"symbol": "TXN", "annualEarnings": [{"fiscalDateEnding": "2019-12-31", "reportedEPS": "5.24"}],
      "quarterlyEarnings": [
          {"fiscalDateEnding": "2026-12-31", "reportedDate": "2027-01-27", "reportedEPS": "None",
           "estimatedEPS": "1.2", "surprise": "None", "surprisePercentage": "None", "reportTime": "post-market"},
          {"fiscalDateEnding": "2019-12-31", "reportedDate": "2020-01-22", "reportedEPS": "1.12",
           "estimatedEPS": "0.92", "surprise": "0.2", "surprisePercentage": "21.7", "reportTime": "post-market"},
          {"fiscalDateEnding": "2019-09-30", "reportedDate": "2019-10-22", "reportedEPS": "1.49",
           "estimatedEPS": "1.43", "surprise": "0.06", "surprisePercentage": "4.2", "reportTime": "pre-market"},
          {"fiscalDateEnding": "1998-03-31", "reportedDate": "1998-04-20", "reportedEPS": "0.3",
           "estimatedEPS": "None", "surprise": "None", "surprisePercentage": "None", "reportTime": ""},
          {"fiscalDateEnding": "1997-12-31", "reportedDate": None, "reportedEPS": "0.2", "estimatedEPS": "0.2"},
      ]}


def _rows(ticker="TXN", asof="2026-12-01"):
    return earnhist.av_rows({**AV, "symbol": ticker}, ticker, asof)


def test_av_rows_take_the_report_date_timing_and_both_numbers():
    r = _rows()
    assert list(r.columns) == earnhist.COLUMNS
    assert [str(d.date()) for d in r["date"]] == ["2020-01-22", "2019-10-22", "1998-04-20"]
    first = r.iloc[0]
    assert first["event_key"] == "EARNINGS:TXN" and first["time_et"] == "amc" and first["unit"] == "EPS"
    assert first["actual"] == 1.12 and first["expected"] == 0.92
    assert first["source"] == "alphavantage" and first["source_url"].startswith("https://www.alphavantage.co/")
    assert r.iloc[1]["time_et"] == "bmo"
    # No fiscal quarter number is invented: the quarter is named by its end date.
    assert first["name"] == "TXN earnings (quarter ended 2019-12-31)"


def test_av_rows_leave_out_unreported_quarters_and_keep_a_missing_estimate_missing():
    r = _rows()
    old = r[r["date"] == pd.Timestamp("1998-04-20")].iloc[0]
    assert pd.isna(old["expected"]) and pd.isna(old["time_et"])
    assert earnings.direction(old["actual"], old["expected"]) == (None, None)        # no beat or miss
    assert earnings.direction(r.iloc[0]["actual"], r.iloc[0]["expected"]) == (1, "beat")
    # A report dated after `asof` is not a report yet, even with a number.
    assert len(_rows(asof="2019-12-31")) == 2
    assert earnhist.av_rows({}, "TXN").empty and list(earnhist.av_rows({}, "TXN").columns) == earnhist.COLUMNS


def test_av_fetch_an_unknown_symbol_is_that_names_error_not_a_refusal(monkeypatch):
    monkeypatch.setattr(earnhist.http, "get", lambda url, params=None, **kw: {"Error Message": "Invalid API call."})
    with pytest.raises(earnhist.SymbolError) as e:
        earnhist.av_fetch("BRK-B", "k-123456")
    assert not isinstance(e.value, earnhist.Refused) and "BRK-B" in str(e.value)


def test_av_fetch_needs_a_key_and_a_notice_is_a_refusal(monkeypatch):
    with pytest.raises(http.SourceError, match="not set"):
        earnhist.av_fetch("TXN", None)
    seen = {}

    def fake_get(url, params=None, **kw):
        seen.update(params)
        return {"Information": "We have detected your API key as ... 25 requests per day"}

    monkeypatch.setattr(earnhist.http, "get", fake_get)
    with pytest.raises(earnhist.Refused) as e:
        earnhist.av_fetch("TXN", "k-123456")
    assert "k-123456" not in str(e.value) and "25 requests" not in str(e.value)   # the notice text is not kept
    assert seen["function"] == "EARNINGS" and seen["symbol"] == "TXN"


def _stored(*rows):
    return pd.DataFrame([{"event_key": f"EARNINGS:{t}", "date": pd.Timestamp(d), "source": s, "ticker": t}
                         for t, d, s in rows])


def test_plan_never_adds_near_a_stored_row_from_any_source():
    fetched = _rows()
    stored = _stored(("TXN", "2020-01-23", "finnhub"))              # same report, a day apart at Finnhub
    add, skipped = eb.plan(fetched, stored, {"TXN"})
    assert [str(d.date()) for d in add["date"]] == ["1998-04-20", "2019-10-22"]
    assert skipped == [{"ticker": "TXN", "date": "2020-01-22", "source": "alphavantage",
                        "reason": "a stored row from finnhub on 2020-01-23 (within 5 days)"}]
    # Six days apart is another report.
    add, skipped = eb.plan(fetched, _stored(("TXN", "2020-01-28", "finnhub")), {"TXN"})
    assert len(add) == 3 and not skipped


def test_plan_keeps_tracked_names_only_and_prefers_alpha_vantage_over_sec():
    av = _rows()
    sec = av.iloc[[0]].assign(source="sec_edgar", expected=None, date=pd.Timestamp("2020-01-23"))
    other = _rows("ZZZ")
    add, skipped = eb.plan(pd.concat([sec, av, other], ignore_index=True), None, {"TXN"})
    assert set(add["ticker"]) == {"TXN"} and set(add["source"]) == {"alphavantage"} and len(add) == 3
    reasons = sorted(s["reason"] for s in skipped)
    assert reasons.count("not a tracked name") == 3
    assert "this run's row from alphavantage on 2020-01-22 (within 5 days)" in reasons


def test_pick_asks_names_without_alpha_vantage_rows_in_a_daily_rotation():
    stored = _stored(("AAPL", "2010-01-25", "alphavantage"), ("MSFT", "2026-11-20", "finnhub"))
    names = ["NVDA", "MSFT", "AAPL", "TXN"]
    assert eb.pick(names, stored, limit=3, day="2026-12-01") == ["MSFT", "NVDA", "TXN"]   # all pending fit
    days = pd.date_range("2026-12-01", periods=3)
    got = [eb.pick(names, stored, limit=2, day=d) for d in days]
    assert all(len(g) == 2 and "AAPL" not in g for g in got)
    assert got[0] != got[1] and set(got[0]) | set(got[1]) == {"MSFT", "NVDA", "TXN"}
    assert eb.pick(["A"], None, limit=0) == [] and eb.pick([], None) == []


def test_a_bad_symbol_never_stalls_the_backfill_over_three_nights():
    # The reviewer's case: AAPL, BRK.B, MSFT, ZZNONE; BRK.B is unknown to the source, ZZNONE has no reports.
    names, stored, asked = ["AAPL", "BRK.B", "MSFT", "ZZNONE"], None, []

    def fetch(t):
        asked.append(t)
        if t == "BRK.B":
            raise earnhist.SymbolError("Alpha Vantage has no earnings for BRK.B (Error Message)")
        return earnhist.av_rows({} if t == "ZZNONE" else AV, t, "2026-10-27")

    for night in pd.date_range("2026-12-01", periods=3):
        add, _ = eb.run(names, stored, fetch, "2026-10-27", limit=2, today=night)
        add = add.assign(source="alphavantage")
        stored = add if stored is None else pd.concat([stored, add], ignore_index=True)
    assert {"AAPL", "MSFT"} <= set(asked)                           # both good names were reached
    assert set(stored["ticker"]) == {"AAPL", "MSFT"}
    assert asked.count("BRK.B") <= 2 and len(asked) == 6


def test_run_stops_at_a_refusal_and_reports_each_name():
    calls = []

    def fetch(t):
        calls.append(t)
        if t == "BBB":
            raise http.SourceError("timeout")
        if t == "CCC":
            raise earnhist.Refused("Alpha Vantage refused CCC (Information)")
        return _rows(t)

    add, res = eb.run(["AAA", "BBB", "CCC", "DDD"], None, fetch, "2026-12-01")
    assert calls == ["AAA", "BBB", "CCC"]                            # no call after the daily-limit notice
    assert res["asked"] == ["AAA", "BBB", "CCC"] and set(res["errors"]) == {"BBB", "CCC"}
    # An unknown symbol is only that name's error: the run goes on to the next name.
    seen = []

    def fetch2(t):
        seen.append(t)
        if t == "BBB":
            raise earnhist.SymbolError("Alpha Vantage has no earnings for BBB (Error Message)")
        return _rows(t)

    _, res2 = eb.run(["AAA", "BBB", "DDD"], None, fetch2, "2026-12-01")
    assert seen == ["AAA", "BBB", "DDD"] and set(res2["errors"]) == {"BBB"} and res2["to_add"] == 6
    assert res["to_add"] == 3 and res["names"]["AAA"] == {"reports": 3, "first": "1998-04-20",
                                                          "last": "2020-01-22", "with_estimate": 0.67,
                                                          "timed": 0.67}
    add, res = eb.run(["AAA"], None, lambda t: earnhist.av_rows({}, t), "2026-12-01")
    assert add.empty and res["no_reports"] == ["AAA"]


def test_listing_day_rows_are_counted_per_name_and_never_added():
    """A name whose first report equals its first price date loses exactly that row; a long-listed name (no entry
    in the cut) loses nothing."""
    new = _rows("NEW")                                     # reports 1998-04-20, 2019-10-22, 2020-01-22
    cut = {"NEW": pd.Timestamp("1998-04-21")}              # first price 1998-04-20, the next session 04-21
    add, res = eb.run(["NEW", "OLD"], None, lambda t: _rows(t), "2026-12-01", cut=cut)
    assert res["listing_day_rows"] == {"NEW": 1}
    assert res["names"]["NEW"]["reports"] == len(new) - 1 and res["names"]["NEW"]["first"] == "2019-10-22"
    assert res["names"]["OLD"]["reports"] == len(new) and res["names"]["OLD"]["first"] == "1998-04-20"
    assert not ((add["ticker"] == "NEW") & (add["date"] == pd.Timestamp("1998-04-20"))).any()
    assert eb.run(["NEW"], None, lambda t: _rows(t), "2026-12-01")[1]["listing_day_rows"] == {}


@pytest.mark.parametrize("write", [False, True])
def test_the_command_counts_listing_day_rows_and_never_writes_them(monkeypatch, capsys, tmp_path, write):
    import json

    from mca import cli

    written = []

    class Store:
        def instruments(self):
            return pd.DataFrame({"asset_class": ["stock"], "in_universe": [True]}, index=["NEW"])

        def stored_events(self):
            return pd.DataFrame(columns=["event_key", "date", "source", "ticker"])

        def listing_cut(self):
            return {"NEW": pd.Timestamp("1998-04-21")}

        def price_rows(self, tickers, start, end):
            return pd.DataFrame(columns=["ticker", "date", "adj_close"])

        def insert_events_if_absent(self, df):
            written.append(df)
            return len(df)

    monkeypatch.setattr(cli, "_store", lambda s: Store())
    monkeypatch.setattr(cli.jobs, "today_et", lambda: pd.Timestamp("2026-12-01").date())
    monkeypatch.setattr(eb, "PAUSE", 0)
    monkeypatch.setattr(earnhist, "av_fetch", lambda t, key: {**AV, "symbol": t})
    a = type("A", (), {"write": write, "compare": False, "asof": "2026-12-01", "limit": 1, "timing_from": 2000,
                       "reports": str(tmp_path)})()
    assert cli.cmd_earnbackfill(a, type("S", (), {"alphavantage_key": "k"})()) == 0
    res = json.loads((tmp_path / "earnbackfill.json").read_text())
    assert res["listing_day_rows"] == {"NEW": 1} and res["names"]["NEW"]["reports"] == 2
    assert res["listing_cut"] == {"NEW": "1998-04-21"}
    if write:
        assert res["written"] == 2 and len(written) == 1
        assert pd.Timestamp("1998-04-20") not in set(pd.to_datetime(written[0]["date"]))
    else:
        assert res["written"] == 0 and not written
    assert "their reports through the date shown are left out): NEW through 1998-04-21" in capsys.readouterr().out
    # --limit 0 asks nobody and still shows which names the rule applies to.
    a.limit, a.write = 0, False
    assert cli.cmd_earnbackfill(a, type("S", (), {"alphavantage_key": "k"})()) == 0
    res = json.loads((tmp_path / "earnbackfill.json").read_text())
    assert res["asked"] == [] and res["listing_cut"] == {"NEW": "1998-04-21"} and res["to_add"] == 0


def test_limit_0_lists_the_stored_rows_the_listing_rule_hides(monkeypatch, capsys, tmp_path):
    """The planner (2026-12-02): per tracked name in the cut, the cut date and the stored rows it hides, so a name
    whose prices start late for another reason than listing shows up before more names are loaded."""
    import json

    from mca import cli

    class Store:
        def instruments(self):
            return pd.DataFrame({"asset_class": ["stock"] * 3, "in_universe": [True] * 3}, index=["ARM", "V", "OLD"])

        def stored_events(self):
            return pd.DataFrame(columns=["event_key", "date", "source", "ticker"])

        def listing_cut(self):
            return {"ARM": pd.Timestamp("2023-09-15"), "V": pd.Timestamp("2008-03-20"), "XYZ": pd.Timestamp("2015-01-05")}

        def listing_hidden(self):
            return pd.DataFrame({"event_key": ["EARNINGS:XYZ", "EARNINGS:ARM"], "date": ["2014-10-20", "2023-09-14"]})

    monkeypatch.setattr(cli, "_store", lambda s: Store())
    monkeypatch.setattr(cli.jobs, "today_et", lambda: pd.Timestamp("2026-12-01").date())
    monkeypatch.setattr(earnhist, "av_fetch", lambda t, key: pytest.fail("--limit 0 makes no call"))
    a = type("A", (), {"write": False, "compare": False, "asof": None, "limit": 0, "timing_from": 2000,
                       "reports": str(tmp_path)})()
    assert cli.cmd_earnbackfill(a, type("S", (), {"alphavantage_key": "k"})()) == 0
    out = capsys.readouterr().out
    assert "  ARM: cut 2023-09-15; hides 1 stored row: 2023-09-14\n" in out
    assert "  V: cut 2008-03-20; hides 0 stored rows\n" in out and "XYZ" not in out   # untracked names left out
    res = json.loads((tmp_path / "earnbackfill.json").read_text())
    assert res["listing_hidden"] == {"ARM": ["2023-09-14"], "V": []}


def test_write_without_the_insert_only_store_method_refuses_cleanly(monkeypatch, capsys, tmp_path):
    from mca import cli

    class Store:                       # no insert_events_if_absent
        def instruments(self):
            raise AssertionError("nothing is read before the refusal")

    monkeypatch.setattr(cli, "_store", lambda s: Store())
    a = type("A", (), {"write": True, "asof": None, "limit": 25, "reports": str(tmp_path)})()
    assert cli.cmd_earnbackfill(a, type("S", (), {"alphavantage_key": "k"})()) == 2
    assert "insert_events_if_absent" in capsys.readouterr().out and not list(tmp_path.iterdir())


def test_a_4xx_answer_never_quotes_the_key(monkeypatch):
    class R:
        status_code, text = 403, "bad key k-123456 for this call"

    monkeypatch.setattr(http, "session", lambda: type("S", (), {"get": lambda self, *a, **k: R()})())
    with pytest.raises(http.ClientError) as e:
        http.get("https://example.invalid/q", {"apikey": "k-123456"})
    assert "k-123456" not in str(e.value) and "***" in str(e.value)


def test_the_default_asof_stays_outside_finnhubs_free_month():
    assert eb.FINNHUB_HORIZON_DAYS > 31


def test_every_name_is_reached_even_when_each_run_stops_early():
    # The reviewer's case: 50 pending names, limit 25, the key refused after 10 calls a night, nothing stored.
    names = [f"N{i:02d}" for i in range(50)]
    asked = set()
    for night in pd.date_range("2026-12-01", periods=50):
        calls = []

        def fetch(t, calls=calls):
            calls.append(t)
            if len(calls) > 10:
                raise earnhist.Refused("Alpha Vantage refused (Note)")
            return earnhist.av_rows({}, t)

        eb.run(names, None, fetch, "2026-10-27", limit=25, today=night)
        asked |= set(calls[:10])
    assert asked == set(names)                          # all 50 within 50 nights
    # Even one successful call a night reaches every name in len(names) nights: each is first once.
    firsts = {eb.pick(names, None, 25, day=d)[0] for d in pd.date_range("2026-12-01", periods=50)}
    assert firsts == set(names)


def test_calls_are_paced(monkeypatch):
    slept = []
    monkeypatch.setattr(eb.time, "sleep", slept.append)
    eb.run(["A", "B", "C"], None, lambda t: earnhist.av_rows({}, t), "2026-10-27", today="2026-12-01", pause=1.2)
    assert slept == [1.2, 1.2]                          # between calls, not before the first
    assert eb.PAUSE >= 1


def _av_quarter(end: str, reported: str) -> dict:
    return {"fiscalDateEnding": end, "reportedDate": reported, "reportedEPS": "1.0", "estimatedEPS": "0.9",
            "reportTime": "post-market"}


def test_a_report_dated_on_its_quarter_end_is_counted_and_never_added():
    """The planner (2026-12-03): a calendar-quarter name's row dated on or before the quarter end it reports is
    "date not confirmed": counted per name under unconfirmed_date_rows, never written. A name with a mid-month end
    among its stored rows (a 52/53-week filer) keeps the same shape of row."""
    data = {"quarterlyEarnings": [_av_quarter("2024-03-31", "2024-03-31"), _av_quarter("2023-12-31", "2024-02-24")]}
    stored = pd.DataFrame([{"event_key": "EARNINGS:WKS", "name": "WKS earnings (quarter ended 2023-05-14)",
                            "date": pd.Timestamp("2023-05-25"), "source": "finnhub"}])
    add, res = eb.run(["CAL", "WKS"], stored, lambda t: earnhist.av_rows(data, t, "2026-12-01"), "2026-12-01")
    assert res["unconfirmed_date_rows"] == {"CAL": 1}
    assert res["names"]["CAL"]["reports"] == 1 and res["names"]["CAL"]["first"] == "2024-02-24"
    assert res["names"]["WKS"]["reports"] == 2
    assert not ((add["ticker"] == "CAL") & (add["date"] == pd.Timestamp("2024-03-31"))).any()
    assert eb.run(["TXN"], None, lambda t: _rows(t), "2026-12-01")[1]["unconfirmed_date_rows"] == {}
