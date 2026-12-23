"""The jobs end to end, with every provider replaced by synthetic answers."""

import json
import re
from datetime import UTC, date, datetime, timedelta

import numpy as np
import pandas as pd
import pytest

from mca import clock, conditions, jobs, surprises
from mca.config import Settings
from mca.data import eodhd, finnhub, fomc, fred, gkg, sp500, stooq, treasury
from mca.store import MACRO_COLS, CacheStore, ResaveRefused
from mca.universe import BY_TICKER

_YIELD_CURVE, _DAILY_CURVE = treasury.yield_curve, treasury.daily_curve   # before any fixture replaces them


@pytest.fixture()
def fake_sources(monkeypatch, panel):
    calls = {"history": 0}
    cut = panel.dates[-5]  # bootstrap sees history up to here; the daily run adds the next day

    def bars(t, upto):
        c = panel.close[t].loc[:upto].dropna()
        v = panel.volume[t].reindex(c.index)
        return pd.DataFrame({"open": c, "high": c, "low": c, "close": c, "adj_close": c, "volume": v})

    def history(sym, key, start=None, end=None):
        calls["history"] += 1
        t = sym.rsplit(".", 1)[0]
        if t not in panel.close.columns:
            return pd.DataFrame(columns=eodhd.PRICE_COLS)
        b = bars(t, pd.Timestamp(end) if end else cut)
        return b.loc[pd.Timestamp(start):] if start else b

    def bulk(key, day=None, exchange="US", symbols=None):
        d = pd.Timestamp(day)
        rows = {t: {"date": d, **bars(t, d).iloc[-1].to_dict()} for t in panel.close.columns
                if BY_TICKER.get(t) is None or BY_TICKER[t].exchange == "US"}
        return pd.DataFrame.from_dict(rows, orient="index")

    members = panel.meta[panel.meta["asset_class"] == "stock"][["name", "sector", "industry", "index_weight"]].copy()
    members["is_sp500"] = True
    monkeypatch.setattr(sp500, "build", lambda: members)
    monkeypatch.setattr(eodhd, "history", history)
    monkeypatch.setattr(eodhd, "bulk_last_day", bulk)
    monkeypatch.setattr(eodhd, "corporate_actions", lambda key, day, exchange="US": {"splits": pd.DataFrame(), "dividends": pd.DataFrame()})
    # A name's own dividend and split lists (unit U-B1b): never read unless a test gives them (no provider call).
    monkeypatch.setattr(eodhd, "dividends", lambda *a, **k: pytest.fail("eodhd.dividends read; the test gives none"))
    monkeypatch.setattr(eodhd, "splits", lambda *a, **k: pytest.fail("eodhd.splits read; the test gives none"))
    monkeypatch.setattr(eodhd, "intraday", lambda *a, **k: pd.DataFrame(columns=["open", "high", "low", "close", "volume"]))
    monkeypatch.setattr(fred, "series", lambda sid, key, start=None: panel.macro[sid].loc[:cut] if sid in panel.macro else pd.Series(dtype=float))
    monkeypatch.setattr(fred, "release_dates", lambda key, start, end: pd.DataFrame([
        {"event_key": "CPI", "name": "Consumer Price Index", "date": panel.dates[-4], "time_et": "08:30", "source": "fred"}]))
    monkeypatch.setattr(treasury, "yield_curve", lambda y: panel.macro[["DGS10", "DGS2", "DGS30"]].loc[str(y)])
    monkeypatch.setattr(treasury, "daily_curve", lambda: pd.DataFrame())   # never the network in tests
    monkeypatch.setattr(finnhub, "earnings", lambda *a, **k: pd.DataFrame())
    monkeypatch.setattr(fomc, "meetings", lambda: pd.DataFrame([
        {"event_key": "FOMC", "name": "FOMC statement", "date": panel.dates[-30], "time_et": "14:00",
         "source": "federalreserve.gov"}]))
    monkeypatch.setattr(gkg, "coverage", lambda days, **k: pd.DataFrame())
    monkeypatch.setattr(stooq, "history", lambda t: panel.close[t])
    monkeypatch.setattr(jobs, "today_et", lambda: panel.dates[-1].date())

    def alfred(key):   # ALFRED as of the day: one payrolls print, a failing unemployment series, nothing else
        def get(sid, day):
            calls.setdefault("alfred", []).append((sid, str(day.date())))
            if sid == "UNRATE":
                raise TimeoutError("slow")
            if sid != "PAYEMS":
                return []
            return [{"date": str((day - pd.Timedelta(days=40)).date()),
                     "realtime_start": str((day - pd.Timedelta(days=5)).date()), "realtime_end": "9999-12-31",
                     "value": "159000"}]
        return get

    monkeypatch.setattr(conditions, "alfred_fetch", alfred)

    def first_prints(key, years=surprises.YEARS):   # CPI's index rising 0.2% a month, first printed monthly
        def get(sid, day):   # the table's read (YEARS back) and, separately, the page history's (FETCH_YEARS)
            calls.setdefault("surprises" if years == surprises.YEARS else "long_reads", []).append((sid, str(day.date())))
            months = pd.date_range(end=day - pd.DateOffset(months=1), periods=30, freq="MS")
            rel = [min((m + pd.DateOffset(months=1)).replace(day=day.day), day) for m in months]
            rel[-1] = day
            return [{"date": str(m.date()), "realtime_start": str(r.date()), "realtime_end": "9999-12-31",
                     "value": str(300 * 1.002 ** k)} for k, (m, r) in enumerate(zip(months, rel, strict=True))]
        return get

    monkeypatch.setattr(surprises, "alfred_fetch", first_prints)
    return calls, cut


def test_bootstrap_then_daily_run(tmp_path, fake_sources, panel):
    calls, cut = fake_sources
    s = Settings(eodhd_key="x", fred_key="x", finnhub_key="x", cache_dir=tmp_path)
    store = CacheStore(tmp_path / "cache")
    jobs.bootstrap(s, store, years=20, log_fn=lambda *_: None)
    assert calls["history"] == len(store.instruments(industry=True))   # the 16 industry funds too
    assert store.load_panel().last_date() == cut

    day = panel.dates[-4].date()
    rc = jobs.run_daily(s, store, day, tmp_path / "reports", log_fn=lambda *_: None)
    assert rc == 0
    p = store.load_panel()
    assert p.last_date().date() == day
    pd.testing.assert_series_equal(p.close["SPY"].loc[:str(day)], panel.close["SPY"].loc[:str(day)],
                                   check_names=False, check_freq=False)
    text = (tmp_path / "reports" / f"{day}.txt").read_text()
    assert "flags today" in text and "Consumer Price Index" in text
    assert (tmp_path / "cache" / "results" / f"{day}.json").exists()


def test_daily_run_saves_when_news_topics_never_recover(tmp_path, fake_sources, panel, monkeypatch):
    s = Settings(eodhd_key="x", fred_key="x", finnhub_key="x", cache_dir=tmp_path)
    store = CacheStore(tmp_path / "cache")
    jobs.bootstrap(s, store, years=20, log_fn=lambda *_: None)

    def coverage(days, **k):
        df = pd.DataFrame()
        df.attrs["missing"] = list(gkg.THEME_MAP)
        return df

    monkeypatch.setattr(gkg, "coverage", coverage)
    logged = []
    day = panel.dates[-4].date()
    assert jobs.run_daily(s, store, day, tmp_path / "reports", log_fn=logged.append) == 0
    pack = json.loads((tmp_path / "cache" / "results" / f"{day}.json").read_text())
    assert pack["news"]["missing_today"] == list(gkg.THEME_MAP) and "did not run" in pack["news"]["note"]
    assert pack["news"]["check"] == "did_not_run"
    assert "NEWS CHECK DID NOT RUN" in (tmp_path / "reports" / f"{day}.txt").read_text()
    assert any("GDELT GKG: no coverage for 5 of 5 topics" in str(m) for m in logged)


def _gkg_frame(days, value, files=None):
    idx = [pd.Timestamp(d) for d in days]
    df = pd.DataFrame({t: [value] * len(idx) for t in gkg.THEME_MAP}, index=idx)
    files = files or {}
    df.attrs.update(missing=[], refused=None, not_covered=list(gkg.NOT_COVERED),
                    days={str(pd.Timestamp(d).date()): {"files_read": files.get(str(pd.Timestamp(d).date()), 24),
                                                        "files_missing": 0, "records": 1000} for d in days})
    return df


def _news_rows(store):
    rows = store._read("macro", MACRO_COLS)
    news = rows[rows["series"].str.startswith("news:")]
    return news.assign(date=news["date"].astype(str)).groupby("date")["value"].agg(set).to_dict()


def test_the_news_window_reaches_back_to_the_previous_trading_day():
    assert jobs.news_days(date(2026, 12, 2)) == [date(2026, 11, 30), date(2026, 12, 1), date(2026, 12, 2)]
    # Monday: Friday is in the window, so Friday's UTC day (open at its own run) is stored by Monday's.
    assert jobs.news_days(date(2026, 11, 30))[0] == date(2026, 11, 27)
    # After the Thanksgiving holiday (Thu 2026-11-26): Friday's window reaches Wednesday.
    assert jobs.news_days(date(2026, 11, 27))[0] == date(2026, 11, 25)


@pytest.mark.parametrize("now,files,closed", [
    ("2026-12-01T22:30:00Z", 22, False),     # the nightly run: the UTC day is still open
    ("2026-12-01T23:59:00Z", 23, False),
    ("2026-12-01T23:50:00Z", 24, True),      # every file read
    ("2026-12-02T00:00:00Z", 21, True),      # ended: stored with 20 to 23 files (the 20-file rule stays)
    ("2026-12-02T12:00:00Z", None, True),
])
def test_a_utc_day_is_closed_once_it_has_ended_or_all_its_files_were_read(now, files, closed):
    assert jobs.news_day_closed(pd.Timestamp("2026-12-01"), files, pd.Timestamp(now)) is closed


def test_the_open_utc_day_is_not_stored_and_the_next_night_stores_it(tmp_path, monkeypatch):
    store = CacheStore(tmp_path / "cache")
    day = date(2026, 12, 1)
    monkeypatch.setattr(gkg, "coverage", lambda days, **k: _gkg_frame(days, 1.5, {"2026-12-01": 22}))
    monkeypatch.setattr(jobs, "utc_now", lambda: pd.Timestamp("2026-12-01T22:20:00Z"))
    logged, prov = [], {}
    jobs.update_news(store, day, logged.append, provisional=prov)
    assert "2026-12-01" not in _news_rows(store) and {"2026-11-29", "2026-11-30"} <= set(_news_rows(store))
    assert prov == {"date": "2026-12-01", "values": dict.fromkeys(gkg.THEME_MAP, 1.5), "files_read": 22,
                    "files_expected": 24}
    assert any("2026-12-01 is still open in UTC (22 of 24 files): not stored" in m for m in logged)
    # The next night: the day has ended; read again (now 23 files, which GDELT finished publishing), it is stored.
    monkeypatch.setattr(gkg, "coverage", lambda days, **k: _gkg_frame(days, 2.5, {"2026-12-01": 23, "2026-12-02": 22}))
    monkeypatch.setattr(jobs, "utc_now", lambda: pd.Timestamp("2026-12-02T22:20:00Z"))
    prov = {}
    jobs.update_news(store, date(2026, 12, 2), lambda *_: None, provisional=prov)
    rows = _news_rows(store)
    assert rows["2026-12-01"] == {2.5} and rows["2026-11-30"] == {1.5} and "2026-12-02" not in rows
    assert prov["date"] == "2026-12-02" and prov["files_read"] == 22
    # A day already closed at its run (a late entry after midnight UTC) is stored then, and gives no provisional.
    monkeypatch.setattr(jobs, "utc_now", lambda: pd.Timestamp("2026-12-03T00:20:00Z"))
    prov = {}
    jobs.update_news(store, date(2026, 12, 2), lambda *_: None, provisional=prov)
    assert _news_rows(store)["2026-12-02"] == {2.5} and prov == {}


def test_the_daily_run_reads_gkg_for_its_day_and_the_two_before_and_never_changes_a_stored_value(
        tmp_path, fake_sources, panel, monkeypatch):
    s = Settings(eodhd_key="x", fred_key="x", finnhub_key="x", cache_dir=tmp_path)
    store = CacheStore(tmp_path / "cache")
    jobs.bootstrap(s, store, years=20, log_fn=lambda *_: None)
    asked = []

    def coverage(days, **k):
        asked.append([str(d) for d in days])
        return _gkg_frame(days, 2.0 if len(asked) > 1 else 1.0)

    monkeypatch.setattr(gkg, "coverage", coverage)
    day = panel.dates[-4].date()
    logged = []
    jobs.update_news(store, day - timedelta(days=1), logged.append)        # an earlier run stored 1.0
    assert jobs.run_daily(s, store, day, tmp_path / "reports", log_fn=logged.append) == 0
    want = [str(d) for d in jobs.news_days(day)]
    assert want[-3:] == [str(day - timedelta(days=k)) for k in (2, 1, 0)]
    assert asked == [[str(d) for d in jobs.news_days(day - timedelta(days=1))], want]
    rows = store._read("macro", MACRO_COLS)
    news = rows[rows["series"].str.startswith("news:")]
    by_day = news.assign(date=news["date"].astype(str)).groupby("date")["value"].agg(set).to_dict()
    # Days the earlier run stored keep 1.0; only the new day is written, at 2.0 (the days have ended).
    assert by_day == {**{d: {2.0} for d in want}, **{d: {1.0} for d in asked[0]}}
    assert set(news["source"]) == {gkg.SOURCE}
    assert f"GDELT GKG: {len(gkg.THEME_MAP)} new rows" in " ".join(map(str, logged))
    pack = json.loads((tmp_path / "cache" / "results" / f"{day}.json").read_text())
    assert pack["news"]["check"] == "ran" and pack["news"]["citation"] == gkg.CITATION
    assert pack["news"]["provisional"] is None


def test_the_daily_run_on_an_open_utc_day_uses_its_shares_provisionally_and_stores_none(
        tmp_path, fake_sources, panel, monkeypatch):
    s = Settings(eodhd_key="x", fred_key="x", finnhub_key="x", cache_dir=tmp_path)
    store = CacheStore(tmp_path / "cache")
    jobs.bootstrap(s, store, years=20, log_fn=lambda *_: None)
    day = panel.dates[-4].date()
    monkeypatch.setattr(gkg, "coverage", lambda days, **k: _gkg_frame(days, 3.0, {str(day): 22}))
    monkeypatch.setattr(jobs, "utc_now", lambda: pd.Timestamp(f"{day}T22:20:00Z"))
    assert jobs.run_daily(s, store, day, tmp_path / "reports", log_fn=lambda *_: None) == 0
    assert str(day) not in _news_rows(store)
    news = json.loads((tmp_path / "cache" / "results" / f"{day}.json").read_text())["news"]
    assert news["check"] == "ran" and news["with_data_today"] == len(gkg.THEME_MAP)
    assert news["provisional"] == {"files_read": 22, "files_expected": 24, "stored": False}
    assert "Today's shares are provisional: 22 of 24 hourly GDELT files" in news["note"]
    assert "provisional: 22 of 24" in (tmp_path / "reports" / f"{day}.txt").read_text()


def test_gkg_news_is_not_stored_beside_another_source(tmp_path, monkeypatch):
    store = CacheStore(tmp_path / "cache")
    store.upsert_macro(pd.DataFrame([{"series": "news:inflation", "date": "2026-11-27", "value": 0.5,
                                      "source": "gdelt"}]))
    monkeypatch.setattr(gkg, "coverage", lambda days, **k: pytest.fail("fetched despite a foreign source"))
    logged = []
    assert jobs.update_news(store, date(2026, 11, 30), logged.append) == 0
    assert store.macro_sources("news:") == {"news:inflation": {"gdelt"}}
    assert "news:inflation (gdelt)" in logged[0]


def test_holiday_is_a_clean_no_op(tmp_path, fake_sources, panel, monkeypatch):
    s = Settings(eodhd_key="x", cache_dir=tmp_path)
    store = CacheStore(tmp_path / "cache")
    store.upsert_instruments(jobs.build_instruments(lambda *_: None))

    def never(*a, **k):
        raise AssertionError("no fetch on a closed day")

    monkeypatch.setattr(eodhd, "bulk_last_day", never)
    logged = []
    for closed in (date(2026, 11, 26), date(2026, 11, 28), date(2026, 7, 3)):  # Thanksgiving, a Saturday, July 4 observed
        assert jobs.run_daily(s, store, closed, tmp_path, log_fn=logged.append) == 0
    assert all("market is closed" in m for m in logged)
    assert not (tmp_path / "cache" / "results").exists()


