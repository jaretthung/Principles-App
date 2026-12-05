"""Store round trips. The Postgres test runs when MCA_TEST_DATABASE_URL points at
an empty server you are happy to create a scratch database on."""

import json
import os
import uuid
from pathlib import Path

import numpy as np
import pandas as pd
import pytest

from mca import store as st
from mca.pipeline import run_day
from mca.report import render

ROOT = Path(__file__).resolve().parents[2]
MIGRATIONS = sorted((ROOT / "supabase" / "migrations").glob("*.sql"))
TICKERS = ["SPY", "QQQ", "IWM", "RSP", "TLT", "HYG", "GLD", "UUP", "VIX", "SOXX", "NVDA", "AMD", "AAPL", "XLK", "XLF", "XLE"]


def _long(panel, tickers):
    rows = []
    for t in tickers:
        bars = pd.DataFrame({"close": panel.close[t], "adj_close": panel.close[t], "volume": panel.volume[t]})
        rows.append(st.prices_long(t, bars.dropna(subset=["close"])))
    return pd.concat(rows, ignore_index=True)


def _fill(store, panel, plants):
    store.upsert_instruments(panel.meta.loc[TICKERS])
    store.upsert_prices(_long(panel, TICKERS))
    store.upsert_macro(st.macro_long(panel.macro, "synthetic"))
    store.upsert_events(pd.DataFrame([
        {"event_key": "CPI", "name": "Consumer Price Index", "date": plants.quiet[0], "time_et": "08:30",
         "actual": 0.4, "expected": 0.3, "source": "test"},
    ]))


def _check_roundtrip(store, panel, plants):
    p = store.load_panel()
    assert set(TICKERS) <= set(p.close.columns)
    assert store.macro_stored(["DGS2", "SOFR", "DGS10"]) == {"DGS2", "DGS10"}   # SOFR: never stored
    assert store.macro_stored([]) == set()
    pd.testing.assert_series_equal(p.close["NVDA"], panel.close["NVDA"], check_names=False, check_freq=False)
    assert p.events.iloc[0]["event_key"] == "CPI"
    # A later fetch with no consensus must not erase the stored value.
    store.upsert_events(pd.DataFrame([{"event_key": "CPI", "name": "Consumer Price Index",
                                       "date": plants.quiet[0], "time_et": "08:30", "source": "test"}]))
    assert float(store.load_panel().events.iloc[0]["expected"]) == pytest.approx(0.3)
    r = run_day(p, plants.chip_crash, with_relationships=True)
    store.save_day(r, render(r))
    return r


def test_cache_store_roundtrip(tmp_path, panel, plants):
    s = st.CacheStore(tmp_path)
    _fill(s, panel, plants)
    _check_roundtrip(s, panel, plants)
    assert (tmp_path / "results" / f"{plants.chip_crash.date()}.json").exists()


def test_pg_store_roundtrip(pg_url, panel, plants):
    s = st.PgStore(pg_url)
    _fill(s, panel, plants)
    r = _check_roundtrip(s, panel, plants)
    with s.conn.cursor() as cur:
        cur.execute("select count(*), count(*) filter (where flagged) from anomalies where date = %s", (r.date.date(),))
        n, f = cur.fetchone()
        assert n == len(r.results) and f == r.chance.flags
        cur.execute("select status, data_pack->'chance'->>'flags' from briefs")
        assert cur.fetchone() == ("stats_only", str(r.chance.flags))
        cur.execute("select count(*) from relationships")
        assert cur.fetchone()[0] > 0
        cur.execute("select count(*) from analog_sets where method = 'conditions'")
        assert cur.fetchone()[0] == 1
    # Saving the same day twice replaces it rather than duplicating it.
    s.save_day(r, "again")
    with s.conn.cursor() as cur:
        cur.execute("select count(*) from anomalies")
        assert cur.fetchone()[0] == len(r.results)
    s.close()


def test_row_level_security(pg_url):
    import psycopg

    me, other = str(uuid.uuid4()), str(uuid.uuid4())
    with psycopg.connect(pg_url, autocommit=True) as c:
        c.execute("insert into journal (user_id, date, text) values (%s, '2026-01-02', 'mine'), (%s, '2026-01-02', 'theirs')",
                  (me, other))
        c.execute("insert into instruments (ticker, asset_class) values ('SPY', 'equity_index')")
        c.execute("insert into app_owner (user_id) values (%s)", (me,))   # market tables: the owner's only (1100)
        c.execute("set role authenticated")
        c.execute("select set_config('request.jwt.claim.sub', %s, false)", (me,))
        assert [r[0] for r in c.execute("select text from journal").fetchall()] == ["mine"]
        assert c.execute("select count(*) from instruments").fetchone()[0] == 1
        with pytest.raises(psycopg.errors.InsufficientPrivilege):
            c.execute("insert into instruments (ticker, asset_class) values ('X', 'stock')")
        with pytest.raises(psycopg.errors.InsufficientPrivilege):
            c.execute("truncate instruments")  # TRUNCATE ignores row level security
        with pytest.raises(psycopg.errors.InsufficientPrivilege):
            c.execute("insert into journal (user_id, date, text) values (%s, '2026-01-02', 'forged')", (other,))
        c.execute("insert into journal (date, text) values ('2026-01-03', 'new')")  # user_id defaults to me
        assert c.execute("select count(*) from journal").fetchone()[0] == 2
        c.execute("reset role")
        c.execute("set role anon")
        with pytest.raises(psycopg.errors.InsufficientPrivilege):
            c.execute("select count(*) from instruments")


def test_anonymous_sessions_cannot_read(pg_url):
    """The owner reads briefs and market tables; an anonymous sign-in (same role) reads nothing, and since 1100
    neither does any other account (test_demo_access.py)."""
    import json

    import psycopg

    with psycopg.connect(pg_url, autocommit=True) as c:
        c.execute("insert into instruments (ticker, asset_class) values ('SPY', 'equity_index')")
        c.execute("insert into briefs (date, data_pack, text_plain) values ('2026-01-02', '{}', 'x')")
        sub = str(uuid.uuid4())
        c.execute("insert into app_owner (user_id) values (%s)", (sub,))
        c.execute("set role authenticated")

        def as_user(claims):
            c.execute("select set_config('request.jwt.claims', %s, false)", (json.dumps(claims) if claims else "",))
            c.execute("select set_config('request.jwt.claim.sub', %s, false)", ((claims or {}).get("sub", ""),))
            return (c.execute("select count(date) from briefs").fetchone()[0],
                    c.execute("select count(*) from instruments").fetchone()[0])

        assert as_user({"sub": sub, "role": "authenticated", "is_anonymous": False}) == (1, 1)
        assert as_user({"sub": sub, "role": "authenticated"}) == (1, 1)  # older tokens lack the claim
        assert as_user(None) == (0, 0)                                    # no signed-in user: not the owner
        assert as_user({"sub": sub, "role": "authenticated", "is_anonymous": True}) == (0, 0)


def test_brief_draft_render_and_text_are_stored_together(pg_url, panel, plants):
    """One render of the stored pack fills draft, rendered, text_final and validator; a new pack clears the render."""
    from mca.brief import pack_hash, render, sample
    from mca.pipeline import run_day

    s = st.PgStore(pg_url)
    assert s.has_brief_columns()
    res = run_day(panel, plants.chip_crash)
    s.save_day(res, "report")
    pack = json.loads(json.dumps(res.data_pack()))
    draft = sample.sample_draft(pack)
    v = s.save_brief(res.date.date(), draft)
    assert v["ok"]
    with s.conn.cursor() as cur:
        cur.execute("select status, draft, rendered, text_final, validator, pack_hash from briefs where date = %s",
                    (res.date.date(),))
        status, d2, rendered, text, val, h = cur.fetchone()
    # The hash stored with the pack at save_day, carried into the render.
    assert h == pack_hash(res.data_pack()) and rendered["pack_hash"] == h
    r = render(draft, pack, pack_hash=h)
    assert status == "validated" and d2 == draft and val["ok"]
    assert text == r.text() and rendered == json.loads(json.dumps(r.to_dict()))
    assert [(b["date"], b["status"], b["rendered"]) for b in s.stored_briefs()] == [
        (str(res.date.date()), "validated", rendered)]

    s.save_day(res, "report")  # same pack: the brief stands
    with s.conn.cursor() as cur:
        cur.execute("select status, text_final is not null from briefs where date = %s", (res.date.date(),))
        assert cur.fetchone() == ("validated", True)
        cur.execute("update briefs set data_pack = '{}' where date = %s", (res.date.date(),))
    s.conn.commit()
    s.save_day(res, "report")  # the pack differs from the one the brief was rendered from
    with s.conn.cursor() as cur:
        cur.execute("select status, draft is not null, rendered, text_final, validator from briefs where date = %s",
                    (res.date.date(),))
        assert cur.fetchone() == ("drafted", True, None, None, None)
        cur.execute("select pack_hash from briefs where date = %s", (res.date.date(),))
        assert cur.fetchone()[0] == h  # the re-saved pack is the same as the first, so is its hash
    assert s.stored_briefs() == []   # mca causes reads only briefs rendered from the pack stored now
    s.close()


