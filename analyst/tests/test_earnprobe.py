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


def test_the_probe_asks_one_name_at_a_time_and_has_controls_inside_the_stored_two_years():
    assert len(ep.NAMES) * len(ep.FINNHUB_WINDOWS) <= 30            # well under Finnhub's 60 calls a minute
    assert any(start >= "2024-10-01" for start, _ in ep.FINNHUB_WINDOWS)


def test_the_command_counts_each_window_per_name_and_keeps_errors(monkeypatch, tmp_path, capsys):
    import json

    from mca import cli
    from mca.data import eodhd, finnhub

    asked = []

    def fake(key, start, end, symbols=None, symbol=None):
        asked.append((start, symbol))
        if symbol == "UNH":
            raise RuntimeError("429")
        if start.startswith("2015"):
            return pd.DataFrame()
        return pd.DataFrame([{"ticker": symbol, "date": pd.Timestamp(start), "actual": 1.0, "expected": 0.9,
                              "time_et": "amc"}])

    monkeypatch.setattr(finnhub, "earnings", fake)
    monkeypatch.setattr(eodhd, "earnings_calendar", lambda *a, **k: (_ for _ in ()).throw(RuntimeError("403")))
    assert cli.main(["earnprobe", "--reports", str(tmp_path)]) == 0
    res = json.loads((tmp_path / "earnprobe.json").read_text())
    assert len(asked) == len(ep.NAMES) * len(ep.FINNHUB_WINDOWS) and {s for _, s in asked} == set(ep.NAMES)
    assert "403" in res["eodhd"]["error"]
    w15, w25 = res["finnhub"]["2015-01-01..2015-03-31"], res["finnhub"]["2025-10-01..2025-12-31"]
    assert w15["reports"] == 0 and w25["reports"] == 3 and "429" in w25["errors"]["UNH"]


def test_rows_joined_from_several_calls_are_counted_once_each():
    a = pd.DataFrame([{"ticker": "AAPL", "date": "2025-10-30", "actual": 1.0, "estimate": None, "timing": "amc"}])
    b = pd.DataFrame([{"ticker": "NVDA", "date": "2025-11-19", "actual": 1.0, "estimate": 0.9, "timing": "amc"}])
    s = ep.summarise(pd.concat([a, b]))                     # both rows carry index 0
    assert s["names"]["AAPL"]["first_with_both"] is None and s["names"]["NVDA"]["first_with_both"] == "2025-11-19"
    assert s["by_year"][2025]["with_both"] == 0.5