def test_trading_day_without_closes_warns_then_fails_on_the_last_entry(tmp_path, fake_sources, panel, monkeypatch):
    s = Settings(eodhd_key="x", cache_dir=tmp_path)
    store = CacheStore(tmp_path / "cache")
    store.upsert_instruments(jobs.build_instruments(lambda *_: None))
    monkeypatch.setattr(eodhd, "bulk_last_day", lambda *a, **k: pd.DataFrame(columns=["date"]))
    logged = []
    # G3-2. Not posted yet on a non-final entry: expected, the next entry retries; a warning, not red.
    assert jobs.run_daily(s, store, date(2026, 11, 27), tmp_path, log_fn=logged.append) == 0
    assert any(m.startswith("::warning::") and "no closing prices yet" in m for m in logged)
    logged.clear()
    assert jobs.run_daily(s, store, date(2026, 11, 27), tmp_path, log_fn=logged.append, final=True) == 1
    assert any("no closing prices yet" in m and "shows red" in m and "Nothing retries today" in m for m in logged)
    assert not any(m.startswith("::warning::") for m in logged)
    assert not (tmp_path / "cache" / "results").exists()


def test_a_second_scheduled_run_finds_the_day_saved(tmp_path, fake_sources, panel, monkeypatch):
    s = Settings(eodhd_key="x", fred_key="x", finnhub_key="x", cache_dir=tmp_path)
    store = CacheStore(tmp_path / "cache")
    jobs.bootstrap(s, store, years=20, log_fn=lambda *_: None)
    day = panel.dates[-4].date()
    monkeypatch.setattr(jobs.clock, "is_trading_day", lambda d: True)  # synthetic dates ignore NYSE holidays
    assert jobs.run_daily(s, store, day, tmp_path / "reports", log_fn=lambda *_: None, skip_if_saved=True) == 0
    assert store.has_day(day)
    monkeypatch.setattr(eodhd, "bulk_last_day", lambda *a, **k: (_ for _ in ()).throw(AssertionError("refetched")))
    logged = []
    assert jobs.run_daily(s, store, day, tmp_path / "reports", log_fn=logged.append, skip_if_saved=True) == 0
    assert logged == [f"{day}: already saved complete by an earlier run; nothing to do."]


def test_a_catch_up_says_whether_its_day_was_saved_before(tmp_path, fake_sources, panel, monkeypatch):
    """The gate's catch-up (`run --date D --skip-if-saved`) writes saved_before to GITHUB_OUTPUT; daily.yml then
    skips the brief, cases and scoring for a day already saved complete (test_gate.py checks the conditions)."""
    from types import SimpleNamespace as NS

    from mca import cli

    s = Settings(eodhd_key="x", fred_key="x", finnhub_key="x", cache_dir=tmp_path / "cache")
    store = CacheStore(tmp_path / "cache")
    jobs.bootstrap(s, store, years=20, log_fn=lambda *_: None)
    monkeypatch.setattr(cli, "_store", lambda s: store)
    monkeypatch.setattr(jobs.clock, "is_trading_day", lambda d: True)
    day = panel.dates[-4].date()
    out = tmp_path / "out"
    a = NS(date=str(day), reports=str(tmp_path / "reports"), skip_if_saved=True, final=False)
    assert cli.cmd_run(a, s, env={"GITHUB_OUTPUT": str(out)}) == 0 and store.has_day(day)
    assert out.read_text() == "saved_before=false\n"
    monkeypatch.setattr(eodhd, "bulk_last_day", lambda *a, **k: (_ for _ in ()).throw(AssertionError("refetched")))
    out.unlink()
    assert cli.cmd_run(a, s, env={"GITHUB_OUTPUT": str(out)}) == 0
    assert out.read_text() == "saved_before=true\n"
    # Outside Actions nothing is written.
    out.unlink()
    assert cli.cmd_run(a, s, env={}) == 0 and not out.exists()


def test_an_incomplete_save_goes_red_and_the_next_entry_recomputes_it(tmp_path, fake_sources, panel, monkeypatch):
    """G: a degraded save is saved (it has a page) but marked incomplete and exits 1; --skip-if-saved
    recomputes it on the next entry, and only a complete day is skipped."""
    from mca.data.http import SourceError

    s = Settings(eodhd_key="x", fred_key="x", finnhub_key="x", cache_dir=tmp_path)
    store = CacheStore(tmp_path / "cache")
    jobs.bootstrap(s, store, years=20, log_fn=lambda *_: None)
    day = panel.dates[-4].date()
    monkeypatch.setattr(jobs.clock, "is_trading_day", lambda d: True)
    # A same-night run: on a run for a past day a failed list refuses the run (test_rebase_past_day.py).
    monkeypatch.setattr(jobs, "today_et", lambda: day)
    ok_actions = eodhd.corporate_actions
    monkeypatch.setattr(eodhd, "corporate_actions",
                        lambda *a, **k: (_ for _ in ()).throw(SourceError("EODHD: 503")))
    logged = []
    assert jobs.run_daily(s, store, day, None, log_fn=logged.append, skip_if_saved=True) == 0
    assert store.day_status(day) == "incomplete"
    c = store.load_pack(day)["completeness"]
    assert c["complete"] is False and any("split and dividend list not fetched" in r for r in c["reasons"])
    assert any("saved INCOMPLETE" in m for m in logged)
    # The next entry: the source answers again, the day is recomputed and saved complete.
    monkeypatch.setattr(eodhd, "corporate_actions", ok_actions)
    logged = []
    assert jobs.run_daily(s, store, day, None, log_fn=logged.append, skip_if_saved=True) == 0
    assert logged[0] == f"{day}: saved earlier but incomplete; recomputing."
    assert store.day_status(day) == "complete" and store.load_pack(day)["completeness"] == {"complete": True,
                                                                                              "reasons": []}
    # Only now is the day skipped.
    monkeypatch.setattr(eodhd, "bulk_last_day", lambda *a, **k: (_ for _ in ()).throw(AssertionError("refetched")))
    assert jobs.run_daily(s, store, day, None, log_fn=lambda *_: None, skip_if_saved=True) == 0


def test_a_scheduled_recompute_of_an_incomplete_day_says_whether_its_hash_was_kept_or_replaced(
        tmp_path, fake_sources, panel, monkeypatch):
    """The scheduled way a saved day is re-saved: an incomplete day recomputed by the next entry (the planner,
    2026-12-03). The same by value: the "kept" line; changed by value (the source answered): the "replaced" line,
    with the old and the new hash."""
    from mca.data.http import SourceError

    s, store = _booted(tmp_path, monkeypatch)
    day = panel.dates[-4].date()
    # A same-night run, as the scheduled recompute is: on a run for a past day a failed list refuses the run
    # (test_rebase_past_day.py).
    monkeypatch.setattr(jobs, "today_et", lambda: day)
    ok_actions = eodhd.corporate_actions
    monkeypatch.setattr(eodhd, "corporate_actions",
                        lambda *a, **k: (_ for _ in ()).throw(SourceError("EODHD: 503")))
    assert jobs.run_daily(s, store, day, None, log_fn=lambda *_: None, skip_if_saved=True) == 0
    first = store.stored_pack_hash(day)
    logged: list[str] = []
    assert jobs.run_daily(s, store, day, None, log_fn=logged.append, skip_if_saved=True) == 0
    assert logged[0] == f"{day}: saved earlier but incomplete; recomputing."
    assert f"{day}: pack unchanged by value; stored hash kept ({first})" in logged
    assert not [m for m in logged if "stored hash replaced" in m] and store.day_status(day) == "incomplete"
    monkeypatch.setattr(eodhd, "corporate_actions", ok_actions)
    logged = []
    assert jobs.run_daily(s, store, day, None, log_fn=logged.append, skip_if_saved=True) == 0
    assert logged[0] == f"{day}: saved earlier but incomplete; recomputing." and store.day_status(day) == "complete"
    now = store.stored_pack_hash(day)
    assert now != first
    assert f"{day}: pack changed by value; stored hash replaced ({first} -> {now}); kept brief cleared" in logged
    assert not [m for m in logged if "stored hash kept" in m]


def test_a_failed_macro_or_intraday_fetch_marks_the_day_incomplete(tmp_path, fake_sources, panel, monkeypatch):
    from mca.data.http import SourceError

    s = Settings(eodhd_key="x", fred_key="x", finnhub_key="x", cache_dir=tmp_path)
    store = CacheStore(tmp_path / "cache")
    jobs.bootstrap(s, store, years=20, log_fn=lambda *_: None)
    day = panel.dates[-4].date()
    monkeypatch.setattr(jobs.clock, "is_trading_day", lambda d: True)
    monkeypatch.setattr(treasury, "yield_curve", lambda y: (_ for _ in ()).throw(SourceError("Treasury: 500")))
    monkeypatch.setattr(eodhd, "intraday", lambda *a, **k: (_ for _ in ()).throw(SourceError("EODHD: 429")))
    assert jobs.run_daily(s, store, day, None, log_fn=lambda *_: None) == 0
    reasons = store.load_pack(day)["completeness"]["reasons"]
    assert any(r.startswith("Treasury yield curve") for r in reasons)
    assert any(r.startswith("intraday bars for") for r in reasons)


def test_the_00_15_utc_entry_scores_the_new_york_day():
    from datetime import UTC, datetime

    # Tuesday 00:15 UTC is Monday evening in New York, in winter (UTC-5) and summer (UTC-4).
    assert jobs.today_et(datetime(2026, 12, 1, 0, 15, tzinfo=UTC)) == date(2026, 11, 30)
    assert jobs.today_et(datetime(2026, 7, 7, 0, 15, tzinfo=UTC)) == date(2026, 7, 6)
    assert jobs.today_et(datetime(2026, 11, 30, 23, 15, tzinfo=UTC)) == date(2026, 11, 30)


def test_one_failed_history_refetch_holds_that_ticker_back(tmp_path, fake_sources, panel, monkeypatch):
    s = Settings(eodhd_key="x", fred_key="x", finnhub_key="x", cache_dir=tmp_path)
    store = CacheStore(tmp_path / "cache")
    jobs.bootstrap(s, store, years=20, log_fn=lambda *_: None)
    day = panel.dates[-4].date()
    monkeypatch.setattr(jobs.clock, "is_trading_day", lambda d: True)
    stocks = sorted(panel.meta[panel.meta["asset_class"] == "stock"].index)[:3]
    monkeypatch.setattr(eodhd, "corporate_actions", lambda key, d, exchange="US": {
        "splits": pd.DataFrame(), "dividends": pd.DataFrame({"code": stocks})})
    real = eodhd.history
    fetched = []

    def history(sym, key, start=None, end=None):
        t = sym.rsplit(".", 1)[0]
        if t == stocks[0] and end is None:
            raise jobs.SourceError("HTTP 502")
        fetched.append(t)
        return real(sym, key, start, end)

    monkeypatch.setattr(eodhd, "history", history)
    logged = []
    # Saved, but incomplete (a name is held back): a warning, and a later entry retries the re-fetch.
    assert jobs.run_daily(s, store, day, tmp_path / "reports", log_fn=logged.append) == 0
    assert logged[-1].startswith("::warning::") and "saved INCOMPLETE" in logged[-1]
    assert store.day_status(day) == "incomplete"
    assert set(stocks[1:]) <= set(fetched)  # the failure did not stop the others
    pack = json.loads((tmp_path / "cache" / "results" / f"{day}.json").read_text())
    held = [q for q in pack["data_quality"] if q["ticker"] == stocks[0]]
    assert len(held) == 1 and "not re-fetched" in held[0]["reason"]
    assert any(f"held back from today's checks: {stocks[0]}" in m for m in logged)
    assert all(stocks[0] not in (c.get("members") or [c.get("subject")]) for c in pack["cards"])


def test_verify_passes_when_sources_agree(tmp_path, fake_sources):
    s = Settings(eodhd_key="x", fred_key="x", finnhub_key="x", cache_dir=tmp_path)
    store = CacheStore(tmp_path / "cache")
    jobs.bootstrap(s, store, years=20, tickers=["SPY", "QQQ", "TLT"], log_fn=lambda *_: None)
    assert jobs.verify(store, ["SPY", "QQQ", "TLT"], 100, log_fn=lambda *_: None) == 0


def test_dull_days_are_calm(panel):
    days = jobs.dull_days(panel, 5)
    r = panel.returns()["SPY"]
    assert len(days) == 5
    assert all(abs(r[d]) < r.abs().iloc[-500:].median() for d in days)


def test_verify_falls_back_to_fred_when_stooq_refuses(tmp_path, fake_sources, panel, monkeypatch):
    s = Settings(eodhd_key="x", fred_key="x", finnhub_key="x", cache_dir=tmp_path)
    store = CacheStore(tmp_path / "cache")
    jobs.bootstrap(s, store, years=20, tickers=["SPY"], log_fn=lambda *_: None)

    def refuse(t):
        raise jobs.SourceError("connection reset")

    monkeypatch.setattr(stooq, "history", refuse)
    monkeypatch.setattr(fred, "series", lambda sid, key, start=None: panel.close["SPY"] if sid == "SP500" else pd.Series(dtype=float))
    lines = []
    assert jobs.verify(store, ["SPY"], 100, fred_key="x", log_fn=lines.append) == 0
    assert "FRED SP500" in lines[0]


def _members_panel(bad_day=None):
    """A cap-weighted index of three stocks whose weights drift a lot (one triples)."""
    from mca.panel import Panel

    rng = np.random.default_rng(3)
    days = pd.bdate_range("2025-01-01", periods=120)
    rets = pd.DataFrame(rng.normal(0, 0.02, (len(days), 3)), index=days, columns=["AAA", "BBB", "CCC"])
    rets["AAA"] += 0.01  # AAA roughly triples, so today's weights are far from the early ones
    prices = (1 + rets).cumprod() * 100
    shares = pd.Series({"AAA": 1.0, "BBB": 3.0, "CCC": 2.0})
    cap = prices * shares
    spy = cap.sum(axis=1) / cap.sum(axis=1).iloc[0] * 500
    w = cap.iloc[-1] / cap.iloc[-1].sum()  # what SPY's holdings file says today
    if bad_day is not None:
        prices.iloc[bad_day, 0] *= 1.06  # one wrong price level for the biggest member
    close = pd.concat([prices, spy.rename("SPY")], axis=1)
    meta = pd.DataFrame({"asset_class": ["stock"] * 3 + ["equity_index"],
                         "index_weight": list(w) + [np.nan]}, index=[*w.index, "SPY"])
    return Panel(close=close, volume=close * 0 + 1, meta=meta)


def test_index_rebuilt_from_members_matches_spy():
    from mca.stats import quality

    p = _members_panel()
    gap = (p.returns()["SPY"] - quality.index_from_members(p)).dropna()
    assert gap.abs().max() < 1e-9  # drifted weights are exact for a cap-weighted index
    lines = []
    assert jobs._check_members(p, 100, 0.005, lines.append) == 0 and "ok" in lines[0]


def test_one_bad_member_bar_is_found():
    p = _members_panel(bad_day=60)
    lines = []
    assert jobs._check_members(p, 100, 0.005, lines.append) == 1
    # A wrong level shows twice: up on the bad day, back down the next.
    assert "2 days apart" in lines[0] and "AAA" in lines[1] and "AAA" in lines[2]


def test_a_day_missing_from_the_second_source_is_not_a_two_day_return():
    from mca.stats import quality

    days = pd.bdate_range("2026-06-22", periods=5)
    spy = pd.Series([100, 101, 102, 103, 104.0], index=days)
    fred = spy.drop(days[2])  # FRED skips a day (it does, now and then)
    assert quality.compare_sources(spy, fred).empty


def test_prices_command_shows_stored_rows(tmp_path, fake_sources, capsys, monkeypatch):
    from mca import cli

    s = Settings(eodhd_key="x", fred_key="x", finnhub_key="x", cache_dir=tmp_path)
    store = CacheStore(tmp_path / "cache")
    jobs.bootstrap(s, store, years=20, tickers=["SPY"], log_fn=lambda *_: None)
    monkeypatch.setattr(cli, "_store", lambda _s: store)
    rows = store.price_rows(["SPY"], "2000-01-01", "2100-01-01")
    last = pd.to_datetime(rows["date"]).max()
    start = (last - pd.Timedelta(days=10)).date().isoformat()
    assert cli.cmd_prices(type("A", (), {"tickers": "SPY", "start": start, "end": last.date().isoformat()})(), s) == 0
    out = capsys.readouterr().out
    assert "SPY" in out and "ret_adj" in out and "fresh_close" in out


def _index_with_blip(spy: pd.Series, day: int, size: float = 0.007) -> pd.Series:
    """The index SPY tracks, differing from SPY on one day only: SPY dipped below its holdings, then caught up."""
    idx = spy.copy()
    idx.iloc[day] *= 1 + size
    return idx


def test_fund_parting_from_its_index_is_reported_not_failed(tmp_path, fake_sources, panel, monkeypatch):
    s = Settings(eodhd_key="x", fred_key="x", finnhub_key="x", cache_dir=tmp_path)
    store = CacheStore(tmp_path / "cache")
    jobs.bootstrap(s, store, years=20, tickers=["SPY"], log_fn=lambda *_: None)
    index = _index_with_blip(panel.close["SPY"], -30)
    monkeypatch.setattr(fred, "series", lambda sid, key, start=None: index if sid == "SP500" else pd.Series(dtype=float))
    lines = []
    assert jobs.verify(store, ["SPY"], 100, fred_key="x", log_fn=lines.append) == 0  # Stooq confirms the price
    text = "\n".join(lines)
    assert "SPY vs Stooq: 100 overlapping days, ok" in text
    assert "market events, not data errors" in text and str(index.index[-30].date()) in text