def test_cache_store_saves_a_brief(tmp_path, panel, plants):
    from mca.brief import sample
    from mca.pipeline import run_day

    s = st.CacheStore(tmp_path)
    res = run_day(panel, plants.quiet[0])
    s.save_day(res, "report")
    v = s.save_brief(res.date, sample.sample_draft(json.loads(json.dumps(res.data_pack()))))
    out = json.loads((tmp_path / "results" / f"{res.date.date()}.brief.json").read_text())
    assert v["ok"] and out["status"] == "validated" and "expected by chance" in out["text_final"].splitlines()[0]
    stored = (tmp_path / "results" / f"{res.date.date()}.pack_hash").read_text().strip()
    assert stored.startswith("sha256:") and out["rendered"]["pack_hash"] == stored


def test_a_pack_without_a_stored_hash_takes_no_brief(pg_url, tmp_path, panel, plants):
    """V4. A brief rendered from a pack with no stored hash could not show which pack it was checked against."""
    from mca.brief import sample
    from mca.pipeline import run_day

    res = run_day(panel, plants.quiet[0])
    draft = sample.sample_draft(json.loads(json.dumps(res.data_pack())))
    s = st.PgStore(pg_url)
    s.save_day(res, "report")
    with s.conn.cursor() as cur:
        cur.execute("update briefs set pack_hash = null, draft = null where date = %s", (res.date.date(),))
    s.conn.commit()
    with pytest.raises(RuntimeError, match="no stored pack_hash"):
        s.save_brief(res.date.date(), draft)
    import psycopg

    assert s.conn.info.transaction_status == psycopg.pq.TransactionStatus.IDLE   # no row lock left behind
    with s.conn.cursor() as cur:
        cur.execute("select draft, rendered, status from briefs where date = %s", (res.date.date(),))
        assert cur.fetchone()[:2] == (None, None)
    s.conn.commit()
    s.save_day(res, "report")   # re-saving the day stores the hash; then the brief saves
    assert s.save_brief(res.date.date(), draft)["ok"]
    s.close()

    c = st.CacheStore(tmp_path)
    c.save_day(res, "report")
    (tmp_path / "results" / f"{res.date.date()}.pack_hash").unlink()
    with pytest.raises(RuntimeError, match="no stored pack_hash"):
        c.save_brief(res.date, draft)
    assert not (tmp_path / "results" / f"{res.date.date()}.brief.json").exists()


def test_save_day_works_before_the_brief_migration(panel, plants):
    """The live database runs the daily job before 20261129000400 is applied."""
    import psycopg

    base = os.environ.get("MCA_TEST_DATABASE_URL")
    if not base:
        pytest.skip("set MCA_TEST_DATABASE_URL to run the Postgres tests")
    name = f"mca_test_{uuid.uuid4().hex[:8]}"
    with psycopg.connect(base, autocommit=True) as c:
        c.execute(f"create database {name}")
    url = psycopg.conninfo.make_conninfo(base, dbname=name)
    try:
        with psycopg.connect(url, autocommit=True) as c:
            c.execute((Path(__file__).parent / "supabase_shim.sql").read_text())
            for m in MIGRATIONS:
                # 1200's column grants name 0400's columns: a database without 0400 never gets 1200 either,
                # and 1300, 1400 and 1600 read through 1200's can_read(); 1700 (chat) through my_access(), and its
                # month_spend_usd() reads 0400's briefs.usage.
                # Every future migration that uses can_read(), my_access() or owner_uid(), or 0400's columns, must be
                # listed here too.
                skipped = ("brief_draft_and_render", "invited_viewers", "brief_retimes", "library_and_industry_boards",
                           "morning_briefs_and_usage", "_chat")
                if not any(k in m.name for k in skipped):
                    c.execute(m.read_text())
        from mca.pipeline import run_day

        s = st.PgStore(url)
        assert not s.has_brief_columns()
        res = run_day(panel, plants.quiet[0])
        s.save_day(res, "report")
        s.save_day(res, "report again")
        with pytest.raises(RuntimeError, match="apply migration"):
            s.save_brief(res.date.date(), {})
        s.close()
    finally:
        with psycopg.connect(base, autocommit=True) as c:
            c.execute(f"drop database {name} with (force)")


def test_intraday_coverage_command_reads_the_tables(pg_url, panel, plants, monkeypatch, capsys):
    from mca import cli

    s = st.PgStore(pg_url)
    _fill(s, panel, plants)
    r = run_day(s.load_panel(), plants.chip_crash)
    s.save_day(r, "x")
    t = next(c["ticker"] for c in r.cards if c.get("ticker"))
    day = r.date
    bars = pd.DataFrame({"open": [1.0, 1.1], "high": [1.2, 1.2], "low": [0.9, 1.0], "close": [1.1, 1.15],
                         "volume": [10, 20]}, index=[day + pd.Timedelta(hours=9, minutes=30),
                                                     day + pd.Timedelta(hours=9, minutes=35)])
    s.upsert_intraday(t, bars)
    s.close()
    monkeypatch.setenv("DATABASE_URL", pg_url)
    assert cli.main(["intraday", "--brief", str(day.date())]) == 0
    out = capsys.readouterr().out
    assert "'n': 2" in out and t in out and "flagged rows in anomalies" in out
    assert f"BRIEF {day.date()}" in out and "verdict" in out and "timing" in out
    assert "'bars': 2" in out and "'briefs': 1" in out and "section digests" in out
    assert "event_reactions rows for events" in out


def _fake_intraday(panel):
    """EODHD stand-in: 5-minute bars that climb in a straight line from the prior close to the stored close."""
    from mca import clock

    def fetch(sym, key, day):
        t = sym.split(".")[0]
        d = pd.Timestamp(day)
        if t not in panel.close.columns:
            return pd.DataFrame(columns=["open", "high", "low", "close", "volume"])
        close = panel.close[t]
        i = close.index.get_loc(d)
        prior, c = float(close.iloc[i - 1]), float(close.iloc[i])
        o, end = clock.session(d)
        starts = pd.date_range(o, end - pd.Timedelta(minutes=5), freq="5min")
        px = prior + (c - prior) * np.arange(1, len(starts) + 1) / len(starts)
        opens = np.r_[prior, px[:-1]]
        return pd.DataFrame({"open": opens, "high": np.maximum(opens, px), "low": np.minimum(opens, px),
                             "close": px, "volume": 100.0}, index=starts)
    return fetch


def _daily_job_with_fake_bars(store, panel, plants, monkeypatch):
    """The daily job on a store `_fill` already holds the day for. update_day is patched to True: it stands in for the
    night's price fetch (no source is served here), so the run goes straight to timing the cards from the fake bars;
    run_daily's own fetch path runs unpatched in test_jobs (fake_sources)."""
    from mca import config, jobs

    calls = []
    fetch = _fake_intraday(panel)
    monkeypatch.setattr(jobs, "update_day", lambda *a, **k: True)
    monkeypatch.setattr(jobs.eodhd, "intraday", lambda sym, key, day: calls.append(sym) or fetch(sym, key, day))
    assert jobs.run_daily(config.Settings(), store, plants.chip_crash.date(), log_fn=lambda *_: None) == 0
    return calls


