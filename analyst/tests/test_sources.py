"""Parsers for each provider, fed sample payloads in the shape each API documents.

These check our parsing, not the providers. `mca bootstrap` and `mca verify`
are the checks against the real services.
"""

import io

import pandas as pd
import pytest

from mca.data import eodhd, finnhub, fomc, fred, gdelt, http, sp500, treasury


@pytest.fixture()
def answer(monkeypatch):
    box = {}

    def fake_get(url, params=None, expect="json", **kw):
        box["url"], box["params"] = url, params
        return box["payload"]

    monkeypatch.setattr(http, "get", fake_get)
    return box


def test_eodhd_history(answer):
    answer["payload"] = [
        {"date": "2025-04-03", "open": 545.1, "high": 547.9, "low": 535.2, "close": 536.7, "adjusted_close": 533.9, "volume": 125_000_000},
        {"date": "2025-04-04", "open": 523.7, "high": 525.9, "low": 505.1, "close": 505.3, "adjusted_close": 502.7, "volume": 217_000_000},
    ]
    df = eodhd.history("SPY.US", "k", "2025-04-01")
    assert answer["url"].endswith("/eod/SPY.US") and answer["params"]["from"] == "2025-04-01"
    assert list(df.columns) == eodhd.PRICE_COLS
    assert df["adj_close"].iloc[-1] == 502.7


def test_eodhd_needs_a_key():
    with pytest.raises(http.SourceError):
        eodhd.history("SPY.US", None)


def test_eodhd_bulk(answer):
    answer["payload"] = [{"code": "SPY", "exchange_short_name": "US", "date": "2025-04-04", "open": 1, "high": 2,
                          "low": 0.5, "close": 1.5, "adjusted_close": 1.5, "volume": 10}]
    df = eodhd.bulk_last_day("k", "2025-04-04")
    assert df.at["SPY", "close"] == 1.5 and df.at["SPY", "date"] == pd.Timestamp("2025-04-04")


def test_eodhd_intraday_in_eastern_time(answer):
    answer["payload"] = [{"timestamp": 1743773400, "gmtoffset": 0, "datetime": "2025-04-04 13:30:00",
                          "open": 1, "high": 1, "low": 1, "close": 1, "volume": 5}]
    df = eodhd.intraday("SPY.US", "k", "2025-04-04")
    assert df.index[0] == pd.Timestamp("2025-04-04 09:30")


def test_eodhd_news_keeps_no_article_text(answer):
    answer["payload"] = [{"date": "2025-04-04T12:00:00+00:00", "title": "T", "content": "x" * 5000, "link": "https://e.x/a",
                          "symbols": ["SPY.US"], "tags": [], "sentiment": {"polarity": -0.4}}]
    df = eodhd.news("SPY.US", "k", "2025-04-04", "2025-04-04")
    assert len(df.at[0, "summary"]) <= 280 and df.at[0, "polarity"] == -0.4


def test_fred_series_handles_missing(answer):
    answer["payload"] = {"observations": [{"date": "2025-04-03", "value": "4.06"}, {"date": "2025-04-04", "value": "."}]}
    s = fred.series("DGS10", "k")
    assert s.iloc[0] == 4.06 and pd.isna(s.iloc[1])


def test_fred_release_calendar_keeps_key_releases(answer):
    answer["payload"] = {"release_dates": [
        {"release_id": 10, "release_name": "Consumer Price Index", "date": "2025-04-10"},
        {"release_id": 999, "release_name": "Some Regional Survey", "date": "2025-04-10"},
    ]}
    df = fred.release_dates("k", "2025-04-01", "2025-04-30")
    assert list(df["event_key"]) == ["CPI"] and df.at[0, "time_et"] == "08:30"