def test_index_alone_cannot_clear_a_gap(tmp_path, fake_sources, panel, monkeypatch):
    s = Settings(eodhd_key="x", fred_key="x", finnhub_key="x", cache_dir=tmp_path)
    store = CacheStore(tmp_path / "cache")
    jobs.bootstrap(s, store, years=20, tickers=["SPY"], log_fn=lambda *_: None)

    def refuse(t):
        raise jobs.SourceError("connection reset")

    index = _index_with_blip(panel.close["SPY"], -30)
    monkeypatch.setattr(stooq, "history", refuse)
    monkeypatch.setattr(fred, "series", lambda sid, key, start=None: index if sid == "SP500" else pd.Series(dtype=float))
    lines = []
    assert jobs.verify(store, ["SPY"], 100, fred_key="x", log_fn=lines.append) == 1
    assert "its index; no second vendor answered" in lines[0]


def test_member_gap_is_explained_only_by_a_confirmed_price_and_an_agreeing_index():
    p = _members_panel()
    index = p.close["SPY"].copy()        # FRED's S&P 500: follows the members
    p.close.iloc[60, p.close.columns.get_loc("SPY")] *= 0.993  # SPY trades 0.7% below its holdings for a day
    lines = []
    assert jobs._check_members(p, 100, 0.005, lines.append, index, spy_confirmed=True) == 0
    assert "explained" in lines[0] and "market event" in "\n".join(lines)
    assert jobs._check_members(p, 100, 0.005, lambda *_: None, index, spy_confirmed=False) == 1
    assert jobs._check_members(p, 100, 0.005, lambda *_: None, _index_with_blip(p.close["SPY"], 70),
                               spy_confirmed=True) == 1  # the index does not side with the members


def test_benchmark_from_index_swaps_only_the_gap_days(panel):
    spy = panel.close["SPY"].dropna()
    index = spy.copy()
    index.iloc[-40:] *= 1.008          # from 40 days ago the index is 0.8% higher: one gap day, then in step
    alt, swapped = jobs.benchmark_from_index(panel, index)
    assert swapped == [spy.index[-40]]
    r_old, r_new = spy.pct_change(), alt.close["SPY"].dropna().pct_change()
    assert r_new[spy.index[-40]] == pytest.approx(r_old[spy.index[-40]] + 0.008 * (1 + r_old[spy.index[-40]]), abs=1e-9)
    others = r_old.index.drop(spy.index[-40])[1:]
    assert np.allclose(r_old[others], r_new[others])


def test_compare_benchmark_runs_both_ways(panel, plants):
    index = panel.close["SPY"].dropna().copy()
    day = plants.chip_crash
    index.loc[day:] *= 1.01
    lines = []
    jobs.compare_benchmark(panel, [str(day.date())], index, log_fn=lines.append)
    text = "\n".join(lines)
    assert "SPY replaced by its index on 1 days" in text and "SPY as its index" in text and "flagged both ways" in text


# ------------------------------------------------------------------ G2: what still read as complete
def _booted(tmp_path, monkeypatch, **kw):
    s = Settings(eodhd_key="x", fred_key="x", finnhub_key=kw.get("finnhub_key", "x"), cache_dir=tmp_path)
    store = CacheStore(tmp_path / "cache")
    jobs.bootstrap(s, store, years=20, log_fn=lambda *_: None)
    monkeypatch.setattr(jobs.clock, "is_trading_day", lambda d: True)
    return s, store


def _raise(e):
    def f(*a, **k):
        raise e
    return f


@pytest.mark.parametrize("target,attr,starts", [
    ("fred", "series", "FRED series "),
    ("fred", "release_dates", "FRED release calendar"),
    ("finnhub", "earnings", "Finnhub earnings"),
    ("fomc", "meetings", "FOMC calendar"),
])
def test_each_failed_source_is_an_issue(tmp_path, fake_sources, panel, monkeypatch, target, attr, starts):
    """G2-e: a mutation that drops any one of these issue lines leaves the day complete; this catches it."""
    from mca.data import http

    s, store = _booted(tmp_path, monkeypatch)
    mod = {"fred": fred, "finnhub": finnhub, "fomc": fomc}[target]
    monkeypatch.setattr(mod, attr, _raise(http.SourceError("answered 503")))
    day = panel.dates[-4].date()
    assert jobs.run_daily(s, store, day, None, log_fn=lambda *_: None) == 0
    assert any(r.startswith(starts) for r in store.load_pack(day)["completeness"]["reasons"])


def test_a_non_us_symbol_without_todays_row_is_an_issue(tmp_path, fake_sources, panel, monkeypatch):
    """G2-a(a). VIX, the FX pairs and bitcoin trade every NYSE day, so no row for the run day is late data."""
    from mca.data import http

    s, store = _booted(tmp_path, monkeypatch)
    day = panel.dates[-4].date()
    real = eodhd.history

    def history(sym, key, start=None, end=None):
        if sym.startswith("VIX."):
            return real(sym, key, start, pd.Timestamp(day) - pd.Timedelta(days=1))
        if sym.startswith("EURUSD."):
            raise http.SourceError("answered 503")
        return real(sym, key, start, end)

    monkeypatch.setattr(eodhd, "history", history)
    assert jobs.run_daily(s, store, day, None, log_fn=lambda *_: None) == 0
    reasons = store.load_pack(day)["completeness"]["reasons"]
    assert any(r.startswith(f"VIX has no row for {day}") for r in reasons)
    assert any(r.startswith("EURUSD history not fetched") for r in reasons)


def test_a_us_name_missing_from_the_bulk_file_is_an_issue_and_held_back(tmp_path, fake_sources, panel, monkeypatch):
    """G2-a(b). A name with no row, or only an older row, in the bulk file has no close today."""
    s, store = _booted(tmp_path, monkeypatch)
    day = panel.dates[-4].date()
    stocks = sorted(panel.meta[panel.meta["asset_class"] == "stock"].index)
    gone, stale = stocks[0], stocks[1]
    real = eodhd.bulk_last_day

    def bulk(key, d=None, exchange="US", symbols=None):
        b = real(key, d, exchange, symbols).drop(index=gone)
        b.loc[stale, "date"] = pd.Timestamp(d) - pd.Timedelta(days=1)
        return b

    monkeypatch.setattr(eodhd, "bulk_last_day", bulk)
    real_hist = eodhd.history   # the per-symbol end-of-day call has no row for them either
    monkeypatch.setattr(eodhd, "history", lambda sym, key, start=None, end=None: (
        pd.DataFrame(columns=eodhd.PRICE_COLS) if sym.split(".")[0] in (gone, stale) and start is not None
        and start == end else real_hist(sym, key, start, end)))
    assert jobs.run_daily(s, store, day, None, log_fn=lambda *_: None) == 0
    pack = store.load_pack(day)
    assert any("US names have no close today" in r and gone in r and stale in r
               for r in pack["completeness"]["reasons"])
    held = {q["ticker"] for q in pack["data_quality"]}
    assert {gone, stale} <= held
    assert all({gone, stale}.isdisjoint(c.get("members") or [c.get("subject")]) for c in pack["cards"])
    # H. The day is saved with its held-back set, and a re-analysis holds the same names back.
    assert {gone, stale} <= set(pack["held_back"])
    jobs.analyse(s, store, day, None, log_fn=lambda *_: None)
    assert {gone, stale} <= {q["ticker"] for q in store.load_pack(day)["data_quality"]}
    # A pack saved before held_back was stored: the names come from its data_quality.
    path = tmp_path / "cache" / "results" / f"{day}.json"
    old = json.loads(path.read_text())
    del old["held_back"]
    path.write_text(json.dumps(old))
    jobs.analyse(s, store, day, None, log_fn=lambda *_: None)
    assert {gone, stale} <= set(store.load_pack(day)["held_back"])


def test_an_fomc_page_with_no_meetings_parsed_is_an_issue(tmp_path, fake_sources, panel, monkeypatch):
    """G2-a(c). The page lists every meeting of the year, so a fetched page with none is broken."""
    s, store = _booted(tmp_path, monkeypatch)
    monkeypatch.setattr(fomc, "meetings", lambda: pd.DataFrame())
    day = panel.dates[-4].date()
    assert jobs.run_daily(s, store, day, None, log_fn=lambda *_: None) == 0
    assert any(r.startswith("FOMC calendar fetched but no meeting dates parsed")
               for r in store.load_pack(day)["completeness"]["reasons"])


def test_an_optional_key_that_is_not_set_is_declared_not_failed(tmp_path, fake_sources, panel, monkeypatch):
    """G2-c. No Finnhub key: a declared state on the pack, the day still complete and green."""
    s, store = _booted(tmp_path, monkeypatch, finnhub_key=None)
    monkeypatch.setattr(finnhub, "earnings", _raise(AssertionError("called without a key")))
    day = panel.dates[-4].date()
    assert jobs.run_daily(s, store, day, None, log_fn=lambda *_: None) == 0
    c = store.load_pack(day)["completeness"]
    assert c["complete"] is True and c["reasons"] == []
    assert c["not_configured"] == ["Finnhub earnings (FINNHUB_API_KEY not set): no earnings dates are fetched"]


def test_a_source_that_refuses_for_good_is_named_as_such(tmp_path, fake_sources, panel, monkeypatch):
    """G2-c. A 4xx other than 429 will not change on a retry; the reader's words follow the status (the planner,
    2026-12-05): 404/410 may be discontinued, 401/403 refused access, any other 4xx refused the request."""
    from mca.data import http

    s, store = _booted(tmp_path, monkeypatch)
    real = fred.series
    monkeypatch.setattr(fred, "series", lambda sid, key, start=None: (_raise(
        http.ClientError("answered 400: The series does not exist.", status=400))() if sid == "DGS2"
        else real(sid, key, start)))
    day = panel.dates[-4].date()
    assert jobs.run_daily(s, store, day, None, log_fn=lambda *_: None) == 0
    assert "FRED series DGS2 not fetched: the source refused the request" in store.load_pack(day)["completeness"][
        "reasons"]


def test_the_last_entry_says_nothing_retries_and_names_a_reason_that_recurred(tmp_path, fake_sources, panel,
                                                                              monkeypatch):
    """G2-d, and the planner's H note: a red last run reads as "source X down", with the by-hand command."""
    from mca.data import http

    s, store = _booted(tmp_path, monkeypatch)
    monkeypatch.setattr(treasury, "yield_curve", _raise(http.SourceError("answered 503")))
    day = panel.dates[-4].date()
    first: list[str] = []
    assert jobs.run_daily(s, store, day, None, log_fn=first.append, skip_if_saved=True) == 0   # G3-2
    assert first[-1].startswith("::warning::") and "shows red" not in first[-1]
    assert "A later schedule entry recomputes the day." in first[-1] and "earlier entry" not in first[-1]
    last: list[str] = []
    assert jobs.run_daily(s, store, day, None, log_fn=last.append, skip_if_saved=True, final=True) == 1
    assert "made the earlier entry incomplete too: Treasury yield curve" in last[-1] and "shows red" in last[-1]
    assert not last[-1].startswith("::warning::")
    assert "Nothing retries today" in last[-1] and f"mca run --date {day}" in last[-1]


def test_two_different_failures_of_one_source_read_as_the_same_reason(tmp_path, fake_sources, panel, monkeypatch):
    """The planner (2026-12-05): a stored reason carries no exception text, so a 503 on one entry and a timeout on
    the next are the same reason, "the source is down", and the last entry says it recurred. Each entry's run log
    keeps its own error."""
    from mca.data import http

    s, store = _booted(tmp_path, monkeypatch)
    day = panel.dates[-4].date()
    monkeypatch.setattr(treasury, "yield_curve", _raise(http.SourceError("https://x answered 503")))
    first: list[str] = []
    assert jobs.run_daily(s, store, day, None, log_fn=first.append, skip_if_saved=True) == 0
    monkeypatch.setattr(treasury, "yield_curve", _raise(http.SourceError("https://x failed after 4 attempts: "
                                                                          "ReadTimeoutError")))
    last: list[str] = []
    assert jobs.run_daily(s, store, day, None, log_fn=last.append, skip_if_saved=True, final=True) == 1
    reasons = store.load_pack(day)["completeness"]["reasons"]
    assert all("503" not in r and "Timeout" not in r and "://" not in r for r in reasons)
    assert "made the earlier entry incomplete too: Treasury yield curve" in last[-1]
    assert any("503" in x for x in first) and any("ReadTimeoutError" in x for x in last)


def test_a_legacy_pack_without_completeness_is_recomputed(tmp_path, fake_sources, panel, monkeypatch):
    """G2-e. The two live days were saved before the completeness key: the first scheduled entry must not skip them."""
    s, store = _booted(tmp_path, monkeypatch)
    day = panel.dates[-4].date()
    assert jobs.run_daily(s, store, day, None, log_fn=lambda *_: None) == 0
    path = tmp_path / "cache" / "results" / f"{day}.json"
    pack = json.loads(path.read_text())
    del pack["completeness"]
    path.write_text(json.dumps(pack))
    assert store.day_status(day) == "incomplete"
    logged: list[str] = []
    assert jobs.run_daily(s, store, day, None, log_fn=logged.append, skip_if_saved=True) == 0
    assert logged[0] == f"{day}: saved earlier but incomplete; recomputing."
    assert store.day_status(day) == "complete"


def test_a_measured_timing_is_kept_when_a_recompute_has_no_bars(tmp_path, fake_sources, panel, monkeypatch):
    """G2-b. A card timed by an earlier save keeps that timing when the recompute finds no bars for it."""
    s, store = _booted(tmp_path, monkeypatch)
    day = panel.dates[-4].date()
    assert jobs.run_daily(s, store, day, None, log_fn=lambda *_: None) == 0
    path = tmp_path / "cache" / "results" / f"{day}.json"
    pack = json.loads(path.read_text())
    assert pack["cards"] and pack["cards"][0]["timing"]["status"] == "unavailable"   # no bars served
    timed = {"applicable": True, "status": "small_move", "reason": "the move was under a quarter of a typical day's"}
    pack["cards"][0]["timing"] = timed
    path.write_text(json.dumps(pack))
    jobs.analyse(s, store, day, None, log_fn=lambda *_: None)
    assert store.load_pack(day)["cards"][0]["timing"] == timed


def _session_bars(panel, day, t):
    """Flat 5-minute bars at the day's close, Eastern wall clock, as eodhd.intraday returns them."""
    c = float(panel.close[t].loc[pd.Timestamp(day)])
    ts = pd.date_range(pd.Timestamp(day) + pd.Timedelta(hours=9, minutes=30), periods=78, freq="5min")
    return pd.DataFrame({"open": c, "high": c, "low": c, "close": c, "volume": 1000.0}, index=ts)


def test_the_daily_run_measures_30_minute_reactions_from_the_days_bars(tmp_path, fake_sources, panel, monkeypatch):
    """I. run_daily loads the panel with the run day's bars (load_panel(intraday_day=day)). Loaded with the default
    (the last stored day's bars), a recompute of an earlier day after a later one was saved measures the
    pre-market CPI's 30-minute reaction from nothing."""
    s, store = _booted(tmp_path, monkeypatch)
    day = panel.dates[-4].date()   # the fake FRED calendar puts CPI at 08:30 on this day
    monkeypatch.setattr(eodhd, "intraday", lambda sym, key, d, interval="5m": _session_bars(
        panel, d, sym.rsplit(".", 1)[0]) if sym.rsplit(".", 1)[0] in panel.close.columns else pd.DataFrame())
    jobs.run_daily(s, store, panel.dates[-3].date(), None, log_fn=lambda *_: None)   # a later day saved first
    jobs.run_daily(s, store, day, None, log_fn=lambda *_: None)                      # then the day recomputed
    rx = [r for r in store.load_pack(day)["reactions"] if r["event_key"] == "CPI" and r["ticker"] == "SPY"]
    assert len(rx) == 1 and rx[0]["r_30m"] is not None and np.isfinite(rx[0]["r_30m"])
    prior = float(panel.close["SPY"].loc[:pd.Timestamp(day)].iloc[-2])
    assert rx[0]["r_30m"] == pytest.approx(float(panel.close["SPY"].loc[pd.Timestamp(day)]) / prior - 1)