def test_daily_job_times_each_card_before_saving_the_day(tmp_path, panel, plants, monkeypatch):
    s = st.CacheStore(tmp_path)
    _fill(s, panel, plants)
    calls = _daily_job_with_fake_bars(s, panel, plants, monkeypatch)
    pack = json.loads((tmp_path / "results" / f"{plants.chip_crash.date()}.json").read_text())
    timed = [c for c in pack["cards"] if c["timing"].get("applicable")]
    assert timed, "the chip-crash day has single-instrument price cards"
    for c in timed:
        assert f"{c['ticker']}.US" in calls
        t = c["timing"]
        assert t["status"] in ("ok", "small_move"), t
        if t["status"] == "ok":
            assert t["zone"] == "America/New_York" and t["path"]["shape"] == "one_way"
            assert t["shares"]["overnight"] == pytest.approx(0.0, abs=1e-9)
    for c in pack["cards"]:
        if c["check"] == "volume":
            assert c["timing"]["applicable"] is False
    assert "Timing" in (tmp_path / "results" / f"{plants.chip_crash.date()}.txt").read_text()


def test_pg_load_sessions(pg_url, panel, plants, monkeypatch):
    s = st.PgStore(pg_url)
    _fill(s, panel, plants)
    _daily_job_with_fake_bars(s, panel, plants, monkeypatch)
    with s.conn.cursor() as cur:
        cur.execute("select data_pack->'cards' from briefs where date = %s", (plants.chip_crash.date(),))
        cards = cur.fetchone()[0]
    assert any(c["timing"].get("status") == "ok" for c in cards)
    t = next(c["ticker"] for c in cards if c["timing"].get("status") == "ok")
    sess = s.load_sessions(plants.chip_crash, [t, "NOPE"])
    assert len(sess[t]["bars"]) == 78 and sess[t]["close"] == pytest.approx(
        float(panel.close.loc[plants.chip_crash, t]))
    assert sess["NOPE"] == {"bars": sess["NOPE"]["bars"], "open": None, "close": None} and sess["NOPE"]["bars"].empty
    s.close()


def test_pg_day_status_follows_completeness_and_the_briefs_row_is_written_last(pg_url, panel, plants, monkeypatch):
    """G: has_day / day_status on Postgres; a day is complete only when its saved pack says so, and a crash
    before the briefs row leaves the day unsaved (so the next entry recomputes it)."""
    s = st.PgStore(pg_url)
    _fill(s, panel, plants)
    p = s.load_panel()
    day = plants.chip_crash
    assert s.day_status(day) is None and not s.has_day(day)
    r = run_day(p, day, with_relationships=True)
    s.save_day(r, render(r))                       # straight from run_day: completeness not recorded
    assert s.has_day(day) and s.day_status(day) == "incomplete"
    r.completeness = {"complete": False, "reasons": ["Treasury yield curve 2024 not fetched (500)"]}
    s.save_day(r, render(r))
    assert s.day_status(day) == "incomplete"
    r.completeness = {"complete": True, "reasons": []}
    s.save_day(r, render(r))
    assert s.day_status(day) == "complete"
    assert s.load_pack(day)["completeness"] == {"complete": True, "reasons": []}
    # A pack saved before the completeness key (the live 11-24 and 11-27) reads as incomplete, so the first
    # scheduled entry recomputes it instead of skipping it.
    with s.conn.cursor() as cur:
        cur.execute("update briefs set data_pack = data_pack - 'completeness' where date = %s", (day,))
    s.conn.commit()
    assert s.day_status(day) == "incomplete"
    r.completeness = {"complete": True, "reasons": []}
    s.save_day(r, render(r))
    assert s.day_status(day) == "complete"
    # No read transaction is left open after loading (so a migration's lock does not wait on a computation).
    s.load_panel()
    assert s.conn.info.transaction_status.name == "IDLE"

    # A crash after the relationships and reactions are written but before the briefs row: nothing of
    # the day is kept, because every table is in the one transaction.
    other = plants.quiet[0]
    r2 = run_day(p, other, with_relationships=True)
    r2.completeness = {"complete": True, "reasons": []}
    assert not r2.relationship_rows.empty

    def boom(result):
        raise RuntimeError("connection lost")

    monkeypatch.setattr(st, "_analog_rows", boom)
    with pytest.raises(RuntimeError):
        s.save_day(r2, render(r2))
    assert s.conn.info.transaction_status.name == "IDLE"
    with s.conn.cursor() as cur:
        cur.execute("select count(*) from relationships where date = %s", (other,))
        assert cur.fetchone()[0] == 0
    s.conn.commit()
    assert s.day_status(other) is None
    s.close()


def test_pg_a_recompute_leaves_no_stale_rows_and_keeps_a_measured_30_minute_reaction(pg_url, panel, plants):
    """G2-b. Relationships and event reactions are the day's derived rows: a recompute replaces them, but a
    30-minute reaction once measured is never replaced by a null (a failed fetch, or the prior session's bars,
    which a day's panel does not load)."""
    s = st.PgStore(pg_url)
    _fill(s, panel, plants)
    p = s.load_panel()
    day = plants.quiet[0]                          # the stored CPI release is on this day
    r = run_day(p, day, with_relationships=True)
    assert not r.reactions.empty and r.reactions["r_30m"].isna().all()   # no intraday bars stored
    s.save_day(r, render(r))
    with s.conn.cursor() as cur:
        cur.execute("insert into relationships (date, a, b, window_days, correlation) values (%s, 'OLD', 'GONE', 60, 0.5)",
                    (day,))
        cur.execute("update event_reactions set r_30m = 0.0123 where ticker = 'SPY'")
        cur.execute("select count(*) from event_reactions")
        n = cur.fetchone()[0]
    s.conn.commit()
    s.save_day(r, render(r))                       # the recompute, again with no bars
    with s.conn.cursor() as cur:
        cur.execute("select count(*) from relationships where date = %s and a = 'OLD'", (day,))
        assert cur.fetchone()[0] == 0
        cur.execute("select count(*) from relationships where date = %s", (day,))
        assert cur.fetchone()[0] == len(r.relationship_rows)
        cur.execute("select r_30m from event_reactions where ticker = 'SPY'")
        assert [row[0] for row in cur.fetchall()] == [pytest.approx(0.0123)]
        cur.execute("select count(*) from event_reactions")
        assert cur.fetchone()[0] == n
    s.conn.commit()
    s.close()


def test_bulkcheck_names_missing_us_names_and_writes_nothing(pg_url, monkeypatch, capsys):
    """Read-only: an in-universe name with no bulk row for the day fails it; a departed member does not."""
    from mca import cli
    from mca.data import eodhd

    s = st.PgStore(pg_url)
    meta = pd.DataFrame({"name": ["SPDR S&P 500", "Health Care fund", "Old Co", "Gone Inc", "Euro"],
                         "asset_class": ["etf", "etf", "stock", "stock", "fx"],
                         "is_sp500": [False, False, True, True, False], "in_universe": [True, True, False, False, True],
                         "exchange": ["US", "US", "US", "US", "FOREX"]},
                        index=["SPY", "XLV", "OLD", "GONE", "EURUSD"])
    s.upsert_instruments(meta)
    s.close()
    day = pd.Timestamp("2026-11-27")
    bulk = pd.DataFrame({"date": [day, day - pd.Timedelta(days=30)], "close": [1.0, 2.0]}, index=["SPY", "OLD"])
    monkeypatch.setattr(eodhd, "bulk_last_day", lambda key, d: bulk)
    monkeypatch.setattr(eodhd, "history", lambda sym, key, a, b: pd.DataFrame({"close": [1.0]}, index=[day]))
    monkeypatch.setattr(cli, "http_get_text", lambda url: "<table id='constituents'><tr><th>Symbol</th>"
                        "<th>Security</th><th>GICS Sector</th><th>GICS Sub-Industry</th></tr></table>")
    from mca.data import sp500

    monkeypatch.setattr(sp500,
                        "parse_members", lambda html: pd.DataFrame(index=pd.Index([], name="ticker")))
    monkeypatch.setenv("DATABASE_URL", pg_url)
    assert cli.main(["bulkcheck", "--date", "2026-11-27"]) == 1          # XLV is in the universe
    out = capsys.readouterr().out
    assert "stored US instruments: 4 (2 in_universe, 2 flagged is_sp500, 0 neither)" in out
    assert "2 flagged but no longer listed" in out
    assert "US names with no row dated 2026-11-27: 3 (1 in_universe, 2 flagged is_sp500)" in out
    assert "OLD (is_sp500; Old Co): bulk row dated 2026-10-28" in out and "NOT on the current S&P list" in out
    assert "GONE (is_sp500; Gone Inc): no bulk row" in out and "XLV (in_universe" in out
    assert "EURUSD by history: latest row 2026-11-27" in out and "event_reactions: 0 rows" in out
    s = st.PgStore(pg_url)
    assert s.price_rows(["SPY", "XLV", "OLD"], "2000-01-01", "2030-01-01").empty     # nothing written