def test_fred_release_names_with_a_statistical_release_code_still_match(answer):
    # The ALFRED probe (2026-11-30) found no INDUSTRIAL_PRODUCTION dates: FRED names it with its "G.17" code.
    answer["payload"] = {"release_dates": [
        {"release_id": 13, "release_name": "G.17 Industrial Production and Capacity Utilization", "date": "2025-04-16"},
        {"release_id": 998, "release_name": "Industrial Production and Capacity Utilization Survey", "date": "2025-04-16"},
        {"release_id": 997, "release_name": "Regional Consumer Price Index", "date": "2025-04-16"},
    ]}
    df = fred.release_dates("k", "2025-04-01", "2025-04-30")
    assert list(df["event_key"]) == ["INDUSTRIAL_PRODUCTION"] and df.at[0, "time_et"] == "09:15"


def test_treasury_csv():
    csv = 'Date,"1 Mo","3 Mo","2 Yr","10 Yr","30 Yr"\n04/04/2025,4.36,4.32,3.68,4.01,4.41\n04/03/2025,4.35,4.31,3.71,4.06,4.52\n'
    df = treasury.parse(csv)
    assert df.index.is_monotonic_increasing
    assert df.loc["2025-04-04", "DGS10"] == 4.01 and "UST_1M" in df.columns


FEED = """<?xml version="1.0" encoding="utf-8"?>
<feed xmlns="http://www.w3.org/2005/Atom" xmlns:d="http://schemas.microsoft.com/ado/2007/08/dataservices"
      xmlns:m="http://schemas.microsoft.com/ado/2007/08/dataservices/metadata">
 <entry><content type="application/xml"><m:properties>
  <d:Id m:type="Edm.Int32">9001</d:Id><d:NEW_DATE m:type="Edm.DateTime">2026-11-30T00:00:00</d:NEW_DATE>
  <d:BC_1MONTH m:type="Edm.Double">4.29</d:BC_1MONTH><d:BC_1_5MONTH m:type="Edm.Double">4.31</d:BC_1_5MONTH>
  <d:BC_2YEAR m:type="Edm.Double">4.8</d:BC_2YEAR><d:BC_10YEAR m:type="Edm.Double">5.01</d:BC_10YEAR>
  <d:BC_30YEAR m:type="Edm.Double">5.38</d:BC_30YEAR>
 </m:properties></content></entry>
 <entry><content type="application/xml"><m:properties>
  <d:NEW_DATE m:type="Edm.DateTime">2026-11-27T00:00:00</d:NEW_DATE><d:BC_10YEAR m:type="Edm.Double">4.99</d:BC_10YEAR>
 </m:properties></content></entry>
</feed>"""

DAILY = ("<QR_BC_CM><LIST_G_WEEK_OF_MONTH><G_WEEK_OF_MONTH><LIST_G_NEW_DATE><G_NEW_DATE>"
         "<BID_CURVE_DATE>01-DEC-26</BID_CURVE_DATE><LIST_G_BC_CAT><G_BC_CAT><BC_1MONTH>4.3</BC_1MONTH>"
         "<BC_1_5MONTH>4.32</BC_1_5MONTH><BC_2YEAR>4.84</BC_2YEAR><BC_10YEAR>5.06</BC_10YEAR><BC_30YEAR>5.41</BC_30YEAR>"
         "<BC_30YEARDISPLAY>5.41</BC_30YEARDISPLAY><BOND_MKT_UNAVAIL></BOND_MKT_UNAVAIL></G_BC_CAT></LIST_G_BC_CAT>"
         "<NEW_DATE>12-01-2026</NEW_DATE></G_NEW_DATE></LIST_G_NEW_DATE>"
         "<SUM_10YEAR>5.06</SUM_10YEAR></G_WEEK_OF_MONTH></LIST_G_WEEK_OF_MONTH></QR_BC_CM>")