def test_a_split_or_dividend_re_fetches_that_history_on_the_new_basis(tmp_path, fake_sources, panel, monkeypatch):
    """V5. The re-fetch branch when it works: the name's whole stored history is replaced by the adjusted one,
    other names are untouched, and the day is complete."""
    s, store = _booted(tmp_path, monkeypatch)
    day = panel.dates[-4].date()
    t, other = sorted(panel.meta[panel.meta["asset_class"] == "stock"].index)[:2]
    monkeypatch.setattr(eodhd, "corporate_actions", lambda key, d, exchange="US": {
        "splits": pd.DataFrame(), "dividends": pd.DataFrame({"code": [t]})})
    real = eodhd.history
    starts = {}

    def history(sym, key, start=None, end=None):
        b = real(sym, key, start, end)
        if sym.rsplit(".", 1)[0] == t and end is None:   # the re-fetch: every past close on the new basis
            starts[t] = start
            b = real(sym, key, start, pd.Timestamp(day))
            b[["adj_close"]] = b[["adj_close"]] * 0.97
        return b

    monkeypatch.setattr(eodhd, "history", history)
    before = store.load_panel().close[other].copy()
    assert jobs.run_daily(s, store, day, None, log_fn=lambda *_: None) == 0
    assert store.day_status(day) == "complete"
    assert str(starts[t]).startswith(str(day.year - (30 if panel.meta.at[t, "in_universe"] else 11)))
    p = store.load_panel()
    old = panel.close[t].loc[:pd.Timestamp(day) - pd.Timedelta(days=1)].dropna()
    assert np.allclose(p.close[t].reindex(old.index), old * 0.97)
    pd.testing.assert_series_equal(p.close[other].loc[before.index], before, check_freq=False)
    assert t not in set(store.load_pack(day)["held_back"])


def test_the_daily_run_on_postgres(pg_url, tmp_path, fake_sources, panel, monkeypatch):
    """V5. run_daily end to end against PgStore: the day is saved complete in one go, and a second scheduled
    entry finds it saved and stops."""
    from mca.store import PgStore

    s = Settings(eodhd_key="x", fred_key="x", finnhub_key="x", cache_dir=tmp_path)
    store = PgStore(pg_url)
    tickers = ["SPY", "QQQ", "IWM", "TLT", "HYG", "GLD", "UUP", "USO", "SOXX", "XLK", "NVDA", "AMD", "AAPL"]
    jobs.bootstrap(s, store, years=20, tickers=tickers, log_fn=lambda *_: None)
    monkeypatch.setattr(jobs.clock, "is_trading_day", lambda d: True)
    day = panel.dates[-4].date()
    assert jobs.run_daily(s, store, day, tmp_path / "reports", log_fn=lambda *_: None) == 0
    assert store.day_status(day) == "complete"
    pack = store.load_pack(day)
    assert pack["date"] == str(day) and pack["completeness"]["complete"] is True
    with store.conn.cursor() as cur:
        cur.execute("select count(*) from anomalies where date = %s", (day,))
        assert cur.fetchone()[0] > 0
        cur.execute("select count(*) from event_reactions r join calendar_events e on e.id = r.event_id "
                    "where e.date = %s", (day,))
        assert cur.fetchone()[0] > 0
    store.conn.commit()
    logged: list[str] = []
    assert jobs.run_daily(s, store, day, None, log_fn=logged.append, skip_if_saved=True) == 0
    assert any("already saved" in m or "saved earlier" in m for m in logged), logged
    store.close()


def _extra(store, is_sp500):
    """A stored US stock outside the universe (a departed member or a delisted symbol): not in the bulk file."""
    store.upsert_instruments(pd.DataFrame({"name": ["Old Co"], "asset_class": ["stock"], "sector": ["Industrials"],
                                           "is_sp500": [is_sp500], "in_universe": [False], "exchange": ["US"]},
                                          index=["OLDCO"]))


def test_only_universe_names_and_current_members_must_have_a_close(tmp_path, fake_sources, panel, monkeypatch):
    """G3-1. A stored US name that is neither in the universe nor a current member may be absent from the
    bulk file: not an issue, the day is complete. Flagged as a current member, the same absence is one (shown on a
    day not yet stored: since plan 2 a run by hand of a day stored complete fetches and writes nothing)."""
    s, store = _booted(tmp_path, monkeypatch)
    day, later = panel.dates[-5].date(), panel.dates[-4].date()
    _extra(store, False)
    assert jobs.run_daily(s, store, day, None, log_fn=lambda *_: None) == 0
    assert store.day_status(day) == "complete"
    assert "OLDCO" not in {q["ticker"] for q in store.load_pack(day)["data_quality"]}
    _extra(store, True)
    pack = store.load_pack(day)
    assert jobs.run_daily(s, store, day, None, log_fn=lambda *_: None) == 1
    assert store.load_pack(day) == pack and store.day_status(day) == "complete"
    day = later
    assert jobs.run_daily(s, store, day, None, log_fn=lambda *_: None) == 0
    assert store.day_status(day) == "incomplete"
    assert any("OLDCO" in r for r in store.load_pack(day)["completeness"]["reasons"])


def test_a_rebuild_unflags_a_member_that_left_and_keeps_its_row(tmp_path, fake_sources, monkeypatch):
    """G3-1. is_sp500 follows a trusted member list; a failed fetch changes no flag; changes are logged."""
    monkeypatch.setattr(jobs, "MEMBERS_MIN", 1)     # the synthetic list is short
    store = CacheStore(tmp_path / "cache")
    _extra(store, True)
    meta = jobs.build_instruments(lambda *_: None)
    assert "OLDCO" not in meta.index and meta.attrs["members_fetched"]
    failed = meta.copy()
    failed.attrs = {}                       # as when the member list could not be fetched
    first = []
    jobs.save_instruments(store, failed, first.append)
    assert bool(store.instruments().at["OLDCO", "is_sp500"])
    assert any("new S&P 500 members, flagged:" in m for m in first)     # flags set are logged too
    logged = []
    jobs.save_instruments(store, meta, logged.append)
    stored = store.instruments()
    assert not bool(stored.at["OLDCO", "is_sp500"]) and stored.at["OLDCO", "name"] == "Old Co"   # row kept
    assert any("unflagged: OLDCO" in m for m in logged)
    members = meta.index[meta["is_sp500"].fillna(False).astype(bool)]
    assert len(members) and stored.loc[members, "is_sp500"].astype(bool).all()


def test_an_untrusted_member_list_clears_no_flag(tmp_path, fake_sources):
    """A fetched list outside 480-520 names (the synthetic one is short) keeps every stored flag."""
    store = CacheStore(tmp_path / "cache")
    _extra(store, True)
    meta = jobs.build_instruments(lambda *_: None)
    uni = meta.index[meta["in_universe"].fillna(False).astype(bool)][0]
    store.upsert_instruments(meta.loc[[uni]].assign(is_sp500=True))   # stored as a member
    logged = []
    jobs.save_instruments(store, meta, logged.append)
    stored = store.instruments()
    assert bool(stored.at["OLDCO", "is_sp500"]) and bool(stored.at[uni, "is_sp500"])
    assert any("outside 480-520: no flag is cleared" in m for m in logged)


def test_a_rebuild_that_would_unflag_too_many_is_refused(tmp_path, fake_sources, monkeypatch):
    monkeypatch.setattr(jobs, "MEMBERS_MIN", 1)
    store = CacheStore(tmp_path / "cache")
    for i in range(jobs.MAX_UNFLAG + 1):
        store.upsert_instruments(pd.DataFrame({"name": [f"Gone {i}"], "asset_class": ["stock"], "is_sp500": [True],
                                               "in_universe": [False], "exchange": ["US"]}, index=[f"GONE{i}"]))
    before = store.instruments()
    meta = jobs.build_instruments(lambda *_: None)
    logged = []
    with pytest.raises(jobs.MembershipError):
        jobs.save_instruments(store, meta, logged.append)
    assert "refused" in logged[-1] and "GONE0" in logged[-1] and "Nothing written" in logged[-1]
    pd.testing.assert_frame_equal(store.instruments(), before)      # nothing written
    logged = []
    with pytest.raises(jobs.MembershipError):
        jobs.preview_instruments(store, meta, logged.append)             # the dry run refuses the same way
    assert "refused" in logged[-1] and "dry run" not in " ".join(logged)
    pd.testing.assert_frame_equal(store.instruments(), before)


def _flag_lines(log: list[str]) -> list[str]:
    return [m for m in log if "S&P 500 members" in m]


def test_a_sectors_dry_run_writes_nothing_and_shows_what_the_rebuild_then_writes(tmp_path, fake_sources, monkeypatch):
    """`mca sectors --dry-run`. fake_sources stands in for the fetched member list and SPY weights (no web);
    MEMBERS_MIN is lowered because the synthetic list is short. The dry run leaves the stored table byte-identical,
    logs the same flag lines the write then logs, and names every sector or industry change and the weights; after
    the write, a second dry run finds nothing left to change, so what it reports is what the upsert does."""
    monkeypatch.setattr(jobs, "MEMBERS_MIN", 1)
    store = CacheStore(tmp_path / "cache")
    meta = jobs.build_instruments(lambda *_: None)
    members = meta.index[meta["is_sp500"].fillna(False).astype(bool)]
    moved, joined = members[0], members[1]
    jobs.save_instruments(store, meta.drop(index=joined), lambda *_: None)
    _extra(store, True)                                                         # a member that has left
    store.upsert_instruments(meta.loc[[moved]].assign(sector="Utilities", index_weight=0.5))
    path = tmp_path / "cache" / "instruments.parquet"
    before = path.read_bytes()

    dry = []
    out = jobs.preview_instruments(store, meta, dry.append)
    assert path.read_bytes() == before
    assert out["off"] == ["OLDCO"] and out["on"] == [joined] and out["added"] == [joined]
    assert out["reclassified"] == [(moved, "sector", "Utilities", meta.at[moved, "sector"])]
    assert f"  {moved} sector: Utilities -> {meta.at[moved, 'sector']}" in dry
    assert out["weights_changed"] == 1
    assert f"    {moved}: 50.0000% -> {meta.at[moved, 'index_weight']:.4%}" in dry
    assert dry[-1] == "dry run: nothing written"

    wrote = []
    jobs.save_instruments(store, meta, wrote.append)
    assert _flag_lines(wrote) == _flag_lines(dry) and _flag_lines(dry)
    again = []
    out = jobs.preview_instruments(store, meta, again.append)
    assert (out["off"], out["on"], out["reclassified"], out["weights_changed"], out["added"]) == ([], [], [], 0, [])
    assert "  no stored sector or industry would change" in again


def test_the_sectors_task_dry_run_writes_nothing_and_the_chance_task_is_offered(tmp_path, fake_sources, monkeypatch,
                                                                              capsys):
    """`mca sectors --dry-run` through the command line. The patched cli._store stands in for the database
    connection (a CacheStore); fake_sources for the fetched member list. Manual tasks offers both commands."""
    from pathlib import Path

    from mca import cli

    monkeypatch.setattr(jobs, "MEMBERS_MIN", 1)
    store = CacheStore(tmp_path / "cache")
    _extra(store, True)
    before = (tmp_path / "cache" / "instruments.parquet").read_bytes()
    monkeypatch.setattr(cli, "_store", lambda settings: store)
    assert cli.main(["sectors", "--dry-run"]) == 0
    out = capsys.readouterr().out
    assert "unflagged: OLDCO" in out and out.rstrip().endswith("dry run: nothing written")
    assert (tmp_path / "cache" / "instruments.parquet").read_bytes() == before
    wf = (Path(__file__).resolve().parents[2] / ".github" / "workflows" / "manual.yml").read_text()
    opts = [o.strip() for o in re.search(r"options: \[([^\]]*)\]", wf).group(1).split(",")]
    assert "chance" in opts and "sectors" in opts
    assert "for sectors '--dry-run'" in wf and "for chance '2026-12-01 2026-12-02'" in wf


def test_chance_prints_the_stored_packs_lines_as_the_nights_report_did(tmp_path, fake_sources, panel, monkeypatch,
                                                                     capsys):
    """`mca chance D...`: a day saved by the daily run, read back from the store. The patched cli._store stands in
    for the database connection only (the same CacheStore the run saved to). The header and the CHECKS RUN table
    are the night's report lines, verbatim; a date with no pack says so and exits 1; nothing is written."""
    from mca import cli

    s, store = _booted(tmp_path, monkeypatch)
    day = panel.dates[-4].date()
    reports = tmp_path / "reports"
    assert jobs.run_daily(s, store, day, reports, log_fn=lambda *_: None) == 0
    night = (reports / f"{day}.txt").read_text().splitlines()
    files = {f: f.read_bytes() for f in (tmp_path / "cache").rglob("*") if f.is_file()}
    monkeypatch.setattr(cli, "_store", lambda settings: store)
    capsys.readouterr()

    assert cli.main(["chance", str(day)]) == 0
    out = capsys.readouterr().out.splitlines()
    assert out[0] == "" and out[1] == f"=== {day}"
    i = night.index("CHECKS RUN")
    assert out[2] == next(ln for ln in night if " expected by chance (" in ln)
    assert out[3:] == night[i:i + len(out) - 3] and len(out) - 3 == len(night) - i
    pack = store.load_pack(day)
    assert len(out) - 6 == len(pack["chance"]["by_check"])   # blank, date, header, title, column row, rule; a row a check

    absent = panel.dates[-2].date()
    assert cli.main(["chance", str(day), str(absent)]) == 1
    assert f"=== {absent}: no stored data pack" in capsys.readouterr().out
    assert {f: f.read_bytes() for f in (tmp_path / "cache").rglob("*") if f.is_file()} == files


def test_chance_recompute_counts_the_tests_that_cannot_flag_and_writes_nothing(tmp_path, fake_sources, panel,
                                                                                monkeypatch, capsys):
    """`mca chance D --recompute`, end to end on a day the daily run saved. The patched cli._store stands in for
    the database connection only. Unchanged store: the recomputed totals equal the stored ones. Then a universe
    name with 100 sessions of history is stored (scored, but under the 500 a percentile needs): the recomputed count
    gains its tests, all of them unable to flag, and the stored line stays as saved. Nothing is written."""
    from mca import cli
    from mca.store import PRICE_COLS

    s, store = _booted(tmp_path, monkeypatch)
    day = panel.dates[-4].date()
    assert jobs.run_daily(s, store, day, None, log_fn=lambda *_: None) == 0
    ch = store.load_pack(day)["chance"]
    monkeypatch.setattr(cli, "_store", lambda settings: store)
    stored = f"stored: {ch['flags']} flags, {ch['expected']:.1f} expected ({ch['tests']} tests)."

    def recompute():
        files = {f: f.read_bytes() for f in (tmp_path / "cache").rglob("*") if f.is_file()}
        capsys.readouterr()
        assert cli.main(["chance", str(day), "--recompute"]) == 0
        out = capsys.readouterr().out
        assert {f: f.read_bytes() for f in (tmp_path / "cache").rglob("*") if f.is_file()} == files
        return next(ln for ln in out.splitlines() if ln.startswith("RECOMPUTED ON TODAY'S STORE: "))

    line = recompute()
    assert line.startswith(f"RECOMPUTED ON TODAY'S STORE: {ch['flags']} flags, {ch['expected']:.1f} expected "
                           f"({ch['tests']} tests); {stored}")
    assert line.endswith("Tests that cannot flag (short history): 0, adding 0.0 to the expected count.")

    src = panel.meta.index[panel.meta["asset_class"] == "stock"][0]
    rows = store.price_rows([src], "1900-01-01", str(day))
    assert len(rows) > 100
    rows = rows.sort_values("date").tail(100).assign(ticker="NEWCO")[[c for c in PRICE_COLS if c in rows.columns]]
    store.upsert_prices(rows)
    store.upsert_instruments(pd.DataFrame({"name": ["New Co"], "asset_class": ["stock"], "sector": ["Industrials"],
                                           "is_sp500": [True], "in_universe": [True], "exchange": ["US"]},
                                          index=["NEWCO"]))     # the checks score universe names only
    line = recompute()
    n = int(re.search(r"cannot flag \(short history\): (\d+)", line).group(1))
    tests = int(re.search(r"expected \((\d+) tests\); stored", line).group(1))
    assert n > 0 and tests == ch["tests"] + n and stored in line


class _Status:
    def __init__(self, statuses):
        self.statuses, self.asked = statuses, []

    def day_status(self, day):
        self.asked.append(day)
        return self.statuses.get(day)


@pytest.mark.parametrize("now,prev", [
    (datetime(2026, 11, 30, 23, 15, tzinfo=UTC), date(2026, 11, 27)),   # Monday evening: Friday (a half day)
    (datetime(2026, 11, 28, 5, 0, tzinfo=UTC), date(2026, 11, 27)),     # Saturday 00:00 in New York: Friday
    (datetime(2026, 11, 27, 22, 15, tzinfo=UTC), date(2026, 11, 25)),   # Friday: Thanksgiving is skipped
    (datetime(2026, 12, 1, 0, 15, tzinfo=UTC), date(2026, 11, 27)),     # 19:15 EST Monday: still Monday there
])
def test_the_watchdog_checks_the_previous_nyse_trading_day(now, prev):
    lines = []
    store = _Status({prev: "complete"})
    assert jobs.watchdog(store, now, lines.append, since=prev) == 0
    assert store.asked == [prev] and lines == [f"Watchdog: {prev}, the previous trading day, is saved complete."]


@pytest.mark.parametrize("status,what", [(None, "not saved"), ("incomplete", "saved incomplete")])
def test_a_missing_or_incomplete_previous_day_turns_the_run_red(status, what):
    lines = []
    now = datetime(2026, 11, 30, 23, 15, tzinfo=UTC)
    assert jobs.watchdog(_Status({date(2026, 11, 27): status}), now, lines.append) == 1
    assert lines == [f"::error::2026-11-27: the previous NYSE trading day is {what}. Run Actions > Daily close > "
                     "Run workflow with date 2026-11-27 (or `mca run --date 2026-11-27`). Exiting 1 so this run "
                     "shows red."]