def test_pg_a_30_minute_reaction_is_dropped_when_the_reacting_session_changed(pg_url, panel, plants):
    """G3-3. The stored value is carried only while the event's timing is the same: a time_et revised from
    before the open to after the close moves the reacting session to the next day, so the old value goes."""
    s = st.PgStore(pg_url)
    _fill(s, panel, plants)
    day = plants.quiet[0]
    r = run_day(s.load_panel(), day, with_relationships=True)
    s.save_day(r, render(r))
    new_timing = r.reactions.loc[r.reactions["ticker"] == "SPY", "timing"].iloc[0]
    other = "post" if new_timing != "post" else "pre"
    with s.conn.cursor() as cur:   # the earlier save measured it under another timing
        cur.execute("update event_reactions set r_30m = 0.0123, timing = %s where ticker = 'SPY'", (other,))
    s.conn.commit()
    s.save_day(r, render(r))
    with s.conn.cursor() as cur:
        cur.execute("select timing, r_30m from event_reactions where ticker = 'SPY'")
        assert cur.fetchall() == [(new_timing, None)]
    s.conn.commit()
    s.close()


def test_pg_a_recompute_deletes_only_its_own_day_and_events(pg_url, panel, plants):
    """G3-4. Recomputing day d replaces d's relationships and d's events' reactions, nothing else: the day
    before keeps its relationships and an unrelated event keeps its reactions."""
    s = st.PgStore(pg_url)
    _fill(s, panel, plants)
    day = plants.quiet[0]
    r = run_day(s.load_panel(), day, with_relationships=True)
    s.save_day(r, render(r))
    before = (pd.Timestamp(day) - pd.Timedelta(days=1)).date()
    far = (pd.Timestamp(day) - pd.Timedelta(days=40)).date()
    with s.conn.cursor() as cur:
        cur.execute("insert into relationships (date, a, b, window_days, correlation) values (%s, 'SPY', 'TLT', 60, -0.3)",
                    (before,))
        cur.execute("insert into calendar_events (event_key, name, date, time_et, source) "
                    "values ('UNRELATED', 'Another event', %s, '10:00', 'test') returning id", (far,))
        eid = cur.fetchone()[0]
        cur.execute("insert into event_reactions (event_id, ticker, timing, r_30m, r_close) "
                    "values (%s, 'SPY', 'during', 0.001, 0.002)", (eid,))
    s.conn.commit()
    s.save_day(r, render(r))                       # recompute d
    with s.conn.cursor() as cur:
        cur.execute("select count(*) from relationships where date = %s", (before,))
        assert cur.fetchone()[0] == 1
        cur.execute("select r_30m, r_close from event_reactions where event_id = %s", (eid,))
        assert cur.fetchall() == [(pytest.approx(0.001), pytest.approx(0.002))]
    s.conn.commit()
    s.close()


def test_usage_is_appended_and_summed_by_month(pg_url, panel, plants):
    """The nightly writer's record: each run appended to briefs.usage, the month's spending summed from it."""
    from mca.brief import sample
    from mca.pipeline import run_day

    res = run_day(panel, plants.quiet[0])
    draft = sample.sample_draft(json.loads(json.dumps(res.data_pack())))
    s = st.PgStore(pg_url)
    s.save_day(res, "report")
    d = res.date.date()
    assert s.brief_state(d) == {"status": "stats_only", "rendered": False, "usage": []}
    s.save_brief(d, draft, usage={"at": "2026-12-02T23:30:00+00:00", "written_by": "model", "cost_usd": 1.25})
    s.save_brief(d, draft, usage={"at": "2026-12-03T00:30:00+00:00", "written_by": "code", "cost_usd": 0.0})
    s.save_brief(d, draft)   # a save with no run adds nothing
    state = s.brief_state(d)
    assert state["status"] == "validated" and state["rendered"]
    got = s.stored_draft(d)   # what mca revalidate reads
    assert got["draft"] == draft and got["validator"]["ok"] and got["status"] == "validated"
    assert s.stored_draft("2001-01-02") is None
    assert [u["written_by"] for u in state["usage"]] == ["model", "code"]
    assert s.month_spend("2026-12-15T00:00:00Z") == pytest.approx(1.25)
    assert s.month_spend("2027-01-02T00:00:00Z") == 0.0
    s.save_day(res, "report")   # the same pack: the render stays
    assert s.brief_state(d)["rendered"]
    s.close()


def test_usage_is_recorded_on_its_own_before_the_save(pg_url, panel, plants):
    """record_usage commits the entry alone: a save that fails after it (here: a day with no stored hash)
    leaves the cost recorded and the row unlocked. stored_pack_hash reads the hash save_day stored."""
    from mca.brief import nightly, pack_hash, sample
    from mca.pipeline import run_day

    res = run_day(panel, plants.quiet[0])
    pack = json.loads(json.dumps(res.data_pack()))
    s = st.PgStore(pg_url)
    s.save_day(res, "report")
    d = res.date.date()
    assert s.stored_pack_hash(d) == pack_hash(res.data_pack())
    s.record_usage(d, nightly.usage_entry("model", "2026-12-02T23:30:00Z") | {"cost_usd": 2.5})
    with s.conn.cursor() as cur:
        cur.execute("update briefs set pack_hash = null where date = %s", (d,))
    s.conn.commit()
    assert s.stored_pack_hash(d) is None
    with pytest.raises(RuntimeError, match="pack_hash"):
        s.save_brief(d, sample.sample_draft(pack))
    assert s.month_spend("2026-12-15T00:00:00Z") == pytest.approx(2.5)
    assert [u["run"] for u in s.brief_state(d)["usage"]] == ["nightly"]
    with pytest.raises(KeyError):
        s.record_usage("1999-01-04", {"cost_usd": 1.0})
    s.close()