def test_treasury_xml_feed_and_daily_file_parse_like_the_csv():
    feed = treasury.parse_feed(FEED)
    assert list(feed.index) == [pd.Timestamp("2026-11-27"), pd.Timestamp("2026-11-30")]
    assert feed.loc["2026-11-30", "DGS10"] == 5.01 and feed.loc["2026-11-30", "UST_1M"] == 4.29
    assert pd.isna(feed.loc["2026-11-27", "DGS2"])
    daily = treasury.parse_daily(DAILY)
    assert list(daily.index) == [pd.Timestamp("2026-12-01")]
    assert daily.loc["2026-12-01", "DGS10"] == 5.06 and daily.loc["2026-12-01", "DGS30"] == 5.41
    assert set(daily.columns) <= set(treasury.COLUMNS.values())   # 1.5 months and the display copy are dropped


def test_treasury_reads_the_xml_feed_only_when_the_csv_fails(monkeypatch):
    calls = []

    def get(url, params=None, expect="json", **k):
        calls.append(url)
        if url.startswith("https://home.treasury.gov/resource-center/data-chart-center/interest-rates/daily"):
            raise http.ClientError(f"{url} answered 404")
        return FEED   # a feed that ignores `page`: the same rows each time, so paging stops at once

    monkeypatch.setattr(http, "get", get)
    df = treasury.yield_curve(2026)
    assert df.attrs["source"] == "treasury_xml" and df.loc["2026-11-30", "DGS10"] == 5.01
    assert calls[0].endswith(".csv/2026/all") and calls.count(treasury.XML_FEED) == 2

    monkeypatch.setattr(http, "get", lambda url, params=None, expect="json", **k: (_ for _ in ()).throw(
        http.ClientError(f"{url} answered 404")))
    with pytest.raises(http.SourceError, match=r"CSV: .*answered 404; XML feed: .*answered 404"):
        treasury.yield_curve(2026)

    monkeypatch.setattr(http, "get", lambda url, params=None, expect="json", **k: (
        'Date,"10 Yr"\n11/30/2026,5.01\n'))
    assert treasury.yield_curve(2026).attrs["source"] == "treasury"


def test_treasury_answers_with_a_malformed_date_are_source_errors(monkeypatch):
    bad_feed = FEED.replace("2026-11-30T00:00:00", "not-a-date")
    bad_daily = DAILY.replace("12-01-2026", "13-45-2026")

    def get(url, params=None, expect="json", **k):
        if url == treasury.XML_FEED:
            return bad_feed
        if url == treasury.DAILY_XML:
            return bad_daily
        raise http.ClientError(f"{url} answered 404")

    monkeypatch.setattr(http, "get", get)
    with pytest.raises(http.SourceError, match="XML feed: .*Error"):
        treasury.yield_curve(2026)
    with pytest.raises(http.SourceError, match="could not be read"):
        treasury.daily_curve()


def test_treasury_daily_file_that_is_not_xml_is_a_source_error(monkeypatch):
    monkeypatch.setattr(http, "get", lambda *a, **k: "<!doctype html><html><head><title>404")
    with pytest.raises(http.SourceError, match="is not XML"):
        treasury.daily_curve()


def test_finnhub_earnings(answer):
    answer["payload"] = {"earningsCalendar": [
        {"date": "2025-05-28", "epsActual": 0.81, "epsEstimate": 0.73, "hour": "amc", "quarter": 1, "symbol": "NVDA", "year": 2026},
        {"date": "2025-05-28", "epsActual": None, "epsEstimate": 1.0, "hour": "bmo", "quarter": 1, "symbol": "ZZZZ", "year": 2026},
    ]}
    df = finnhub.earnings("k", "2025-05-01", "2025-05-31", {"NVDA"})
    assert list(df["event_key"]) == ["EARNINGS:NVDA"] and df.at[0, "time_et"] == "amc"
    assert "symbol" not in answer["params"]                  # the daily job asks for the whole market
    finnhub.earnings("k", "2015-01-01", "2015-03-31", symbol="TXN")
    assert answer["params"]["symbol"] == "TXN"              # the probe asks one name at a time