def test_a_late_final_entry_is_named_only_when_it_was_yesterdays():
    tue_0001 = datetime(2026, 12, 1, 5, 1, tzinfo=UTC)      # 00:01 EST Tuesday: Monday was not finalised
    lines = []
    assert jobs.watchdog(_Status({}), tue_0001, lines.append, late_final=True) == 1
    assert "2026-11-30" in lines[0] and "final schedule entry started after midnight" in lines[0]
    # yesterday saved complete by an earlier entry: a late final entry is no reason for red
    assert jobs.watchdog(_Status({date(2026, 11, 30): "complete", date(2026, 11, 27): "complete"}), tue_0001, lines.append, late_final=True) == 0
    # Saturday 00:01 after Good Friday: the day checked is Thursday, so the late entry is not named
    lines = []
    assert jobs.watchdog(_Status({}), datetime(2026, 4, 4, 4, 1, tzinfo=UTC), lines.append, late_final=True,
                         since=date(2026, 4, 2)) == 1
    assert "2026-04-02" in lines[0] and "after midnight" not in lines[0]
    # Tuesday 00:01 with Monday and Friday both missing: only Monday's line names the late entry
    lines = []
    assert jobs.watchdog(_Status({}), tue_0001, lines.append, late_final=True) == 1
    assert [("after midnight" in x) for x in lines] == [True, False]
    assert "2026-11-30" in lines[0] and "2026-11-27" in lines[1]
    # Monday 00:01: the day checked is Friday, not yesterday (Sunday), so the late entry is not named
    lines = []
    assert jobs.watchdog(_Status({}), datetime(2026, 12, 7, 5, 1, tzinfo=UTC), lines.append, late_final=True,
                         since=date(2026, 12, 4)) == 1
    assert lines and "2026-12-04" in lines[0] and "after midnight" not in lines[0]


def test_the_watchdog_scans_the_last_five_trading_days_and_names_each_bad_one():
    """F3. A day missed earlier in the week keeps every run red until it is saved, not only the next run."""
    now = datetime(2026, 12, 8, 23, 15, tzinfo=UTC)          # Tuesday 18:15 EST
    week = [date(2026, 12, 7), date(2026, 12, 4), date(2026, 12, 3), date(2026, 12, 2), date(2026, 12, 1)]
    store = _Status({d: "complete" for d in week})
    lines = []
    assert jobs.watchdog(store, now, lines.append) == 0
    assert store.asked == week
    assert lines == ["Watchdog: the last 5 trading days, 2026-12-01 to 2026-12-07, are saved complete."]
    store = _Status({date(2026, 12, 7): "complete", date(2026, 12, 4): "complete", date(2026, 12, 3): None,
                     date(2026, 12, 2): "complete", date(2026, 12, 1): "incomplete", date(2026, 11, 30): None})
    lines = []
    assert jobs.watchdog(store, now, lines.append) == 1
    assert store.asked == week                                # a sixth day back is not checked
    assert lines == [
        ("::error::2026-12-03: a NYSE trading day in the last 5 is not saved. Run Actions > Daily close > Run "
         "workflow with date 2026-12-03 (or `mca run --date 2026-12-03`). Exiting 1 so this run shows red."),
        ("::error::2026-12-01: a NYSE trading day in the last 5 is saved incomplete. Run Actions > Daily close > "
         "Run workflow with date 2026-12-01 (or `mca run --date 2026-12-01`). Exiting 1 so this run shows red.")]


def test_the_watchdog_checks_nothing_before_the_first_day_the_job_saved():
    store, lines = _Status({}), []
    # Tuesday 2026-12-01: Monday and Friday 11-27; Thanksgiving is closed and 11-25 is before 11-27
    assert jobs.watchdog(store, datetime(2026, 12, 1, 23, 15, tzinfo=UTC), lines.append) == 1
    assert store.asked == [date(2026, 11, 30), date(2026, 11, 27)] and len(lines) == 2
    # Friday 11-27 itself: the previous trading day is 11-25, before the first, so nothing is checked
    store, lines = _Status({}), []
    assert jobs.watchdog(store, datetime(2026, 11, 27, 22, 15, tzinfo=UTC), lines.append) == 0
    assert store.asked == [] and lines == ["Watchdog: no trading day to check before 2026-11-27 and from 2026-11-27."]
    assert jobs.WATCH_FROM == date(2026, 11, 27) and jobs.WATCH_DAYS == 5


class _Briefs(_Status):
    def __init__(self, statuses, briefs):
        super().__init__(statuses)
        self.briefs = briefs
        self.unhashed: dict = {}   # day -> its pack, saved before pack hashing

    def has_brief_columns(self):
        return True

    def brief_state(self, day):
        return self.briefs.get(day)

    def stored_pack_hash(self, day):
        return None if day in self.unhashed else "sha256:x"

    def load_pack(self, day):
        return self.unhashed.get(day)


def test_the_watchdog_reports_a_day_saved_complete_with_no_brief_and_sends_nothing():
    """The planner, 2026-12-01: a run that timed out after saving leaves the day without a brief. With the writer
    on, the watchdog warns (exit status unchanged) and names the paid attempts used, for a by-hand `write`."""
    now = datetime(2026, 12, 8, 23, 15, tzinfo=UTC)          # Tuesday 18:15 EST: 12-01 to 12-07 checked
    week = [date(2026, 12, 7), date(2026, 12, 4), date(2026, 12, 3), date(2026, 12, 2), date(2026, 12, 1)]
    paid = {"run": "nightly", "cost_usd": 1.2}
    briefs = {date(2026, 12, 7): {"status": "validated", "rendered": True, "usage": [paid]},
              date(2026, 12, 4): {"status": "validated", "rendered": True, "usage": []},       # written by code
              date(2026, 12, 3): {"status": None, "rendered": False, "usage": [paid, {"run": "nightly",
                                                                                      "cost_usd": 0.0}]},
              date(2026, 12, 2): {"status": "validated", "rendered": False, "usage": [paid, paid]},  # old pack's
              }                                                                        # 12-01: no row at all
    store = _Briefs({d: "complete" for d in week}, briefs)
    lines = []
    assert jobs.watchdog(store, now, lines.append, briefs=True) == 0                   # report only: still green
    warned = [x for x in lines if x.startswith("::warning::")]
    assert warned == [f"::warning::{d}: pack saved complete, no brief; paid attempts used {n} of 2. Nothing writes "
                      f"it automatically: dispatch `write {d}` by hand if wanted." for d, n in
                      (("2026-12-03", 1), ("2026-12-02", 2), ("2026-12-01", 0))]
    assert lines[-1].startswith("Watchdog: the last 5 trading days")
    # A day not saved complete is the ::error:: line's, not a brief warning; the writer off: no brief lines.
    store = _Briefs({**{d: "complete" for d in week}, date(2026, 12, 3): None}, briefs)
    lines = []
    assert jobs.watchdog(store, now, lines.append, briefs=True) == 1
    assert not any("2026-12-03: pack saved" in x for x in lines) and any("::error::2026-12-03" in x for x in lines)
    lines = []
    assert jobs.watchdog(_Briefs({d: "complete" for d in week}, {}), now, lines.append) == 0
    assert not any("warning" in x for x in lines)


def test_a_day_with_no_cards_saved_before_pack_hashing_is_a_notice_not_a_warning():
    """The planner, 2026-12-02 (11-27): no brief can be stored for a pack with no hash, and the pack is never
    replaced to make one; a day with no cards is a notice, so real missing briefs stand out."""
    now = datetime(2026, 12, 8, 23, 15, tzinfo=UTC)
    week = [date(2026, 12, 7), date(2026, 12, 4), date(2026, 12, 3), date(2026, 12, 2), date(2026, 12, 1)]
    store = _Briefs({d: "complete" for d in week}, {d: {"status": "validated", "rendered": True, "usage": []}
                                                    for d in week[:3]})
    store.unhashed = {date(2026, 12, 2): {"cards": []}, date(2026, 12, 1): {"cards": [{"id": "c1"}]}}
    lines = []
    assert jobs.watchdog(store, now, lines.append, briefs=True) == 0
    assert "::notice::2026-12-02: saved before pack hashing; no cards; no brief will be written" in lines
    assert not any(x.startswith("::warning::2026-12-02") for x in lines)
    assert any(x.startswith("::warning::2026-12-01: pack saved complete, no brief") for x in lines)   # has cards


def test_the_watchdog_command_warns_on_unwritten_briefs_only_with_the_writer_on(tmp_path, monkeypatch, capsys):
    from mca import cli

    monkeypatch.setenv("MCA_CACHE_DIR", str(tmp_path))
    monkeypatch.delenv("DATABASE_URL", raising=False)
    monkeypatch.setattr(jobs, "today_et", lambda now=None: date(2026, 11, 30))
    monkeypatch.setattr(CacheStore, "day_status", lambda self, d: "complete")
    monkeypatch.delenv("MCA_WRITER", raising=False)
    assert cli.main(["watchdog"]) == 0 and "no brief" not in capsys.readouterr().out
    monkeypatch.setenv("MCA_WRITER", "on")
    assert cli.main(["watchdog"]) == 0
    assert "::warning::2026-11-27: pack saved complete, no brief; paid attempts used 0 of 2" in capsys.readouterr().out


def test_the_watchdog_command_reads_only_the_day_status(tmp_path, monkeypatch, capsys):
    from mca import cli
    monkeypatch.setenv("MCA_CACHE_DIR", str(tmp_path))
    monkeypatch.delenv("DATABASE_URL", raising=False)
    monkeypatch.setattr(jobs, "today_et", lambda now=None: date(2026, 11, 30))
    assert cli.main(["watchdog"]) == 1
    assert "::error::2026-11-27: the previous NYSE trading day is not saved." in capsys.readouterr().out


def test_the_writer_recomputes_a_day_never_saved_from_stored_prices(tmp_path, fake_sources, panel, monkeypatch):
    """Run 2 is on an evaluation day that no daily run saved: its pack is built from the stored prices."""
    from mca import cli

    s, store = _booted(tmp_path, monkeypatch)
    day = str(panel.dates[-6].date())
    assert store.load_pack(day) is None
    before = {p: p.read_bytes() for p in (tmp_path / "cache").rglob("*") if p.is_file()}
    pack, how = cli._recomputed_pack(s, store, day)
    assert pack["date"] == day and "never saved" in how
    assert {p: p.read_bytes() for p in (tmp_path / "cache").rglob("*") if p.is_file()} == before
    assert cli._recomputed_pack(s, store, "1990-01-02") == (None, "no stored prices for the day")


def test_recompute_rebuilds_a_stored_day_in_memory_and_saves_nothing(tmp_path, fake_sources, panel, monkeypatch):
    """The writer's test runs and the evaluation packs: a stored day analysed again with today's code, read-only."""
    s, store = _booted(tmp_path, monkeypatch)
    day = panel.dates[-4].date()
    assert jobs.run_daily(s, store, day, None, log_fn=lambda *_: None) == 0
    path = tmp_path / "cache" / "results" / f"{day}.json"
    before = {p: p.read_bytes() for p in (tmp_path / "cache").rglob("*") if p.is_file()}
    res = jobs.recompute(s, store, pd.Timestamp(day))
    after = {p: p.read_bytes() for p in (tmp_path / "cache").rglob("*") if p.is_file()}
    assert after == before                                   # nothing written
    stored = json.loads(path.read_text())
    fresh = json.loads(json.dumps(res.data_pack()))
    assert [c["id"] for c in fresh["cards"]] == [c["id"] for c in stored["cards"]]
    assert fresh["completeness"] == stored["completeness"]
    assert [c.get("timing") for c in fresh["cards"]] == [c.get("timing") for c in stored["cards"]]


def test_the_daily_pack_carries_conditions_and_surprises_and_a_reanalysis_keeps_them(tmp_path, fake_sources, panel,
                                                                               monkeypatch):
    from mca.brief import writer

    calls, _ = fake_sources
    s = Settings(eodhd_key="x", fred_key="x", finnhub_key="x", cache_dir=tmp_path)
    store = CacheStore(tmp_path / "cache")
    jobs.bootstrap(s, store, years=20, log_fn=lambda *_: None)
    starts: dict[str, list] = {}
    real = fred.series
    monkeypatch.setattr(fred, "series", lambda sid, key, start=None: starts.setdefault(sid, []).append(start)
                        or real(sid, key, start))
    day = panel.dates[-4].date()
    lines: list[str] = []
    assert jobs.run_daily(s, store, day, tmp_path / "reports", log_fn=lines.append) == 0
    cond = store.load_pack(day)["conditions"]
    rows = {r["series"]: r for b in cond["blocks"] for r in b["rows"]}
    assert rows["PAYEMS"]["level"] == 159000 and rows["PAYEMS"]["source"] == "ALFRED" and "DGS2" in rows
    assert {m["series"]: m["reason"] for m in cond["missing"]}["UNRATE"] == conditions.FETCH_FAILED
    assert any("conditions UNRATE: fetch failed: TimeoutError" in x for x in lines)   # the detail is in the run log
    assert sorted(calls["alfred"]) == sorted((sid, str(day)) for sid in conditions.REVISED)
    assert any("ALFRED failed for UNRATE" in x for x in lines)
    sur = store.load_pack(day)["surprises"]                                       # a CPI release that day
    assert sorted(calls["surprises"]) == [("CPIAUCSL", str(day)), ("CPILFESL", str(day))]
    assert [i["series"] for i in sur["items"]] == ["CPIAUCSL", "CPILFESL"]
    assert sur["items"][0]["first_print"] == pytest.approx(0.2) and sur["items"][0]["released"] == str(day)
    assert not {"conditions", "surprises", "event_explainers"} & set(writer.model_view(store.load_pack(day)))   # not in the facts
    hist = store.load_pack(day)["display"]["surprise_history"]                  # the page's history: its own read
    assert sorted(calls["long_reads"]) == sorted(calls["surprises"])
    assert sorted(hist["series"]) == ["CPIAUCSL", "CPILFESL"]
    assert hist["series"]["CPIAUCSL"]["releases"][-1]["first_print"] == sur["items"][0]["first_print"]
    # A series the store holds no row for is fetched from two years back; a stored one from the usual 30 days.
    first = pd.Timestamp(jobs.today_et() - pd.Timedelta(days=jobs.FIRST_SIGHT_DAYS))
    assert pd.Timestamp(starts["T10Y3M"][0]) <= first and pd.Timestamp(starts["DGS2"][0]) > first
    # Re-analysed from stored data: no ALFRED request, the stored panel stays.
    n = len(calls["alfred"])
    jobs.analyse(s, store, day, log_fn=lambda *_: None)
    assert len(calls["alfred"]) == n and store.load_pack(day)["conditions"] == cond
    assert len(calls["surprises"]) == len(calls["long_reads"]) == 2 and store.load_pack(day)["surprises"] == sur
    assert store.load_pack(day)["display"]["surprise_history"] == hist           # kept, not refetched
    # The event explainers follow the surprises read from ALFRED, and a re-analysis rebuilds the same ones.
    ex = store.load_pack(day)["event_explainers"]
    cpi = next(i for i in ex["items"] if i["event_key"] == "CPI")
    assert cpi["id"] == f"cpi-{day}" and cpi["status"] == "pass" and cpi["expectations"]["basis"] == "proxy"
    assert [r["series"] for r in cpi["outcome"]["rows"]] == ["CPIAUCSL", "CPILFESL"]
    assert cpi["outcome"]["rows"][1]["first_print"] == sur["items"][1]["first_print"]
    assert ex == json.loads(json.dumps(ex)) and store.load_pack(day)["event_explainers"] == ex


def test_the_alpha_vantage_key_reaches_only_the_earnings_backfill():
    from pathlib import Path

    wf = (Path(__file__).resolve().parents[2] / ".github" / "workflows" / "manual.yml").read_text()
    assert "earnbackfill, gkg" in wf and wf.count("ALPHAVANTAGE_API_KEY") == 2  # the one line below
    assert "ALPHAVANTAGE_API_KEY: ${{ inputs.task == 'earnbackfill' && secrets.ALPHAVANTAGE_API_KEY || '' }}" in wf


def test_the_manual_gkg_task_runs_the_gkg_command_with_no_key():
    """`gkg` falls to the workflow's default case (`mca gkg $ARGS`); its reports land in the uploaded folder.
    Read as text: CI's environment has no YAML parser."""
    import re
    from pathlib import Path

    wf = (Path(__file__).resolve().parents[2] / ".github" / "workflows" / "manual.yml").read_text()
    opts = re.search(r"options: \[([^\]]*)\]", wf).group(1)
    assert "gkg" in [o.strip() for o in opts.split(",")]
    assert "for gkg '2026-11-01 2026-11-30'" in wf
    run = wf[wf.index('case "$TASK"'):wf.index("esac", wf.index('case "$TASK"'))]
    assert "gkg)" not in run and '*)      .venv/bin/mca "$TASK" $ARGS ;;' in run
    # No secret or key is handed to the gkg task: no env line mentions it.
    assert not [ln for ln in wf.splitlines() if "gkg" in ln and "${{" in ln and "secrets." in ln]