def test_owner_writes_principles_and_views_but_never_scores_or_edits_them(pg_url):
    """Migration 0500: owner rows are insert-only (status aside), scores are code-only and frozen once written."""
    import json

    import psycopg
    from psycopg.errors import CheckViolation, InsufficientPrivilege, UniqueViolation

    me, other = str(uuid.uuid4()), str(uuid.uuid4())
    spec = json.dumps({"conditions": [{"series": "z:SPY", "op": "<", "value": -3}], "target": "SPY",
                       "horizon": 5, "expect": "up"})
    with psycopg.connect(pg_url, autocommit=True) as c:
        theirs = c.execute("insert into principles (user_id, statement) values (%s, 'theirs') returning id",
                           (other,)).fetchone()[0]

        def as_owner(claims=None):
            c.execute("reset role")
            c.execute("set role authenticated")
            c.execute("select set_config('request.jwt.claims', %s, false)",
                      (json.dumps(claims or {"sub": me, "role": "authenticated"}),))
            c.execute("select set_config('request.jwt.claim.sub', %s, false)", ((claims or {"sub": me})["sub"],))

        def refused(sql, args=(), err=InsufficientPrivilege):
            with pytest.raises(err):
                c.execute(sql, args)

        # Until app_owner names an account, no account writes principles or market views.
        as_owner()
        refused("insert into principles (statement) values ('too early')")
        refused("select * from app_owner")
        c.execute("reset role")
        c.execute("insert into app_owner (user_id) values (%s)", (me,))
        refused("insert into app_owner (user_id) values (%s)", (other,), UniqueViolation)
        # A real sign-in that is not the owner writes nothing either.
        as_owner({"sub": other, "role": "authenticated"})
        refused("insert into principles (statement) values ('not the owner')")
        refused("insert into market_views (instrument, direction, horizon, reason) values ('SPY', 'up', 5, 'x')")
        c.execute("reset role")
        c.execute("set role anon")
        refused("select public.owner_uid()")

        as_owner()
        pid = c.execute("insert into principles (statement, test_spec) values ('Big drops bounce', %s) returning id",
                        (spec,)).fetchone()[0]
        assert c.execute("select user_id::text, status, in_sample from principles where id = %s",
                         (pid,)).fetchone() == (me, "draft", None)
        assert c.execute("select count(*) from principles").fetchone()[0] == 1  # not theirs
        refused("insert into principles (user_id, statement) values (%s, 'forged')", (other,))
        refused("insert into principles (statement, in_sample) values ('x', '{}')")
        refused("insert into principles (statement, status) values ('x', 'supported')")
        refused("insert into principles (statement, origin_key) values ('x', '2026-11-24|size|NVDA')")  # 0600
        refused("update principles set statement = 'edited' where id = %s", (pid,))
        refused("update principles set test_spec = '{}' where id = %s", (pid,))
        refused("update principles set in_sample = '{}' where id = %s", (pid,))
        refused("delete from principles where id = %s", (pid,))
        c.execute("update principles set status = 'testing' where id = %s", (pid,))
        refused("update principles set status = 'supported' where id = %s", (pid,))   # a verdict: code only
        refused("update principles set status = 'revised' where id = %s", (pid,))
        c.execute("update principles set status = 'retired' where id = %s", (pid,))
        refused("insert into principles (statement, test_spec) values ('x', '[1]')", err=CheckViolation)
        # A revision is a new row; only your own principle, and only once.
        new = c.execute("insert into principles (statement, supersedes_id) values ('v2', %s) returning id",
                        (pid,)).fetchone()[0]
        refused("insert into principles (statement, supersedes_id) values ('v2b', %s)", (pid,), UniqueViolation)
        refused("insert into principles (statement, supersedes_id) values ('steal', %s)", (theirs,))
        # Views: insert-only; a relative call needs a benchmark; scores are not the owner's.
        vid = c.execute("insert into market_views (instrument, direction, horizon, reason, cause_type, principle_id) "
                        "values ('SPY', 'up', 5, 'oversold', 'flows', %s) returning id", (new,)).fetchone()[0]
        c.execute("insert into market_views (instrument, benchmark, direction, horizon, reason) "
                  "values ('SOXX', 'SPY', 'under', 20, 'tariffs')")
        refused("insert into market_views (instrument, direction, horizon, reason) values ('SOXX', 'under', 5, 'x')",
                err=CheckViolation)
        refused("insert into market_views (instrument, direction, horizon, reason) values ('SPY', 'up', 5, '  ')",
                err=CheckViolation)
        refused("insert into market_views (instrument, direction, horizon, reason, hit) values ('SPY', 'up', 5, 'x', true)")
        refused("insert into market_views (instrument, direction, horizon, reason, principle_id) "
                "values ('SPY', 'up', 5, 'x', %s)", (theirs,))
        refused("update market_views set reason = 'edited' where id = %s", (vid,))
        refused("update market_views set hit = true where id = %s", (vid,))
        refused("delete from market_views where id = %s", (vid,))
        # Scores stay code-only on the older learning tables too.
        refused("insert into principle_tests (principle_id, asof, spec, result) values (%s, '2026-01-02', '{}', '{}')",
                (pid,))
        refused("insert into predictions (principle_id, trigger_date, due_date) values (%s, '2026-01-02', '2026-01-09')",
                (pid,))
        refused("update predictions set hit = true")
        # An anonymous sign-in writes nothing.
        as_owner({"sub": me, "role": "authenticated", "is_anonymous": True})
        refused("insert into market_views (instrument, direction, horizon, reason) values ('SPY', 'up', 5, 'x')")

        # The daily job (table owner) fills scores once; the fixed columns hold against it too.
        c.execute("reset role")
        c.execute("update principles set in_sample = '{\"cases\": 12}' where id = %s", (pid,))
        refused("update principles set in_sample = '{\"cases\": 13}' where id = %s", (pid,), CheckViolation)
        refused("update principles set statement = 'rewritten' where id = %s", (pid,), CheckViolation)
        c.execute("update market_views set start_date = '2026-01-02', closes_at = '2026-01-09' where id = %s", (vid,))
        refused("update market_views set closes_at = '2026-01-12' where id = %s", (vid,), CheckViolation)
        c.execute("update market_views set move = 1.2, hit = true, outcome = '{}', scored_at = now() where id = %s", (vid,))
        refused("update market_views set hit = false where id = %s", (vid,), CheckViolation)
        refused("update market_views set reason = 'rewritten' where id = %s", (vid,), CheckViolation)
        assert c.execute("select status from principles where id = %s", (pid,)).fetchone()[0] == "retired"
        c.execute("update principles set status = 'supported' where id = %s", (new,))   # the daily job may
        # Nobody deletes history, the table owner included.
        refused("delete from market_views where id = %s", (vid,), CheckViolation)
        refused("delete from principles where id = %s", (theirs,), CheckViolation)


def test_migration_0500_applies_over_rows_written_before_it():
    """The live learning tables may hold rows from the front end: 0500 keeps them and still applies."""
    import psycopg

    base = os.environ.get("MCA_TEST_DATABASE_URL")
    if not base:
        pytest.skip("set MCA_TEST_DATABASE_URL to run the Postgres tests")
    name = f"mca_test_{uuid.uuid4().hex[:8]}"
    with psycopg.connect(base, autocommit=True) as c:
        c.execute(f"create database {name}")
    url = psycopg.conninfo.make_conninfo(base, dbname=name)
    try:
        with psycopg.connect(url, autocommit=True) as c:
            c.execute((Path(__file__).parent / "supabase_shim.sql").read_text())
            i = next(i for i, m in enumerate(MIGRATIONS) if "principles_and_views" in m.name)
            before, last, after = MIGRATIONS[:i], MIGRATIONS[i], MIGRATIONS[i + 1:]
            for m in before:
                c.execute(m.read_text())
            aid = c.execute("insert into anomalies (date, check_type, subject, alpha, flagged) "
                            "values ('2026-11-24', 'size', 'NVDA', 0.01, true) returning id").fetchone()[0]
            pid = c.execute("insert into principles (user_id, statement, test_spec, origin_anomaly_id) "
                            "values (gen_random_uuid(), 'old', '[1]', %s) returning id", (aid,)).fetchone()[0]
            c.execute("insert into predictions (user_id, principle_id, trigger_date, due_date) "
                      "select user_id, id, '2026-01-02', '2026-01-09' from principles")
            c.execute(last.read_text())
            for m in after:
                c.execute(m.read_text())
            assert c.execute("select statement, origin_key from principles where id = %s",
                             (pid,)).fetchone() == ("old", "2026-11-24|size|NVDA")
            assert c.execute("select count(*) from predictions").fetchone()[0] == 1
            with pytest.raises(psycopg.errors.CheckViolation):
                c.execute("update principles set statement = 'edited' where id = %s", (pid,))
            # The old array spec does not block later updates: status, the score, and a re-saved day's anomaly.
            c.execute("update principles set status = 'testing', in_sample = '{}' where id = %s", (pid,))
            c.execute("delete from anomalies where id = %s", (aid,))
            assert c.execute("select origin_anomaly_id, origin_key, test_spec from principles where id = %s",
                             (pid,)).fetchone() == (None, "2026-11-24|size|NVDA", [1])
    finally:
        with psycopg.connect(base, autocommit=True) as c:
            c.execute(f"drop database {name} with (force)")