class _FakeGdelt:
    """GDELT's session and clock: answers in order, the queries sent, and when each was sent."""

    def __init__(self, monkeypatch, answers):
        import types

        self.answers, self.queries, self.sent, self.now = list(answers), [], [], 1000.0
        monkeypatch.setattr(gdelt, "_last_call", 0.0)
        monkeypatch.setattr(gdelt.time, "monotonic", lambda: self.now)
        monkeypatch.setattr(gdelt.time, "sleep", self.sleep)

        def get(url, params=None, timeout=None):
            self.queries.append(params["query"])
            self.sent.append(self.now)
            code, text = self.answers.pop(0)
            return types.SimpleNamespace(status_code=code, text=text)

        monkeypatch.setattr(http, "session", lambda: types.SimpleNamespace(get=get))

    def sleep(self, sec):
        self.now += sec


NOTICE = "Please limit requests to one every 5 seconds or contact the GDELT team for larger queries."
OK = __import__("json").dumps({"timeline": [{"series": "Volume Intensity", "data": [
    {"date": "20250403T000000Z", "value": 0.2}, {"date": "20250403T120000Z", "value": 0.4},
    {"date": "20250404T000000Z", "value": 1.1}]}]})


def test_gdelt_timeline_daily_mean(monkeypatch):
    _FakeGdelt(monkeypatch, [(200, OK)])
    s = gdelt.timeline("tariff")
    assert s.loc["2025-04-03"] == pytest.approx(0.3) and s.loc["2025-04-04"] == 1.1


def test_gdelt_or_queries_go_in_parentheses():
    assert gdelt.query_text("tariff OR tariffs") == "(tariff OR tariffs)"
    assert gdelt.query_text("(tariff OR tariffs)") == "(tariff OR tariffs)"
    assert gdelt.query_text('"export controls" chips') == '"export controls" chips'
    assert gdelt.query_text("Oregon orchards") == "Oregon orchards"   # OR only as a word
    assert all(gdelt.query_text(q).startswith("(") for q in gdelt.TOPICS.values() if " OR " in q)


def test_gdelt_every_attempt_waits_its_turn(monkeypatch):
    """A retry is a request too: at least MIN_INTERVAL (5.5 s) after the one before, whatever it answered."""
    f = _FakeGdelt(monkeypatch, [(503, "busy"), (429, "slow"), (200, OK)])
    gdelt.timeline("tariff OR tariffs")
    assert f.queries == ["(tariff OR tariffs)"] * 3
    assert all(b - a >= gdelt.MIN_INTERVAL for a, b in zip(f.sent, f.sent[1:]))
    assert gdelt.MIN_INTERVAL >= 5.5


def test_gdelt_rate_notice_stops_every_request(monkeypatch):
    """The first 429 with GDELT's rate notice ends the run's GDELT requests: one request, every topic named."""
    f = _FakeGdelt(monkeypatch, [(429, NOTICE)] * 10)
    with pytest.raises(gdelt.RateLimited):
        gdelt.timeline("inflation")
    assert len(f.sent) == 1
    f.sent.clear()
    cov = gdelt.coverage()
    assert len(f.sent) == 1 and cov.empty
    assert cov.attrs["missing"] == list(gdelt.TOPICS) and "rate notice" in cov.attrs["refused"]


def test_gdelt_a_plain_failure_is_retried_then_named(monkeypatch):
    f = _FakeGdelt(monkeypatch, [(503, "busy")] * 3 + [(200, OK)] * 9)
    cov = gdelt.coverage()
    assert len(f.sent) == 3 + 9 and cov.attrs["missing"] == ["tariffs"] and cov.attrs["refused"] is None
    assert list(cov.columns) == list(gdelt.TOPICS)[1:]


