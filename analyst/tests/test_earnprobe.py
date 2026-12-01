import pandas as pd

from mca.data import earnprobe as ep


def test_eodhd_rows_and_the_summary_by_name_and_year():
    raw = {"type": "Earnings", "earnings": [
        {"code": "AAPL.US", "report_date": "2004-01-14", "date": "2003-12-31", "before_after_market": "AfterMarket",
         "actual": 0.05, "estimate": None},
        {"code": "AAPL.US", "report_date": "2005-01-12", "before_after_market": None, "actual": 0.07, "estimate": 0.06},
        {"code": "NVDA.US", "report_date": "2005-02-10", "before_after_market": "BeforeMarket", "actual": 0.1,
         "estimate": 0.1},
    ]}
    rows = ep.eodhd_rows(raw)
    assert list(rows["ticker"]) == ["AAPL", "AAPL", "NVDA"] and [x if isinstance(x, str) else None for x in rows["timing"]] == ["amc", None, "bmo"]
    s = ep.summarise(rows)
    assert s["reports"] == 3
    assert s["names"]["AAPL"] == {"reports": 2, "first": "2004-01-14", "first_with_both": "2005-01-12"}
    assert s["by_year"][2004] == {"reports": 1, "with_estimate": 0.0, "with_both": 0.0, "timed": 1.0}
    assert s["by_year"][2005] == {"reports": 2, "with_estimate": 1.0, "with_both": 1.0, "timed": 0.5}


def test_finnhub_rows_keep_only_open_and_close_timing_and_an_empty_answer_is_zero():
    df = pd.DataFrame([{"ticker": "TXN", "date": pd.Timestamp("2015-01-26"), "actual": 0.6, "expected": 0.55,
                        "time_et": "amc"},
                       {"ticker": "TXN", "date": pd.Timestamp("2015-04-27"), "actual": None, "expected": 0.6,
                        "time_et": "12:00"}])
    s = ep.summarise(ep.finnhub_rows(df))
    assert s["names"]["TXN"]["first_with_both"] == "2015-01-26" and s["by_year"][2015]["timed"] == 0.5
    assert ep.summarise(ep.finnhub_rows(pd.DataFrame())) == {"reports": 0, "names": {}, "by_year": {}}
    assert ep.summarise(ep.eodhd_rows(None))["reports"] == 0