def test_db_init_refuses_a_database_that_holds_data_unless_it_is_named(pg_url, monkeypatch, capsys):
    """db-init applies every migration file; against the live database that would apply unapplied ones."""
    import psycopg

    from mca import cli

    monkeypatch.setenv("DATABASE_URL", pg_url)
    assert cli.main(["db-init"]) == 0 and "nothing to do" in capsys.readouterr().out
    with psycopg.connect(pg_url, autocommit=True) as c:
        c.execute("insert into instruments (ticker, asset_class) values ('SPY', 'equity_index')")
        name = c.execute("select current_database()").fetchone()[0]
    assert cli.main(["db-init", "--force"]) == 1
    out = capsys.readouterr().out
    assert "::error::refused" in out and "1 instruments" in out and name not in out
    assert cli.main(["db-init", "--force", "--database", "postgres"]) == 1
    with psycopg.connect(pg_url, autocommit=True) as c:       # nothing was applied: the row is still there
        assert c.execute("select count(*) from instruments").fetchone()[0] == 1


def test_resaving_a_day_keeps_a_principle_that_cites_one_of_its_anomalies(pg_url, panel, plants):
    """B1: save_day deletes the day's anomalies, which sets origin_anomaly_id to null; the fixed-columns
    trigger allows exactly that, and origin_key keeps the link by date|check_type|subject."""
    s = st.PgStore(pg_url)
    _fill(s, panel, plants)
    r = _check_roundtrip(s, panel, plants)
    with s.conn.cursor() as cur:
        cur.execute("select id, date::text || '|' || check_type || '|' || subject from anomalies "
                    "where flagged order by id limit 1")
        aid, key = cur.fetchone()
        cur.execute("insert into principles (user_id, statement, origin_anomaly_id) "
                    "values (gen_random_uuid(), 'from a flag', %s) returning id", (aid,))
        pid = cur.fetchone()[0]
        cur.execute("select origin_key from principles where id = %s", (pid,))
        assert cur.fetchone()[0] == key
    s.conn.commit()
    s.save_day(r, "again")                                    # refused before the fix: the whole save aborted
    with s.conn.cursor() as cur:
        cur.execute("select origin_anomaly_id, origin_key from principles where id = %s", (pid,))
        assert cur.fetchone() == (None, key)
        cur.execute("select count(*) from anomalies where date || '|' || check_type || '|' || subject = %s", (key,))
        assert cur.fetchone()[0] == 1                         # the key still finds the re-saved anomaly
        from psycopg.errors import CheckViolation
        with pytest.raises(CheckViolation):                   # but it never points somewhere new
            cur.execute("update principles set origin_anomaly_id = (select max(id) from anomalies) where id = %s",
                        (pid,))
    s.conn.rollback()
    s.close()


def _earn(source: str, actual, expected, name: str = "TXN earnings (Q3 2026)") -> dict:
    return {"event_key": "EARNINGS:TXN", "name": name, "date": "2026-10-21", "time_et": "amc", "ticker": "TXN",
            "actual": actual, "expected": expected, "unit": "EPS", "source": source,
            "source_url": f"https://{source}.example/doc"}


def _stored(store) -> dict:
    ev = store.stored_events()
    assert len(ev) == 1 and ev.iloc[0]["event_key"] == "EARNINGS:TXN"
    r = ev.iloc[0]
    return {c: (None if pd.isna(r[c]) else (float(r[c]) if c in ("actual", "expected") else r[c]))
            for c in ("source", "name", "actual", "expected", "time_et", "source_url")}


def _check_sources_never_mix(store):
    """A row from one provider is never overwritten by another; new rows are inserted with their own source."""
    store.upsert_events(pd.DataFrame([_earn("finnhub", 1.47, 1.40)]))
    before = _stored(store)
    # insert-only: the same (event_key, date) from Alpha Vantage leaves the Finnhub row exactly as it was.
    sent = store.insert_events_if_absent(pd.DataFrame([_earn("alphavantage", 1.49, 1.38, "TXN earnings (quarter ended 2026-09-30)")]))
    assert sent == 0 and _stored(store) == before       # nothing written: the count says so
    # upsert_events from another source leaves it untouched too.
    store.upsert_events(pd.DataFrame([_earn("alphavantage", 1.49, 1.38, "other name")]))
    assert _stored(store) == before
    # The same source still updates as before (and a missing value keeps the stored one).
    store.upsert_events(pd.DataFrame([_earn("finnhub", 1.50, None)]))
    after = _stored(store)
    assert after["actual"] == pytest.approx(1.50) and after["expected"] == pytest.approx(1.40) and after["source"] == "finnhub"
    # A new (event_key, date) is inserted with its own source; only earnings rows are listed.
    new = {**_earn("alphavantage", 0.9, 0.85), "date": "2019-01-23"}
    assert store.insert_events_if_absent(pd.DataFrame([new, new])) == 1      # one row written, sent twice
    store.upsert_events(pd.DataFrame([{"event_key": "CPI", "name": "CPI", "date": "2026-10-15", "source": "fred"}]))
    ev = store.stored_events().sort_values("date").reset_index(drop=True)
    assert list(ev["source"]) == ["alphavantage", "finnhub"] and set(ev["event_key"]) == {"EARNINGS:TXN"}
    assert float(ev.iloc[0]["actual"]) == pytest.approx(0.9)
    # And Finnhub arriving later for the backfilled date leaves the Alpha Vantage row as it is.
    store.upsert_events(pd.DataFrame([{**_earn("finnhub", 0.95, 0.80), "date": "2019-01-23"}]))
    old = store.stored_events().sort_values("date").iloc[0]
    assert old["source"] == "alphavantage" and float(old["expected"]) == pytest.approx(0.85)


def test_cache_store_never_mixes_earnings_sources(tmp_path):
    _check_sources_never_mix(st.CacheStore(tmp_path))


def test_pg_store_never_mixes_earnings_sources(pg_url):
    _check_sources_never_mix(st.PgStore(pg_url))


def _check_listing_day_rows(store):
    """A report dated on a name's first stored price date (Alpha Vantage's listing-day row) is left out by every
    reader of stored earnings; a name stored from the first date of the history loses nothing."""
    days = pd.bdate_range("2024-01-02", periods=10)
    store.upsert_instruments(pd.DataFrame({"name": ["Old Co", "New Co"], "asset_class": ["stock", "stock"],
                                           "is_sp500": [False, False], "in_universe": [True, True],
                                           "exchange": ["US", "US"]}, index=["OLD", "NEW"]))
    for t, ds in (("OLD", days), ("NEW", days[4:])):
        bars = pd.DataFrame({"open": 1.0, "high": 1.0, "low": 1.0, "close": 1.0, "volume": 100.0}, index=ds)
        store.upsert_prices(st.prices_long(t, bars, source="test"))

    def earn(t, d):
        return {"event_key": f"EARNINGS:{t}", "name": f"{t} earnings", "date": d, "time_et": "amc", "ticker": t,
                "actual": 1.0, "expected": 0.9, "unit": "EPS", "source": "alphavantage",
                "source_url": "https://alphavantage.example/doc"}

    store.insert_events_if_absent(pd.DataFrame([earn("OLD", days[0]), earn("OLD", days[7]),
                                                earn("NEW", days[4]), earn("NEW", days[8])]))
    want = {("EARNINGS:OLD", days[0]), ("EARNINGS:OLD", days[7]), ("EARNINGS:NEW", days[8])}

    def got(ev):
        return {(k, pd.Timestamp(d)) for k, d in zip(ev["event_key"], ev["date"], strict=True)
                if str(k).startswith("EARNINGS:")}

    assert store.listing_cut() == {"NEW": days[5]}                 # the session after NEW's first price
    assert got(store.stored_events()) == want
    assert got(store.listing_hidden()) == {("EARNINGS:NEW", days[4])}   # what the rule hides, for checking
    assert got(store.load_panel().events) == want
    # A panel loaded from a later start does not take its first date for anyone's listing.
    assert got(store.load_panel(start=str(days[6].date())).events) == want