# ---------------------------------------------------------------- the curve's fallbacks (the planner, 2026-12-01)
def _curve_on(d, base=4.0):
    return pd.DataFrame({"DGS2": [base], "DGS10": [base + 0.5], "DGS30": [base + 0.9], "UST_5Y": [base + 0.3]},
                        index=[pd.Timestamp(d)])


def _stored(store, series, d):
    m = store._read("macro", MACRO_COLS)
    hit = m[(m["series"] == series) & (pd.to_datetime(m["date"]) == pd.Timestamp(d))]
    return None if hit.empty else hit.iloc[-1]


def test_the_curve_comes_from_the_daily_xml_file_when_the_csv_and_feed_fail(tmp_path, fake_sources, panel,
                                                                            monkeypatch):
    from mca.data import http

    s, store = _booted(tmp_path, monkeypatch)
    day = panel.dates[-4].date()
    monkeypatch.setattr(treasury, "yield_curve", _raise(http.SourceError("CSV: 404; XML feed: 404")))
    monkeypatch.setattr(treasury, "daily_curve", lambda: _curve_on(day))
    assert jobs.run_daily(s, store, day, None, log_fn=lambda *_: None) == 0
    assert store.day_status(day) == "complete"
    row = _stored(store, "UST_5Y", day)
    assert row is not None and row["source"] == "treasury_daily_xml" and row["value"] == pytest.approx(4.3)
    assert store.load_pack(day)["macro_glance"]["curve_source"] == "treasury_daily_xml"


def test_fred_completes_the_day_only_with_a_curve_dated_that_day_and_never_overwrites(tmp_path, fake_sources,
                                                                                      panel, monkeypatch):
    from mca.data import http

    s, store = _booted(tmp_path, monkeypatch)
    day = panel.dates[-4].date()
    earlier = panel.dates[-10]
    store.upsert_macro(pd.DataFrame([{"date": earlier, "series": "UST_5Y", "value": 9.99, "source": "treasury"}]))
    monkeypatch.setattr(treasury, "yield_curve", _raise(http.SourceError("CSV: 404; XML feed: 404")))
    monkeypatch.setattr(treasury, "daily_curve", _raise(http.SourceError("answered 404")))
    real = fred.series

    def series(sid, key, start=None):
        if sid in treasury.FRED_CURVE:   # FRED has posted the day
            idx = panel.dates[(panel.dates >= panel.dates[-12]) & (panel.dates <= pd.Timestamp(day))]
            return pd.Series(3.0, index=idx, name=sid)
        return real(sid, key, start)

    monkeypatch.setattr(fred, "series", series)
    assert jobs.run_daily(s, store, day, None, log_fn=lambda *_: None) == 0
    assert store.day_status(day) == "complete"
    row = _stored(store, "UST_5Y", day)
    assert row is not None and row["source"] == "fred" and row["value"] == 3.0
    assert store.load_pack(day)["macro_glance"]["curve_source"] == "fred"
    kept = _stored(store, "UST_5Y", earlier)
    assert kept["source"] == "treasury" and kept["value"] == 9.99   # a stored Treasury value is never replaced


def test_a_stale_fred_curve_does_not_complete_the_day(tmp_path, fake_sources, panel, monkeypatch):
    """FRED usually posts a day late: yesterday's curve is stored as of yesterday, and the day stays incomplete."""
    from mca.data import http

    s, store = _booted(tmp_path, monkeypatch)
    day = panel.dates[-4].date()
    before = panel.dates[-5]
    monkeypatch.setattr(treasury, "yield_curve", _raise(http.SourceError("CSV: 404; XML feed: 404")))
    monkeypatch.setattr(treasury, "daily_curve", lambda: _curve_on(before))   # last week's file, not the day
    real = fred.series

    def series(sid, key, start=None):
        if sid in treasury.FRED_CURVE:
            return pd.Series(3.0, index=panel.dates[(panel.dates >= panel.dates[-12]) & (panel.dates <= before)],
                             name=sid)
        return real(sid, key, start)

    monkeypatch.setattr(fred, "series", series)
    assert jobs.run_daily(s, store, day, None, log_fn=lambda *_: None) == 0
    assert store.day_status(day) == "incomplete"
    reasons = [r for r in store.load_pack(day)["completeness"]["reasons"] if r.startswith("Treasury yield curve")]
    assert reasons and all(f"FRED's curve is as of {before.date()}, before {day}" in r for r in reasons)
    assert all(f"holds {before.date()}, not {day}" in r for r in reasons)
    for name in treasury.FRED_CURVE.values():   # nothing from FRED is filled in for the day (the bootstrap's
        row = _stored(store, name, day)          # synthetic Treasury rows run through the whole panel)
        assert row is None or row["source"] != "fred"
    assert _stored(store, "UST_5Y", before)["source"] == "fred"   # FRED's own date


def test_the_fallbacks_are_not_asked_when_the_csv_answers(tmp_path, fake_sources, panel, monkeypatch):
    s, store = _booted(tmp_path, monkeypatch)
    day = panel.dates[-4].date()
    asked = []
    monkeypatch.setattr(treasury, "daily_curve", lambda: asked.append("daily") or pd.DataFrame())
    real = fred.series
    monkeypatch.setattr(fred, "series", lambda sid, key, start=None: (
        asked.append(sid) if sid in ("DGS1MO", "DGS5") else None) or real(sid, key, start))
    assert jobs.run_daily(s, store, day, None, log_fn=lambda *_: None) == 0
    assert asked == [] and store.day_status(day) == "complete"


# ------------------------------------------------- a name with no close today (the planner, 2026-12-01)
def _meta(**rows):
    return pd.DataFrame.from_dict(rows, orient="index")


def test_the_gap_bounds_count_share_class_and_weight():
    stock = {"asset_class": "stock", "is_sp500": True, "index_weight": 0.001}
    meta = _meta(HLT=stock, ABC=stock, DEF=stock, GHI=stock, SPY={"asset_class": "equity_index", "is_sp500": False},
                 BIG={**stock, "index_weight": 0.004}, NOW={**stock, "index_weight": float("nan")},
                 OUT={"asset_class": "stock", "is_sp500": False, "index_weight": float("nan")})
    assert jobs.tolerable_gap(["HLT"], meta, 546)[0]
    assert jobs.tolerable_gap(["HLT", "ABC", "DEF"], meta, 546)[0]
    assert not jobs.tolerable_gap(["HLT", "ABC", "DEF", "GHI"], meta, 546)[0]       # over 3 names
    assert not jobs.tolerable_gap(["HLT"], meta, 100)[0]                              # 1% of 100 is not under 1%
    ok, why = jobs.tolerable_gap(["SPY"], meta, 546)
    assert not ok and "not a stock: SPY" in why                                       # a fund is never tolerated
    ok, why = jobs.tolerable_gap(["HLT", "BIG"], meta, 546)
    assert not ok and "0.50%" in why                                                  # 0.5% is not under 0.5%
    ok, why = jobs.tolerable_gap(["NOW"], meta, 546)
    assert not ok and "no known index weight" in why
    assert jobs.tolerable_gap(["OUT"], meta, 546)[0]                                  # outside the index: count only


def _missing_from_bulk(monkeypatch, ticker, per_symbol):
    real_bulk, real_hist = eodhd.bulk_last_day, eodhd.history
    asked = []
    monkeypatch.setattr(eodhd, "bulk_last_day", lambda *a, **k: real_bulk(*a, **k).drop(index=ticker, errors="ignore"))

    def history(sym, key, start=None, end=None):
        if sym.startswith(f"{ticker}.") and start is not None and start == end:
            asked.append((sym, str(start)))
            return real_hist(sym, key, start, end).loc[pd.Timestamp(start):] if per_symbol else \
                pd.DataFrame(columns=eodhd.PRICE_COLS)
        return real_hist(sym, key, start, end)

    monkeypatch.setattr(eodhd, "history", history)
    return asked


def test_a_close_the_bulk_file_lacks_comes_from_the_per_symbol_call(tmp_path, fake_sources, panel, monkeypatch):
    s, store = _booted(tmp_path, monkeypatch)
    day = panel.dates[-4].date()
    asked = _missing_from_bulk(monkeypatch, "AMZN", per_symbol=True)
    assert jobs.run_daily(s, store, day, None, log_fn=lambda *_: None) == 0
    pack = store.load_pack(day)
    assert asked == [("AMZN.US", str(day))]
    assert store.day_status(day) == "complete" and "AMZN" not in pack["held_back"]
    assert pack["completeness"]["recovered"] == {"AMZN": jobs.RECOVERED} and "held_back" not in pack["completeness"]


def test_a_small_stock_with_no_close_is_held_back_and_the_day_stays_complete(tmp_path, fake_sources, panel,
                                                                              monkeypatch):
    monkeypatch.setattr(jobs, "GAP_MAX_SHARE", 0.05)   # the synthetic universe has about 100 names, not 546
    s, store = _booted(tmp_path, monkeypatch)
    meta = store.instruments()
    meta.loc["AMZN", "index_weight"] = 0.001   # synthetic weights are not fractions; a small member here
    meta.loc["AMZN", "name"] = "Amazon.com Inc."
    monkeypatch.setattr(store, "instruments", lambda **k: meta.copy())
    day = panel.dates[-4].date()
    _missing_from_bulk(monkeypatch, "AMZN", per_symbol=False)
    assert jobs.run_daily(s, store, day, None, log_fn=lambda *_: None) == 0
    pack = store.load_pack(day)
    assert store.day_status(day) == "complete"
    assert pack["held_back"] == {"AMZN": jobs.NO_CLOSE} and pack["held_back_names"] == {"AMZN": "Amazon.com Inc."}
    hb = pack["completeness"]["held_back"]
    assert hb["names"] == ["AMZN"] and hb["reason"] == jobs.NO_CLOSE
    assert hb["breadth"]["stocks"] == hb["breadth"]["members"] - 1   # breadth counted without it
    assert not any(c.get("ticker") == "AMZN" for c in pack["cards"])


def test_the_watchdog_notes_a_day_complete_with_a_name_absent():
    class Store(_Status):
        def load_pack(self, day):
            return {"completeness": {"complete": True, "reasons": [], "held_back": {"names": ["HLT"]}}}

    lines = []
    prev = date(2026, 11, 30)
    assert jobs.watchdog(Store({prev: "complete"}), datetime(2026, 12, 1, 23, 15, tzinfo=UTC), lines.append,
                         since=prev) == 0
    assert lines[0] == f"::notice::{prev}: saved complete with 1 name absent (no close from the provider): HLT"


def test_a_fund_with_no_close_still_makes_the_day_incomplete(tmp_path, fake_sources, panel, monkeypatch):
    monkeypatch.setattr(jobs, "GAP_MAX_SHARE", 0.05)
    s, store = _booted(tmp_path, monkeypatch)
    day = panel.dates[-4].date()
    _missing_from_bulk(monkeypatch, "XLY", per_symbol=False)
    assert jobs.run_daily(s, store, day, None, log_fn=lambda *_: None) == 0
    assert store.day_status(day) == "incomplete"
    reasons = store.load_pack(day)["completeness"]["reasons"]
    assert any(r.startswith("1 US names have no close today in the bulk file (XLY)") and "not a stock: XLY" in r
               for r in reasons)


def test_a_treasury_answer_that_cannot_be_read_saves_the_day_incomplete(tmp_path, fake_sources, panel, monkeypatch):
    """The reviewer's repros: a malformed date in the XML feed and in the daily file is the source failing."""
    from mca.data import http

    s, store = _booted(tmp_path, monkeypatch)
    day = panel.dates[-4].date()
    monkeypatch.setattr(treasury, "yield_curve", _YIELD_CURVE)
    monkeypatch.setattr(treasury, "daily_curve", _DAILY_CURVE)
    feed = ('<feed xmlns="http://www.w3.org/2005/Atom" xmlns:d="d" xmlns:m="m"><entry><content><m:properties>'
            '<d:NEW_DATE>not-a-date</d:NEW_DATE><d:BC_10YEAR>4.1</d:BC_10YEAR></m:properties></content></entry></feed>')
    daily = ("<QR_BC_CM><G_NEW_DATE><G_BC_CAT><BC_10YEAR>4.1</BC_10YEAR></G_BC_CAT>"
             "<NEW_DATE>13-45-2026</NEW_DATE></G_NEW_DATE></QR_BC_CM>")

    def get(url, params=None, expect="json", **k):
        if url == treasury.XML_FEED:
            return feed
        if url == treasury.DAILY_XML:
            return daily
        raise http.ClientError(f"{url} answered 404")

    monkeypatch.setattr(http, "get", get)
    log: list[str] = []
    assert jobs.run_daily(s, store, day, None, log_fn=log.append) == 0
    assert store.day_status(day) == "incomplete"
    reasons = [r for r in store.load_pack(day)["completeness"]["reasons"] if r.startswith("Treasury yield curve")]
    assert reasons and all("not fetched tonight" in r and "the daily XML file could not be read" in r
                           for r in reasons)
    # The parse failures are in the run log, not the stored reason (the planner, 2026-12-05).
    assert any("XML feed: DateParseError" in x for x in log)
    assert any("daily XML file" in x and "could not be read: ValueError" in x for x in log)


def _treasury_without(panel, day):
    return lambda y: panel.macro[["DGS10", "DGS2", "DGS30"]].loc[str(y)].loc[:pd.Timestamp(day) - pd.Timedelta(days=1)]


def test_a_curve_without_the_run_day_is_retried_by_an_earlier_entry(tmp_path, fake_sources, panel, monkeypatch):
    s, store = _booted(tmp_path, monkeypatch)
    day = panel.dates[-4].date()
    monkeypatch.setattr(jobs, "today_et", lambda now=None: day)   # tonight's run, not a past day
    monkeypatch.setattr(treasury, "yield_curve", _treasury_without(panel, day))
    assert jobs.run_daily(s, store, day, None, log_fn=lambda *_: None) == 0
    assert store.day_status(day) == "incomplete"
    before = panel.dates[-5].date()
    assert (f"Treasury yield curve for {day} not published yet (the latest is {before}); a later entry retries"
            in store.load_pack(day)["completeness"]["reasons"])
    assert store.load_pack(day)["macro_glance"]["curve_source"] is None


@pytest.mark.parametrize("final", [True, False])
def test_the_final_entry_or_a_past_day_keeps_yields_as_of_the_last_curve(tmp_path, fake_sources, panel, monkeypatch,
                                                                         final):
    """A bond-market holiday has no curve: the final entry, or the next morning's run for the day, saves it
    complete with a plain note, never incomplete for good."""
    s, store = _booted(tmp_path, monkeypatch)
    day = panel.dates[-4].date()
    monkeypatch.setattr(jobs, "today_et", lambda now=None: day if final else panel.dates[-3].date())
    monkeypatch.setattr(treasury, "yield_curve", _treasury_without(panel, day))
    assert jobs.run_daily(s, store, day, None, log_fn=lambda *_: None, final=final) == 0
    mg = store.load_pack(day)["macro_glance"]
    assert store.day_status(day) == "complete"
    assert mg["curve_note"] == f"no Treasury curve for {day} in the source at run time; yields as of {panel.dates[-5].date()}"


def test_the_pack_names_where_the_curve_came_from(tmp_path, fake_sources, panel, monkeypatch):
    s, store = _booted(tmp_path, monkeypatch)
    day = panel.dates[-4].date()
    assert jobs.run_daily(s, store, day, None, log_fn=lambda *_: None) == 0
    pack = store.load_pack(day)
    assert pack["macro_glance"]["curve_source"] == "treasury" and "curve_note" not in pack["macro_glance"]
    jobs.analyse(s, store, day, None, log_fn=lambda *_: None)   # a re-analysis keeps what the run read
    assert store.load_pack(day)["macro_glance"]["curve_source"] == "treasury"


# mca retime (option A, the planner, 2026-12-01): bars published after the save time the card later, into
# brief_retimes, written once; the pack, its hash and the brief stay as they were.
def _saved_without_bars(tmp_path, monkeypatch, panel):
    s, store = _booted(tmp_path, monkeypatch)
    day = panel.dates[-4].date()
    assert jobs.run_daily(s, store, day, None, log_fn=lambda *_: None) == 0
    pack = store.load_pack(day)
    waiting = [c for c in pack["cards"] if jobs._waiting_for_bars(c)]
    assert waiting, "the fake sources serve no bars, so the saved cards wait for them"
    return s, store, day, pack, waiting


def _serve_bars(monkeypatch, panel, asked):
    def intraday(sym, key, d, interval="5m"):
        asked.append(pd.Timestamp(d).date())
        t = sym.rsplit(".", 1)[0]
        return _session_bars(panel, d, t) if t in panel.close.columns else pd.DataFrame()
    monkeypatch.setattr(eodhd, "intraday", intraday)