def test_sp500_members():
    html = """<table id="constituents"><tr><th>Symbol</th><th>Security</th><th>GICS Sector</th><th>GICS Sub-Industry</th></tr>
    <tr><td>BRK.B</td><td>Berkshire Hathaway</td><td>Financials</td><td>Multi-Sector Holdings</td></tr>
    <tr><td>NVDA</td><td>Nvidia</td><td>Information Technology</td><td>Semiconductors</td></tr></table>"""
    df = sp500.parse_members(html)
    assert df.at["BRK-B", "sector"] == "Financials" and df.at["NVDA", "industry"] == "Semiconductors"


def test_spy_holdings():
    rows = [["Fund Name:", "SPDR S&P 500 ETF"] + [None] * 6, ["Holdings:", "As of 04-Apr-2025"] + [None] * 6, [None] * 8,
            ["Name", "Ticker", "Identifier", "SEDOL", "Weight", "Sector", "Shares Held", "Local Currency"],
            ["APPLE INC", "AAPL", "037833100", "2046251", 6.9, "-", 1, "USD"],
            ["BERKSHIRE HATHAWAY INC CL B", "BRK.B", "x", "x", 1.9, "-", 1, "USD"],
            ["US DOLLAR", "CASH_USD", None, None, 0.1, "-", 1, "USD"]]
    buf = io.BytesIO()
    pd.DataFrame(rows).to_excel(buf, header=False, index=False)
    w = sp500.parse_holdings(buf.getvalue())
    assert w["AAPL"] == pytest.approx(0.069) and "BRK-B" in w and "CASH_USD" not in w


def test_fomc_calendar():
    html = """<h4><a id="x">2026 FOMC Meetings</a></h4>
    <div class="row fomc-meeting"><div class="fomc-meeting__month col-xs-5"><strong>January</strong></div>
    <div class="fomc-meeting__date col-xs-4">27-28</div></div>
    <div class="row fomc-meeting"><div class="fomc-meeting__month"><strong>Apr/May</strong></div>
    <div class="fomc-meeting__date">30-1*</div></div>"""
    html += """<div class="row fomc-meeting"><div class="fomc-meeting__month"><strong>August</strong></div>
    <div class="fomc-meeting__date">22 (notation vote)</div></div>
    <div class="row fomc-meeting"><div class="fomc-meeting__month"><strong>March</strong></div>
    <div class="fomc-meeting__date">15 (unscheduled)</div></div>"""
    df = fomc.parse(html)
    assert list(df["date"]) == [pd.Timestamp("2026-01-28"), pd.Timestamp("2026-05-01"), pd.Timestamp("2026-03-15")]
    assert set(df["time_et"]) == {"14:00"}


def test_gdelt_slow_down_notice_is_an_error_even_with_200(monkeypatch):
    f = _FakeGdelt(monkeypatch, [(200, "Please limit requests to one every 5 seconds")])
    with pytest.raises(gdelt.RateLimited) as e:
        gdelt.timeline("tariff")
    assert len(f.sent) == 1 and "Please" not in str(e.value)   # the notice's text (it names a person) is not kept


def test_tiingo_parses_adjusted_closes_and_sends_key_in_header(monkeypatch):
    from mca.data import http, tiingo

    seen = {}

    def get(url, params=None, headers=None, **kw):
        seen.update(url=url, params=params, headers=headers)
        return [{"date": "2026-06-25T00:00:00.000Z", "close": 734.3, "adjClose": 732.48},
                {"date": "2026-06-26T00:00:00.000Z", "close": 734.0, "adjClose": 732.18}]

    monkeypatch.setattr(http, "get", get)
    s = tiingo.history("SPY", "k3y-value", "2026-06-01")
    assert list(s.index.strftime("%Y-%m-%d")) == ["2026-06-25", "2026-06-26"]
    assert s.iloc[-1] == 732.18
    assert seen["url"].endswith("/spy/prices") and "k3y-value" not in str(seen["params"])
    assert seen["headers"]["Authorization"] == "Token k3y-value"