def test_the_listing_filter_changes_a_pack_only_by_the_listing_day_row(panel):
    """The planner (2026-12-02): built through build_panel, a pack is the same with and without the filter when no
    listing-day row is stored, and with one stored, the filtered pack is the pack built without that row, while the
    unfiltered one differs (here through AMD's data-surprise history, which the row would join)."""
    from mca.brief import pack_hash

    tickers = [t for t in TICKERS if t in panel.close.columns]
    prices = _long(panel, tickers)
    first = panel.dates[300]                                   # AMD "lists" 300 sessions into the history
    prices = prices[(prices["ticker"] != "AMD") | (pd.to_datetime(prices["date"]) >= first)]
    macro = st.macro_long(panel.macro, "synthetic")
    meta = panel.meta.loc[tickers]
    day = panel.dates[-1]
    reports = [panel.dates[i] for i in range(363, len(panel.dates) - 1, 63)] + [day]

    def earn(d, surprise):
        return {"event_key": "EARNINGS:AMD", "name": "AMD earnings", "date": d, "time_et": "amc", "ticker": "AMD",
                "actual": 1.0 + surprise, "expected": 1.0, "unit": "EPS", "source": "alphavantage"}

    real = pd.DataFrame([earn(d, 0.01 * ((i % 5) - 2)) for i, d in enumerate(reports[:-1])] + [earn(day, 0.3)])
    listing = pd.DataFrame([earn(first, 2.0)])
    events = pd.concat([panel.events, real], ignore_index=True) if panel.events is not None else real

    def pack(ev, cut=None):
        return pack_hash(run_day(st.build_panel(prices, macro, meta, ev, cut=cut), day).data_pack())

    without_row = pack(events)
    assert without_row == pack(events, cut={})                 # no listing-day row: the filter changes nothing
    with_row = pd.concat([events, listing], ignore_index=True)
    assert st.listing_cut(prices) == {"AMD": panel.dates[301]}
    assert pack(with_row) == without_row                       # the filter drops exactly that row
    assert pack(with_row, cut={}) != without_row               # and the row would otherwise reach the pack


def test_cache_store_leaves_out_listing_day_reports(tmp_path):
    _check_listing_day_rows(st.CacheStore(tmp_path))


def test_pg_store_leaves_out_listing_day_reports(pg_url):
    s = st.PgStore(pg_url)
    _check_listing_day_rows(s)
    s.close()


def _macro(store) -> list[tuple]:
    if isinstance(store, st.PgStore):
        f = store._frame("select series, date, value, source from macro_series order by series, date")
    else:
        f = store._read("macro", st.MACRO_COLS).sort_values(["series", "date"])
    return [(r.series, pd.Timestamp(r.date).date().isoformat(), float(r.value), r.source) for r in f.itertuples()]


def _check_macro_insert_only(store):
    """insert_macro_if_absent never changes a stored (series, date); macro_sources reads a literal prefix."""
    m = lambda s, d, v, src: {"series": s, "date": d, "value": v, "source": src}
    store.upsert_macro(pd.DataFrame([m("news:fed", "2026-11-27", 3.0, "gdelt_doc"), m("CPIAUCSL", "2026-10-01", 324.1, "fred")]))
    before = _macro(store)
    # Same (series, date), different value and source: the stored row stays exactly as it was.
    assert store.insert_macro_if_absent(pd.DataFrame([m("news:fed", "2026-11-27", 9.0, "gdelt_gkg")])) == 0
    assert _macro(store) == before
    # A new (series, date) is inserted with its own source; a duplicate in the frame is sent once.
    new = m("news:fed", "2026-11-28", 4.0, "gdelt_gkg")
    assert store.insert_macro_if_absent(pd.DataFrame([new, new])) == 1
    assert ("news:fed", "2026-11-28", 4.0, "gdelt_gkg") in _macro(store) and len(_macro(store)) == len(before) + 1
    # Only series named with the prefix; "_" and "%" in the prefix are literal, not wildcards.
    store.upsert_macro(pd.DataFrame([m("newsXfed", "2026-11-27", 1.0, "x"), m("news_a", "2026-11-27", 1.0, "y"),
                                     m("newsza", "2026-11-27", 1.0, "z")]))
    assert store.macro_sources("news:") == {"news:fed": {"gdelt_doc", "gdelt_gkg"}}
    assert store.macro_sources("news_") == {"news_a": {"y"}}
    assert store.macro_sources("%") == {} and store.macro_sources("none:") == {}


def test_cache_store_macro_insert_only(tmp_path):
    _check_macro_insert_only(st.CacheStore(tmp_path))


def test_pg_store_macro_insert_only(pg_url):
    _check_macro_insert_only(st.PgStore(pg_url))


# The earnings-date guard (the planner, 2026-12-03): a stored company result is "date not confirmed" when it is dated
# on or before the quarter end it prints, for a name none of whose printed quarter ends is mid-month.
_END = pd.Timestamp("2024-03-31")


def _earn_row(t: str, date, end=_END, printed: bool = True) -> dict:
    name = f"{t} earnings (quarter ended {end.date()})" if printed else f"{t} earnings"
    return {"event_key": f"EARNINGS:{t}", "name": name, "date": pd.Timestamp(date), "ticker": t}


@pytest.mark.parametrize("offset", [-30, -1, 0, 1, 9, 40])
@pytest.mark.parametrize("filer", ["calendar", "52_53_week"])
@pytest.mark.parametrize("printed", [True, False])
def test_a_report_dated_on_or_before_its_printed_quarter_end_is_not_confirmed(offset, filer, printed):
    """24 shapes: the report date against the printed end, a name with or without a mid-month printed end elsewhere,
    and a row that prints its end or does not (another source). Only a printed end, a calendar-quarter name and a
    date on or before the end make a row unconfirmed."""
    rows = [_earn_row("T", _END + pd.Timedelta(days=offset), printed=printed)]
    if filer == "52_53_week":
        rows.append(_earn_row("T", "2024-06-04", end=pd.Timestamp("2024-05-12")))   # a mid-month printed end
    mask = st.unconfirmed_earnings_mask(pd.DataFrame(rows))
    assert bool(mask[0]) == (printed and filer == "calendar" and offset <= 0)
    if filer == "52_53_week":
        assert not mask[1]


def test_only_company_results_are_judged_and_an_empty_frame_gives_an_empty_mask():
    ev = pd.DataFrame([{"event_key": "CPI", "name": "CPI (quarter ended 2024-03-31)", "date": _END, "ticker": None},
                       _earn_row("T", _END)])
    assert st.unconfirmed_earnings_mask(ev).tolist() == [False, True]
    assert st.unconfirmed_earnings_mask(None).tolist() == []
    assert st.unconfirmed_earnings_mask(ev.iloc[0:0]).tolist() == []
    assert st.unconfirmed_earnings_rows(ev)["event_key"].tolist() == ["EARNINGS:T"]


def test_a_52_53_week_filer_printed_at_month_end_stays_confirmed_and_names_are_judged_apart():
    """COST-like: Alpha Vantage prints most of its ends as the month end and some as the true (mid-month) end, so
    a report dated on a printed month end is not evidence of a filled-in date. BRK-B-like: a calendar filer whose
    row sits on the quarter end is not confirmed, and its proper Saturday release is."""
    ev = pd.DataFrame([
        _earn_row("COST", "2024-05-12", end=pd.Timestamp("2024-05-12")),   # mid-month end, dated on it
        _earn_row("COST", "2024-08-31", end=pd.Timestamp("2024-08-31")),   # month-end end, dated on it
        _earn_row("BRK-B", "2024-03-31"),                                  # the period end filled in
        _earn_row("BRK-B", "2024-08-03", end=pd.Timestamp("2024-06-30")),  # a Saturday release
    ])
    assert st.unconfirmed_earnings_mask(ev).tolist() == [False, False, True, False]