def test_retime_times_the_waiting_cards_from_bars_served_later_and_changes_nothing_saved(
        tmp_path, fake_sources, panel, monkeypatch):
    s, store, day, _, waiting = _saved_without_bars(tmp_path, monkeypatch, panel)
    path = tmp_path / "cache" / "results" / f"{day}.json"
    before = path.read_bytes()
    asked: list = []
    _serve_bars(monkeypatch, panel, asked)
    rows = jobs.retime(s, store, day + timedelta(days=1), sessions=2, log_fn=lambda *_: None)
    assert {r["card_id"] for r in rows} == {c["id"] for c in waiting}
    assert all(r["outcome"] == "retimed" and r["timing"]["status"] != "unavailable" for r in rows)
    assert all(r["cause_fit"] is None for r in rows)            # no brief stored: no cause to check
    assert set(asked) == {day}                                    # that day's bars only: no look-ahead
    assert path.read_bytes() == before                            # the pack (and its hash) untouched
    assert set(store.stored_retimes(day)) == {c["id"] for c in waiting}
    # Written once: a re-run fetches nothing and writes nothing.
    asked.clear()
    assert jobs.retime(s, store, day + timedelta(days=1), sessions=2, log_fn=lambda *_: None) == []
    assert asked == []
    h = store.stored_pack_hash(day)
    assert h and all(r["pack_hash"] == h for r in rows)
    # A redone day (a new pack_hash, the same card slugs): the old retimes no longer count and the cards can be
    # retimed again; the old rows stay (the reviewer, 2026-12-02).
    (tmp_path / "cache" / "results" / f"{day}.pack_hash").write_text("sha256:redone\n")
    assert store.stored_retimes(day) == {} and set(store.stored_retimes(day, h)) == {c["id"] for c in waiting}
    again = jobs.retime(s, store, day + timedelta(days=1), sessions=2, log_fn=lambda *_: None)
    assert {r["card_id"] for r in again} == {c["id"] for c in waiting}
    assert all(r["pack_hash"] == "sha256:redone" for r in again)
    assert set(store.stored_retimes(day)) == {c["id"] for c in waiting}


def test_retime_waits_while_bars_are_missing_and_says_never_served_on_the_last_session(
        tmp_path, fake_sources, panel, monkeypatch):
    s, store, day, _, waiting = _saved_without_bars(tmp_path, monkeypatch, panel)
    log: list[str] = []
    assert jobs.retime(s, store, day + timedelta(days=1), sessions=2, log_fn=log.append) == []
    assert any("bars still not served" in x for x in log) and store.stored_retimes(day) == {}
    rows = jobs.retime(s, store, day + timedelta(days=2), sessions=2, log_fn=lambda *_: None)   # the last chance
    assert {r["card_id"] for r in rows} == {c["id"] for c in waiting}
    assert all(r["outcome"] == "never_served" and r["bars"] == 0 for r in rows)
    # A second run on the same last session writes nothing more for those cards, even with bars served now.
    asked: list = []
    _serve_bars(monkeypatch, panel, asked)
    assert jobs.retime(s, store, day + timedelta(days=2), sessions=2, log_fn=lambda *_: None) == [] and asked == []
    assert jobs.retime(s, store, day + timedelta(days=3), sessions=2, log_fn=lambda *_: None) == []   # past the window


def test_retime_checks_the_briefs_cause_time_against_the_new_timing(tmp_path, fake_sources, panel, monkeypatch):
    s, store, day, _, waiting = _saved_without_bars(tmp_path, monkeypatch, panel)
    card = waiting[0]
    at = clock.iso(pd.Timestamp(day) + pd.Timedelta(hours=23))              # after the close: cannot explain it
    draft = {"sources": [{"url": "https://example.com/a", "title": "a"}],
             "cards": [{"id": card["id"], "basis": "reported", "cause_time": {"source": 1, "at": at,
                                                                              "precision": "minute"}}]}
    (tmp_path / "cache" / "results" / f"{day}.brief.json").write_text(json.dumps(
        {"draft": draft, "validator": {"ok": True}, "status": "validated"}))
    _serve_bars(monkeypatch, panel, [])
    rows = {r["card_id"]: r for r in jobs.retime(s, store, day + timedelta(days=1), sessions=2,
                                                  log_fn=lambda *_: None)}
    assert rows[card["id"]]["cause_fit"]["verdict"] == "after_close"
    assert all(r["cause_fit"] is None for k, r in rows.items() if k != card["id"])


def test_a_card_whose_stored_timing_was_available_never_gets_a_retime(tmp_path, fake_sources, panel, monkeypatch):
    s, store, day, _, waiting = _saved_without_bars(tmp_path, monkeypatch, panel)
    path = tmp_path / "cache" / "results" / f"{day}.json"
    pack = json.loads(path.read_text())
    timed = {"applicable": True, "status": "ok", "bars": 78}
    pack["cards"][0]["timing"] = timed
    path.write_text(json.dumps(pack))
    _serve_bars(monkeypatch, panel, [])
    rows = jobs.retime(s, store, day + timedelta(days=1), sessions=2, log_fn=lambda *_: None)
    assert pack["cards"][0]["id"] not in {r["card_id"] for r in rows}
    assert pack["cards"][0]["id"] not in store.stored_retimes(day)
    assert {r["card_id"] for r in rows} == {c["id"] for c in waiting} - {pack["cards"][0]["id"]}
    # A card timed but not by its bars (no driver, no daily return, a far last price) is not waiting either.
    assert not jobs._waiting_for_bars({"timing": {"status": "unavailable", "reason": "no driver or beta on the card"}})
    assert not jobs._waiting_for_bars({"timing": {"status": "unavailable", "reason": "SPY: the last bar's price is far "
                                                  "from the daily close; the bars may not be this day's"}})
    assert jobs._waiting_for_bars({"timing": {"status": "unavailable", "reason": "driver QQQ: no 5-minute bars stored"}})


def _lists(monkeypatch, named: dict | None = None, fail=False):
    """corporate_actions as the provider: `named` maps a date to the tickers its dividend list names."""
    from mca.data.http import SourceError

    asked: list = []

    def actions(key, d, exchange="US"):
        asked.append(pd.Timestamp(d).date())
        if fail:
            raise SourceError("EODHD: 503")
        codes = (named or {}).get(pd.Timestamp(d).date(), [])
        return {"splits": pd.DataFrame(), "dividends": pd.DataFrame({"code": codes}) if codes else pd.DataFrame()}
    monkeypatch.setattr(eodhd, "corporate_actions", actions)
    return asked


def test_retime_skips_a_card_whose_ticker_went_ex_dividend_after_the_day(tmp_path, fake_sources, panel, monkeypatch):
    """R1 (the planner, 2026-12-05): bars fetched later for a past day are on a basis the provider does not document,
    so a waiting card whose ticker (or own_way driver) a split or dividend list names for a day in (day, today] gets
    no row, and says so in the log, on the window's last session too. The others are retimed as before."""
    s, store, day, _, waiting = _saved_without_bars(tmp_path, monkeypatch, panel)
    hit = waiting[0]
    t = hit["ticker"]
    skipped = {c["id"] for c in waiting if t in {c.get("ticker"), jobs._driver(c)}}
    lists = _lists(monkeypatch, {day + timedelta(days=1): [t]})
    asked: list = []
    _serve_bars(monkeypatch, panel, asked)
    log: list[str] = []
    rows = jobs.retime(s, store, day + timedelta(days=1), sessions=2, log_fn=log.append)
    assert lists == [day + timedelta(days=1)]                     # (day, today]: the day's own list is not read
    assert {r["card_id"] for r in rows} == {c["id"] for c in waiting} - skipped
    assert all(r["outcome"] == "retimed" for r in rows) and set(asked) <= {day}
    assert all(f"retime {day} {cid}: not retimed: a split or dividend after the day ({t})" in log for cid in skipped)
    # The window's last session: still skipped, never written (not 'never_served': the bars may be there), and the
    # log says the window ends. Each date's list is read once across the window's days.
    log.clear()
    lists.clear()
    assert jobs.retime(s, store, day + timedelta(days=2), sessions=2, log_fn=log.append) == []
    assert lists == [day + timedelta(days=1), day + timedelta(days=2)]
    assert set(store.stored_retimes(day)) == {c["id"] for c in waiting} - skipped
    assert all(f"retime {day} {cid}: not retimed: a split or dividend after the day ({t}); the window ends" in log
               for cid in skipped)


def test_retime_skips_a_card_whose_stored_row_is_on_another_basis(tmp_path, fake_sources, panel, monkeypatch):
    """R2: no list names the ticker, but its stored row for the day has an adjusted close unlike its close (a
    re-fetch after an action the lists did not show): no row."""
    s, store, day, _, waiting = _saved_without_bars(tmp_path, monkeypatch, panel)
    t = waiting[0]["ticker"]
    rows = store.price_rows([t], "1900-01-01", "2100-01-01")
    rows.loc[pd.to_datetime(rows["date"]) <= pd.Timestamp(day), "adj_close"] *= 0.99
    store.upsert_prices(rows)
    _lists(monkeypatch)
    _serve_bars(monkeypatch, panel, [])
    log: list[str] = []
    got = jobs.retime(s, store, day + timedelta(days=1), sessions=2, log_fn=log.append)
    skipped = {c["id"] for c in waiting if t in {c.get("ticker"), jobs._driver(c)}}
    assert skipped and {r["card_id"] for r in got} == {c["id"] for c in waiting} - skipped
    assert all(f"retime {day} {cid}: not retimed: a split or dividend after the day ({t})" in log for cid in skipped)


def test_a_failed_list_leaves_the_day_un_retimed_tonight(tmp_path, fake_sources, panel, monkeypatch):
    """R3: a split and dividend list that fails: no bar is fetched and no row written for the day, with an issue
    and one ::warning:: line; the next run in the window tries again."""
    s, store, day, _, waiting = _saved_without_bars(tmp_path, monkeypatch, panel)
    lists = _lists(monkeypatch, fail=True)
    asked: list = []
    _serve_bars(monkeypatch, panel, asked)
    log: list[str] = []
    issues: list[str] = []
    assert jobs.retime(s, store, day + timedelta(days=1), sessions=2, log_fn=log.append, issues=issues) == []
    assert asked == [] and store.stored_retimes(day) == {} and lists == [day + timedelta(days=1)]
    assert issues == [f"retime {day}: the split and dividend list after the day could not be fetched tonight"]
    assert sum(x.startswith("::warning::") for x in log) == 1
    _lists(monkeypatch)
    rows = jobs.retime(s, store, day + timedelta(days=2), sessions=2, log_fn=lambda *_: None)
    assert {r["card_id"] for r in rows} == {c["id"] for c in waiting}


def test_a_stored_close_of_zero_never_stops_the_retime(tmp_path, fake_sources, panel, monkeypatch):
    """The reviewer and the planner (2026-12-05): a waiting card's stored close of 0 for the day (adjusted close
    above 0) gives no session factor, so the after-action test divides by nothing and the retime runs on."""
    s, store, day, _, waiting = _saved_without_bars(tmp_path, monkeypatch, panel)
    t = waiting[0]["ticker"]
    rows = store.price_rows([t], "1900-01-01", "2100-01-01")
    rows.loc[pd.to_datetime(rows["date"]) == pd.Timestamp(day), "close"] = 0.0
    store.upsert_prices(rows)
    _lists(monkeypatch)
    _serve_bars(monkeypatch, panel, [])
    log: list[str] = []
    rows = jobs.retime(s, store, day + timedelta(days=1), sessions=2, log_fn=log.append)   # no ZeroDivisionError
    assert not any("not retimed" in x for x in log)                  # a zero close is not an action after the day
    assert {r["card_id"] for r in rows} <= {c["id"] for c in waiting} and rows


def test_retime_does_nothing_before_migration_1300(tmp_path, fake_sources, panel, monkeypatch):
    s, store, day, _, _ = _saved_without_bars(tmp_path, monkeypatch, panel)
    monkeypatch.setattr(store, "has_retime_table", lambda: False)
    log: list[str] = []
    assert jobs.retime(s, store, day + timedelta(days=1), log_fn=log.append) == []
    assert "migration 1300" in log[0]


def test_a_held_back_companys_results_keep_their_eps_with_nothing_from_the_price(panel):
    """B6 replaced by option B (the planner, 2026-12-16): the results are not withheld; the EPS stays and nothing on
    the item comes from the stock's price (test_explainers_held_back has the full check)."""
    from mca import explainers

    day = panel.dates[-1]
    tk = next(t for t in panel.close.columns if t not in ("SPY",))
    ev = [{"event_key": f"EARNINGS:{tk}", "ticker": tk, "date": day, "name": f"{tk} results", "time_et": "16:05",
           "actual": 1.2, "expected": 1.0, "source": "finnhub"}]
    out = explainers.build(panel, day, ev, [], {}, [], skip={tk: "no close"})
    item = next(i for i in out["items"] if i["event_key"] == f"EARNINGS:{tk}")
    assert item["status"] == "pass" and item["withheld_reason"] is None and "withheld_reason" in item
    assert item["outcome"]["eps_actual"] == 1.2 and item["outcome"]["eps_estimate"] == 1.0
    assert item["positioning"] is None


def test_the_next_run_inserts_the_close_a_held_back_name_lacked(tmp_path, fake_sources, panel, monkeypatch):
    s, store = _booted(tmp_path, monkeypatch)
    prev, day = panel.dates[-5].date(), panel.dates[-4].date()
    monkeypatch.setattr(jobs.clock, "previous_trading_day", lambda d: prev)
    tk = "HLT" if "HLT" in panel.close.columns else next(t for t in panel.close.columns if t != "SPY")
    have = store.price_rows([tk], str(prev), str(prev))
    assert len(have) == 1
    close = float(have["close"].iloc[0])
    # the previous day's pack held tk back, and its row is absent from the store
    monkeypatch.setattr(store, "load_pack", lambda d: {"completeness": {"held_back": {"names": [tk]}}}
                        if d == prev else None)
    real_rows = store.price_rows
    monkeypatch.setattr(store, "price_rows", lambda ts, a, b: real_rows(ts, a, b).iloc[0:0]
                        if (a, b) == (str(prev), str(prev)) else real_rows(ts, a, b))
    asked = []

    def history(sym, key, start, end=None):
        asked.append((sym, start))
        idx = pd.DatetimeIndex([pd.Timestamp(prev)])
        return pd.DataFrame({"open": [close], "high": [close], "low": [close], "close": [close],
                             "adj_close": [close], "volume": [1.0]}, index=idx)

    monkeypatch.setattr(jobs.eodhd, "history", history)
    rows, got = jobs.late_closes(s, store, day, log_fn=lambda *_: None)
    assert got == {tk: str(prev)} and asked == [(jobs.symbol(tk), prev)]
    assert len(rows) == 1 and float(rows[0]["close"].iloc[0]) == close
    # a stored row is never asked for again or overwritten (insert-only)
    monkeypatch.setattr(store, "price_rows", real_rows)
    asked.clear()
    assert jobs.late_closes(s, store, day, log_fn=lambda *_: None) == ([], {}) and asked == []


def test_a_late_close_never_replaces_a_stored_row_even_past_the_read(tmp_path, fake_sources, panel, monkeypatch):
    """The planner (2026-12-05, plan 2): insert-only by the store call itself, not only by late_closes' read. Here the
    read says the row is absent (as if another run stored it between the read and the write) and the late close
    differs: the stored row survives byte for byte, and the run's own rows in the same write are still upserted."""
    s, store = _booted(tmp_path, monkeypatch)
    prev, day = panel.dates[-5].date(), panel.dates[-4].date()
    monkeypatch.setattr(jobs.clock, "previous_trading_day", lambda d: prev)
    tk = "HLT" if "HLT" in panel.close.columns else next(t for t in panel.close.columns if t != "SPY")
    other = next(t for t in panel.close.columns if t not in (tk, "SPY"))
    have = store.price_rows([tk], str(prev), str(prev))
    monkeypatch.setattr(store, "load_pack", lambda d: {"completeness": {"held_back": {"names": [tk]}}}
                        if d == prev else None)
    real_rows = store.price_rows
    monkeypatch.setattr(store, "price_rows", lambda ts, a, b: real_rows(ts, a, b).iloc[0:0]
                        if (a, b) == (str(prev), str(prev)) else real_rows(ts, a, b))
    wrong = float(have["close"].iloc[0]) * 1.1

    def history(sym, key, start, end=None):
        return pd.DataFrame({"open": [wrong], "high": [wrong], "low": [wrong], "close": [wrong], "adj_close": [wrong],
                             "volume": [1.0]}, index=pd.DatetimeIndex([pd.Timestamp(prev)]))

    monkeypatch.setattr(jobs.eodhd, "history", history)
    late, got = jobs.late_closes(s, store, day, log_fn=lambda *_: None)
    assert got == {tk: str(prev)} and float(late[0]["close"].iloc[0]) == wrong
    monkeypatch.setattr(store, "price_rows", real_rows)
    mine = real_rows([other], str(prev), str(prev)).assign(close=123.0)
    jobs._write_prices(store, pd.concat([mine, *late], ignore_index=True))
    after = real_rows([tk], str(prev), str(prev))
    assert after.to_json(date_format="iso") == have.to_json(date_format="iso")        # byte for byte
    assert float(real_rows([other], str(prev), str(prev))["close"].iloc[0]) == 123.0