def test_second_source_prefers_tiingo_then_falls_back(monkeypatch):
    from mca import jobs
    from mca.data import http, stooq, tiingo

    monkeypatch.setattr(tiingo, "history", lambda t, k, s=None: pd.Series([1.0], index=pd.to_datetime(["2026-06-26"])))
    assert jobs.second_source("AAPL", None, "2026-06-01", "key")[1] == "Tiingo"

    def refuse(*a, **k):
        raise http.SourceError("no data")

    monkeypatch.setattr(tiingo, "history", refuse)
    monkeypatch.setattr(stooq, "history", refuse)
    monkeypatch.setattr(jobs.fred, "series", lambda *a, **k: pd.Series([1.0]))
    assert jobs.second_source("SPY", "fk", "2026-06-01", "key")[1] == "FRED SP500"
    try:
        jobs.second_source("TLT", "fk", "2026-06-01", "key")
    except http.SourceError as e:
        assert "tiingo" in str(e)
    else:
        raise AssertionError("TLT has no fallback")


def test_gdelt_coverage_names_topics_that_never_recover(monkeypatch):
    def timeline(q, timespan="3months"):
        if q == "B":
            raise http.SourceError("GDELT kept asking to slow down")
        return pd.Series({pd.Timestamp("2026-11-27"): 1.0})

    monkeypatch.setattr(gdelt, "timeline", timeline)
    cov = gdelt.coverage({"a": "A", "b": "B", "c": "C"})
    assert list(cov.columns) == ["a", "c"] and cov.attrs["missing"] == ["b"]


def test_gdelt_coverage_stops_after_two_failures_in_a_row_and_names_the_rest(monkeypatch):
    tried = []

    def timeline(q, timespan="3months"):
        tried.append(q)
        if q in ("B", "C"):
            raise http.SourceError("refused")
        return pd.Series({pd.Timestamp("2026-11-27"): 1.0})

    monkeypatch.setattr(gdelt, "timeline", timeline)
    cov = gdelt.coverage({"a": "A", "b": "B", "c": "C", "d": "D"})
    assert tried == ["A", "B", "C"] and list(cov.columns) == ["a"] and cov.attrs["missing"] == ["b", "c", "d"]


def test_a_release_listed_twice_in_a_month_keeps_its_first_date_when_events_are_read():
    from mca.store import build_panel

    ev = pd.DataFrame([
        {"event_key": "HOUSING_STARTS", "date": "2026-10-17", "time_et": "08:30"},
        {"event_key": "HOUSING_STARTS", "date": "2026-10-27", "time_et": "08:30"},   # no HOUST vintage that day
        {"event_key": "HOUSING_STARTS", "date": "2026-11-18", "time_et": "08:30"},
        {"event_key": "HOUSING_STARTS", "date": "2026-11-25", "time_et": "08:30"},
        {"event_key": "JOBLESS_CLAIMS", "date": "2026-11-13", "time_et": "08:30"},   # weekly: every date kept
        {"event_key": "JOBLESS_CLAIMS", "date": "2026-11-20", "time_et": "08:30"},
    ])
    kept = fred.one_per_month(ev)
    assert [(k, str(d)[:10]) for k, d in zip(kept["event_key"], kept["date"])] == [
        ("HOUSING_STARTS", "2026-10-17"), ("HOUSING_STARTS", "2026-11-18"),
        ("JOBLESS_CLAIMS", "2026-11-13"), ("JOBLESS_CLAIMS", "2026-11-20")]
    prices = pd.DataFrame([{"date": "2026-11-18", "ticker": "SPY", "close": 1.0, "adj_close": 1.0, "volume": 1}])
    p = build_panel(prices, pd.DataFrame(), pd.DataFrame(), ev)
    assert sorted(str(d)[:10] for d in p.events.loc[p.events["event_key"] == "HOUSING_STARTS", "date"]) == [
        "2026-10-17", "2026-11-18"]