# P1 (the reviewer's G1, 2026-12-10): whether a table exists no longer depends on the role's grants, and a spend read
# the role may not make raises; it is never read as $0.
def _role_without_grants(pg_url):
    import psycopg

    name = f"mca_nogrant_{uuid.uuid4().hex[:8]}"
    with psycopg.connect(pg_url, autocommit=True) as c:
        c.execute(f"create role {name} nologin")
    return name


def _drop_role(pg_url, name):
    import psycopg

    with psycopg.connect(pg_url, autocommit=True) as c:
        c.execute(f"drop owned by {name}")
        c.execute(f"drop role {name}")


def _grant(pg_url, sql):
    import psycopg

    with psycopg.connect(pg_url, autocommit=True) as c:
        c.execute(sql)


def test_spend_reads_raise_for_a_role_without_grants_and_are_never_read_as_zero(pg_url, panel, plants):
    """A role with no grant, and a role granted the tables that row level security still applies to (it is shown
    no rows, and Postgres raises nothing): every spend read raises, nothing reads $0, and each error leaves the
    connection usable. The owner, and a role with BYPASSRLS, read the real figure."""
    import psycopg

    res = run_day(panel, plants.quiet[0])
    s = st.PgStore(pg_url)
    s.save_day(res, "report")
    d = res.date.date()
    s.record_usage(d, {"at": "2026-12-02T23:30:00+00:00", "run": "nightly", "written_by": "model", "cost_usd": 1.25})
    now = "2026-12-15T00:00:00Z"
    assert s.total_month_spend(now) == pytest.approx(1.25)   # the owner
    reads = (s.month_spend, s.research_ledger, s.research_spend, s.total_month_spend,
             lambda n: st.month_spend_parts(s, n))
    role = _role_without_grants(pg_url)
    try:
        s.conn.execute(f"set role {role}")
        s.conn.commit()
        # information_schema showed this role no table, so every gate said "not applied" and the reads said $0.
        assert s.has_brief_columns() and s.has_case_table()
        for read in reads:
            with pytest.raises((psycopg.errors.InsufficientPrivilege, RuntimeError)):
                read(now)
            assert s._query("select 1") == [(1,)]   # the error left no aborted transaction behind
        # The morning editions' and the chat's spend (migrations 1600 and 1700) on their own: refused, never $0.
        for read, table in ((s.morning_spend, "morning_briefs"), (s.chat_spend, "chat_usage")):
            with pytest.raises(RuntimeError, match=rf"row level security applies to public\.{table} "):
                read(now)
            assert s._query("select 1") == [(1,)]
        _grant(pg_url, f"grant select on briefs, case_studies, episodes, analogies to {role}")
        with psycopg.connect(pg_url) as c:   # what the reads used to see: no rows, no error
            c.execute(f"set role {role}")
            assert c.execute("select count(*) from briefs").fetchone()[0] == 0
        for read in reads:   # research_spend reads only the research tables; the rest meet briefs first
            with pytest.raises(RuntimeError, match=r"row level security applies to public\.(briefs|case_studies) "):
                read(now)
            assert s._query("select 1") == [(1,)]
        with pytest.raises(RuntimeError, match="row level security applies to public.case_studies"):
            s.research_spend(now)
        _grant(pg_url, f"alter role {role} bypassrls")
        s.conn.execute(f"set role {role}")   # the attribute is read when the role is set
        s.conn.commit()
        # Every row is visible now, but the total also reads morning_usage and chat_usage: without a grant on
        # each, it raises rather than leave that spend out.
        for table in ("morning_usage", "chat_usage"):
            with pytest.raises(psycopg.errors.InsufficientPrivilege, match=f"permission denied for table {table}"):
                s.total_month_spend(now)
            assert s._query("select 1") == [(1,)]
            _grant(pg_url, f"grant select on {table} to {role}")
        assert s.total_month_spend(now) == pytest.approx(1.25)
        assert st.month_spend_parts(s, now) == {"usage": 1.25, "research_entries": 0.0, "research_tables": 0.0,
                                                "morning": 0.0, "chat": 0.0, "total": 1.25}
    finally:
        s.close()
        _drop_role(pg_url, role)


def test_tables_and_columns_that_do_not_exist_still_read_as_nothing(pg_url, panel, plants):
    import psycopg

    res = run_day(panel, plants.quiet[0])
    s = st.PgStore(pg_url)
    s.save_day(res, "report")
    with psycopg.connect(pg_url, autocommit=True) as c:
        c.execute("drop table case_studies, episodes, analogies cascade")
        c.execute("create schema elsewhere")
        c.execute("create table elsewhere.case_studies (ticker text, day date, research jsonb, hindsight jsonb, "
                  "cost_usd numeric, researched_at timestamptz)")   # another schema's table is not ours
        c.execute("insert into elsewhere.case_studies values ('X', '2026-12-01', '{}', '{}', 5, '2026-12-02')")
    assert s._columns("case_studies") == [] and not s.has_case_table()
    assert s.research_spend("2026-12-15T00:00:00Z") == 0.0 and s.cases_done() == set()
    with psycopg.connect(pg_url, autocommit=True) as c:
        c.execute("alter table briefs drop column usage")   # a dropped column is not listed
    assert "usage" not in s._columns("briefs") and not s.has_brief_columns()
    assert s.month_spend("2026-12-15T00:00:00Z") == 0.0 and s.research_ledger("2026-12-15T00:00:00Z") == []
    assert s.total_month_spend("2026-12-15T00:00:00Z") == 0.0
    s.close()


def test_the_column_check_inside_a_write_keeps_the_write(pg_url):
    """_columns runs inside writes (_copy_upsert's temp table, save_day): it neither commits nor rolls back."""
    import psycopg

    s = st.PgStore(pg_url)
    with s.conn.cursor() as cur:
        cur.execute("insert into instruments (ticker, asset_class) values ('ZZTOP', 'stock')")
    assert "ticker" in s._columns("instruments") and s.has_brief_columns()
    assert s.conn.info.transaction_status == psycopg.pq.TransactionStatus.INTRANS
    s.conn.commit()
    with psycopg.connect(pg_url) as c:
        assert c.execute("select count(*) from instruments where ticker = 'ZZTOP'").fetchone()[0] == 1
    s.close()


def test_the_force_guard_reads_the_stored_render_on_postgres(pg_url, day_results, plants):
    """The same answers as the file store's (test_nightly.check_the_force_guard_reads_the_stored_render)."""
    from test_nightly import check_the_force_guard_reads_the_stored_render

    res = day_results[plants.chip_crash]
    s = st.PgStore(pg_url)
    s.save_day(res, "report")
    day = str(res.date.date())
    check_the_force_guard_reads_the_stored_render(s, day, s.load_pack(day))
    s.close()


def test_the_mask_is_pinned_on_a_mix_of_earnings_other_and_missing_rows():
    """The planner (2026-12-05): the mask without a bool fill into a float map (a pandas deprecation in our code) gives
    what it gave before, here pinned on a mix: a calendar filer on and after its end, a 52-53 week filer (one
    mid-month end), a macro row, a result with no name and one with no date; and a frame with no company result (the
    all-NaN map that used to warn). pyproject's filterwarnings turns any such warning from mca into an error."""
    ev = pd.DataFrame([
        _earn_row("T", _END),                                                # on its end: not confirmed
        _earn_row("T", _END + pd.Timedelta(days=20)),                        # after it
        _earn_row("W", "2024-05-12", end=pd.Timestamp("2024-05-12")),        # W prints a mid-month end
        _earn_row("W", "2024-02-10"),                                        # so W is never judged a calendar filer
        {"event_key": "CPI", "name": "CPI (quarter ended 2024-03-31)", "date": _END, "ticker": None},
        {"event_key": "EARNINGS:U", "name": None, "date": _END, "ticker": "U"},
        {"event_key": "EARNINGS:V", "name": "V earnings (quarter ended 2024-03-31)", "date": pd.NaT, "ticker": "V"},
    ])
    assert st.unconfirmed_earnings_mask(ev).tolist() == [True, False, False, False, False, False, False]
    none = pd.DataFrame([{"event_key": "CPI", "name": "CPI", "date": _END, "ticker": None}])
    assert st.unconfirmed_earnings_mask(none).tolist() == [False]