def _held_back_day(tmp_path, panel, monkeypatch, late=1.0):
    """Day D saved complete with one stock held back (no close from the bulk file or the per-symbol call), then
    night D+1, whose late_closes inserts that stock's D close (its own close x `late`). Returns the store, D, the
    stock and the stored pack's bytes and hash file."""
    s, store = _booted(tmp_path, monkeypatch)
    day, nxt = panel.dates[-5].date(), panel.dates[-4].date()
    t = min(panel.meta[panel.meta["asset_class"] == "stock"].index)
    # The bootstrap stored every day; on D's own night t has no row for D or later yet.
    prices = store._path("prices")
    stored_prices = pd.read_parquet(prices)
    stored_prices[~((stored_prices["ticker"] == t) & (pd.to_datetime(stored_prices["date"]) >= pd.Timestamp(day)))
                  ].to_parquet(prices)
    monkeypatch.setattr(jobs, "GAP_MAX_SHARE", 1.0)       # one name of the small test universe is a tolerated gap
    monkeypatch.setattr(jobs, "GAP_MAX_WEIGHT", 1.0)
    monkeypatch.setattr(jobs.clock, "previous_trading_day", lambda d: day if d == nxt else d - pd.Timedelta(days=1))
    real_bulk, real_hist = eodhd.bulk_last_day, eodhd.history
    with monkeypatch.context() as m:
        m.setattr(jobs, "today_et", lambda: day)
        m.setattr(eodhd, "bulk_last_day", lambda key, d=None, exchange="US", symbols=None: (
            real_bulk(key, d, exchange, symbols).drop(index=t)))
        m.setattr(eodhd, "history", lambda sym, key, start=None, end=None: (
            pd.DataFrame(columns=eodhd.PRICE_COLS) if sym.split(".")[0] == t and start is not None and start == end
            else real_hist(sym, key, start, end)))
        assert jobs.run_daily(s, store, day, None, log_fn=lambda *_: None) == 0
    pack = store.load_pack(day)
    assert store.day_status(day) == "complete" and pack["completeness"]["held_back"]["names"] == [t]
    assert next(r for r in pack["data_quality"] if r["ticker"] == t)["return"] is None
    path = tmp_path / "cache" / "results"
    stored = {p: (path / p).read_bytes() for p in (f"{day}.json", f"{day}.pack_hash")}

    def history(sym, key, start=None, end=None):
        h = real_hist(sym, key, start, end)
        if sym.split(".")[0] == t and start is not None and end is not None and pd.Timestamp(end) == pd.Timestamp(day):
            # The late-close call (it also reads the session before, unit U-B1b): only D's own row is `late` x.
            at = h.index == pd.Timestamp(day)
            for c in ("open", "high", "low", "close", "adj_close"):
                h.loc[at, c] = h.loc[at, c] * late
        return h

    logs: list[str] = []
    with monkeypatch.context() as m:
        m.setattr(jobs, "today_et", lambda: nxt)
        m.setattr(eodhd, "history", history)
        assert jobs.run_daily(s, store, nxt, None, log_fn=logs.append) == 0
    assert any(x.startswith(f"  {day} closes held back then, inserted now: {t}") for x in logs)
    assert len(store.price_rows([t], str(day), str(day))) == 1     # the late close is stored
    return s, store, day, t, path, stored


@pytest.mark.parametrize("late", [1.0, 3.0])
def test_a_late_close_for_a_held_back_name_never_changes_the_complete_days_pack(tmp_path, fake_sources, panel,
                                                                                 monkeypatch, late):
    """The reviewer and the planner (2026-12-05, plan 2): a day stored complete with a name held back for no close,
    a late close for it inserted by night D+1, then `analyse --date D`. The re-analysis restores the night's panel
    from the pack's own record (jobs.night_panel), so the pack is the stored one by value and the stored bytes and
    hash are kept. Before night_panel two reads saw the late close: data_quality's return for the name (null
    stored), and the suspect-move screen, which a late close 3x the price would have tripped (late=3.0)."""
    from mca.stats import quality

    s, store, day, t, path, stored = _held_back_day(tmp_path, panel, monkeypatch, late)
    if late != 1.0:   # the screen on the panel as stored now would flag the late close
        assert t in set(quality.suspect_moves(store.load_panel().asof(pd.Timestamp(day)), pd.Timestamp(day))["ticker"])
    logs: list[str] = []
    jobs.analyse(s, store, day, None, log_fn=logs.append)
    assert f"{day}: pack unchanged by value; stored hash kept ({store.stored_pack_hash(day)})" in logs
    assert {p: (path / p).read_bytes() for p in stored} == stored
    assert len(store.price_rows([t], str(day), str(day))) == 1     # the late close itself stays stored


def test_a_late_close_lets_a_missing_hash_be_filled_without_changing_a_number(tmp_path, fake_sources, panel,
                                                                               monkeypatch):
    s, store, day, _t, path, stored = _held_back_day(tmp_path, panel, monkeypatch)
    (path / f"{day}.pack_hash").unlink()
    jobs.analyse(s, store, day, None, log_fn=lambda *_: None)
    assert (path / f"{day}.json").read_bytes() == stored[f"{day}.json"]
    assert (path / f"{day}.pack_hash").read_bytes() == stored[f"{day}.pack_hash"]


def test_a_keyless_pack_names_its_no_close_names_by_the_reason_prefix(tmp_path, fake_sources, panel, monkeypatch):
    """A pack stored before reason_keys (and before completeness.held_back): the reason text's prefix is the fallback,
    and only for such a row. A row with keys is never read by its text."""
    s, store, day, t, path, _stored = _held_back_day(tmp_path, panel, monkeypatch)
    pack = json.loads((path / f"{day}.json").read_text())
    assert jobs.recorded_no_close(pack) == [t]
    old = json.loads(json.dumps(pack))
    for r in old["data_quality"]:
        r.pop("reason_keys", None)
    old["completeness"].pop("held_back", None)
    assert jobs.recorded_no_close(old) == [t]
    (path / f"{day}.json").write_text(json.dumps(old, indent=1))
    again = jobs.recompute(s, store, day).data_pack()
    assert next(r for r in again["data_quality"] if r["ticker"] == t)["return"] is None
    # Keys present and not no_close: the text is not read.
    keyed = {"data_quality": [{"ticker": "X", "reason": "no close today (worded once)", "reason_keys": ["suspect_move_size"]}]}
    assert jobs.recorded_no_close(keyed) == []


def test_a_name_held_back_with_a_close_that_night_is_not_blanked(tmp_path, fake_sources, panel, monkeypatch):
    """A name held back for another reason (its history not re-fetched after a dividend) had a close that night: its
    data_quality return is a number, the re-analysis keeps it, and night_panel does not blank it."""
    s, store = _booted(tmp_path, monkeypatch)
    day = panel.dates[-4].date()
    monkeypatch.setattr(jobs, "today_et", lambda: day)
    u = min(panel.meta[panel.meta["asset_class"] == "stock"].index)
    real_hist = eodhd.history
    monkeypatch.setattr(eodhd, "corporate_actions", lambda key, d, exchange="US": {
        "splits": pd.DataFrame(), "dividends": pd.DataFrame({"code": [u]})})
    monkeypatch.setattr(eodhd, "history", lambda sym, key, start=None, end=None: (
        (_ for _ in ()).throw(jobs.SourceError("down")) if sym.split(".")[0] == u and end is None
        else real_hist(sym, key, start, end)))
    assert jobs.run_daily(s, store, day, None, log_fn=lambda *_: None) == 0
    pack = store.load_pack(day)
    assert pack["held_back"][u] == jobs.REFETCH_FAILED
    row = next(r for r in pack["data_quality"] if r["ticker"] == u)
    assert isinstance(row["return"], float) and u not in jobs.recorded_no_close(pack)
    again = jobs.recompute(s, store, day).data_pack()
    assert next(r for r in again["data_quality"] if r["ticker"] == u)["return"] == row["return"]
    # u has a price row for the day (its close that night), so a refusal for an unrelated difference never blames a
    # late close on it (the reviewer, 2026-12-05).
    assert jobs.late_closed(pack, store.load_panel(intraday_day=day), day) == []
    # A failed re-fetch makes the day incomplete; the guard is in late_closed itself, so the stored pack is marked
    # complete here to reach a refusal, with an unrelated real difference.
    path = tmp_path / "cache" / "results" / f"{day}.json"
    other = next(i for i, r in enumerate(pack["glance"]) if r.get("ticker") != u)
    pack["glance"][other]["return"] += 0.001
    pack["completeness"]["complete"] = True
    assert jobs.late_closed(pack, store.load_panel(intraday_day=day), day) == []
    path.write_text(json.dumps(pack, indent=1))
    with pytest.raises(ResaveRefused) as err:
        jobs.analyse(s, store, day, None, log_fn=lambda *_: None)
    assert "late close" not in str(err.value) and "had no close that night" not in str(err.value)


def test_late_closed_names_a_no_close_name_only_when_the_analysed_panel_has_its_close(panel):
    """late_closed as a pure function of the stored pack and the panel this run analysed (the planner and the reviewer,
    2026-12-05): a name held back for no close is named when that panel has a close for the day, never when the name
    is blank there. A name held back with a close that night (a failed re-fetch) is never named. By construction it
    never names a name night_panel blanks."""
    from mca.pipeline import hold_back

    day = panel.dates[-5]
    t, u = sorted(panel.meta[panel.meta["asset_class"] == "stock"].index)[:2]
    assert pd.notna(panel.close.at[day, t]) and pd.notna(panel.close.at[day, u])
    pack = {"held_back": {t: jobs.NO_CLOSE, u: jobs.REFETCH_FAILED}}
    assert jobs.late_closed(pack, panel, day) == [t]
    assert jobs.late_closed(pack, hold_back(panel, [t], day), day) == []
    assert jobs.late_closed({"held_back": {u: jobs.REFETCH_FAILED}}, panel, day) == []
    # A pack stored before `held_back`: its data_quality rows, read by the reason text.
    legacy = {"data_quality": [{"ticker": t, "reason": jobs.NO_CLOSE}, {"ticker": u, "reason": "suspect move"}]}
    assert jobs.late_closed(legacy, panel, day) == [t]
    assert jobs.late_closed(pack, panel, panel.dates[-1] + pd.Timedelta(days=30)) == []
    assert jobs.late_closed(None, panel, day) == []
    # The pack records t (completeness.held_back): night_panel blanks it, so late_closed never names it.
    recorded = {**pack, "completeness": {"held_back": {"names": [t]}}}
    assert jobs.recorded_no_close(recorded) == [t]
    assert not set(jobs.late_closed(recorded, jobs.night_panel(panel, recorded, day), day)) & {t}


def test_the_refusal_names_a_late_close_the_night_panel_missed(tmp_path, fake_sources, panel, monkeypatch):
    """The fallback (the planner, 2026-12-05), nothing patched: the stored pack's record misses a name held back for no
    close (held_back still says no close; completeness and its data_quality row do not), so night_panel does not blank
    it and the re-analysis reads its late close. The refusal says so, the run log warns, and nothing is written."""
    s, store, day, t, path, _ = _held_back_day(tmp_path, panel, monkeypatch)
    pack = json.loads((path / f"{day}.json").read_text())
    assert pack["held_back"][t].startswith(jobs.NO_CLOSE_PREFIX)
    pack["completeness"]["held_back"]["names"] = []
    next(r for r in pack["data_quality"] if r["ticker"] == t)["reason_keys"] = []
    assert jobs.recorded_no_close(pack) == []
    assert jobs.late_closed(pack, jobs.night_panel(store.load_panel(intraday_day=day), pack, day), day) == [t]
    (path / f"{day}.json").write_text(json.dumps(pack, indent=1))
    stored = {p: (path / p).read_bytes() for p in (f"{day}.json", f"{day}.pack_hash")}
    logs: list[str] = []
    with pytest.raises(ResaveRefused) as err:
        jobs.analyse(s, store, day, None, log_fn=logs.append)
    said = str(err.value)
    assert "nothing was written (the pack, its hash, the brief and the day's other rows are as stored)" in said
    assert (f"{t} had no close that night (held back); a later night inserted its close for the day (a late close), "
            f"and this re-analysis reads it. ") in said
    assert not err.value.last_digit and "last-digit" not in said
    assert (f"::warning::{day}: this re-analysis read a late close for {t}, held back for no close that night: "
            f"night_panel did not blank it (the pack's record of the night misses it)") in logs
    assert {p: (path / p).read_bytes() for p in stored} == stored


def test_a_recorded_late_close_is_never_blamed_for_another_difference(tmp_path, fake_sources, panel, monkeypatch):
    """The reviewer (2026-12-05), end to end and nothing patched: X held back for no close and recorded so, a late
    close for it on D+1, then another real difference (a macro revision). night_panel blanks X, so the re-analysis
    never reads its late close: the refusal names the macro series and never X's late close, and the log has no
    warning for it."""
    s, store, day, t, path, _ = _held_back_day(tmp_path, panel, monkeypatch)
    pack = json.loads((path / f"{day}.json").read_text())
    assert t in jobs.recorded_no_close(pack)
    assert jobs.late_closed(pack, store.load_panel(intraday_day=day), day) == [t]    # the late close is stored
    assert jobs.late_closed(pack, jobs.night_panel(store.load_panel(intraday_day=day), pack, day), day) == []
    field = next(k for k, v in pack["macro_glance"].items() if isinstance(v, float) and not k.endswith(("_as_of",)))
    pack["macro_glance"][field] += 0.25
    (path / f"{day}.json").write_text(json.dumps(pack, indent=1))
    stored = {p: (path / p).read_bytes() for p in (f"{day}.json", f"{day}.pack_hash")}
    logs: list[str] = []
    with pytest.raises(ResaveRefused) as err:
        jobs.analyse(s, store, day, None, log_fn=logs.append)
    said = str(err.value)
    assert "macro series (" in said and f"macro_glance.{field}" in said
    assert "late close" not in said and "had no close that night" not in said and f"prices for {t}" not in said
    assert not any("late close" in x for x in logs)
    assert {p: (path / p).read_bytes() for p in stored} == stored


@pytest.mark.parametrize("restate", [False, True, "from zero"])
def test_a_re_fetch_that_restates_stored_closes_says_so_in_the_run_log(tmp_path, fake_sources, panel, monkeypatch,
                                                                       restate):
    """The planner (2026-12-05): a re-fetch that changes a stored raw close on an earlier date (beyond relative 1e-9)
    logs one plain line per name, and the night's total is printed, 0 included. The rows are written as fetched
    (close and adj_close from one read); nothing is stored about it."""
    s, store = _booted(tmp_path, monkeypatch)
    day = panel.dates[-4].date()
    t = min(panel.meta[panel.meta["asset_class"] == "stock"].index)
    monkeypatch.setattr(eodhd, "corporate_actions", lambda key, d, exchange="US": {
        "splits": pd.DataFrame(), "dividends": pd.DataFrame({"code": [t]})})
    real = eodhd.history
    d1, d2 = panel.dates[-30], panel.dates[-20]
    if restate == "from zero":   # a stored close of 0: no percentage from it (the planner, 2026-12-05)
        prices = store._path("prices")
        px = pd.read_parquet(prices)
        px.loc[(px["ticker"] == t) & (pd.to_datetime(px["date"]) == d1), "close"] = 0.0
        px.to_parquet(prices)

    def history(sym, key, start=None, end=None):
        b = real(sym, key, start, end)
        if sym.rsplit(".", 1)[0] == t and end is None:
            b = real(sym, key, start, pd.Timestamp(day))
            b[["adj_close"]] = b[["adj_close"]] * 0.97          # the new basis: never a restatement
            if restate is True:     # U-B2b: d1 within the bound (written, restated), d2 over it (kept as stored)
                b.loc[d1, "close"] *= 1.0002
                b.loc[d2, "close"] *= 0.95
            b.loc[panel.dates[-10], "close"] *= 1 + 1e-12       # rounding: never counted
        return b

    monkeypatch.setattr(eodhd, "history", history)
    logs: list[str] = []
    assert jobs.run_daily(s, store, day, None, log_fn=logs.append) == 0
    said = [m for m in logs if "restated" in m]
    if restate == "from zero":
        assert said == [(f"  {t}: the source restated 1 stored close, earliest {d1.date()}, from 0 to "
                         f"{float(panel.close.at[d1, t]):g} on {d1.date()}"),
                        "  restated closes tonight: 1 stored close across 1 re-fetched name"]
    elif restate:
        assert said == [f"  {t}: the source restated 1 stored close, earliest {d1.date()}, largest change +0.0200%",
                        "  restated closes tonight: 1 stored close across 1 re-fetched name"]
        assert float(store.price_rows([t], str(d1.date()), str(d1.date()))["close"].iloc[0]) == pytest.approx(
            float(panel.close.at[d1, t]) * 1.0002)              # written as fetched
        assert float(store.price_rows([t], str(d2.date()), str(d2.date()))["close"].iloc[0]) == pytest.approx(
            float(panel.close.at[d2, t]))                       # over the bound: kept as stored
        assert any(m.startswith(f"  {t} {d2.date()}: over the bound: the stored close ") for m in logs), logs
    else:
        assert said == ["  restated closes tonight: 0 stored closes across 1 re-fetched name"]
