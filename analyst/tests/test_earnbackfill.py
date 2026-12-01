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


def test_pick_asks_names_without_alpha_vantage_rows_first_within_the_limit():
    stored = _stored(("AAPL", "2010-01-25", "alphavantage"), ("MSFT", "2026-11-20", "finnhub"))
    assert eb.pick(["NVDA", "MSFT", "AAPL", "TXN"], stored, limit=2) == ["MSFT", "NVDA"]
    assert eb.pick(["A"], None, limit=0) == []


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
    assert res["to_add"] == 3 and res["names"]["AAA"] == {"reports": 3, "first": "1998-04-20",
                                                          "last": "2020-01-22", "with_estimate": 0.67,
                                                          "timed": 0.67}
    add, res = eb.run(["AAA"], None, lambda t: earnhist.av_rows({}, t), "2026-12-01")
    assert add.empty and res["no_reports"] == ["AAA"]
