"""Store round trips. The Postgres test runs when MCA_TEST_DATABASE_URL points at
an empty server you are happy to create a scratch database on."""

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


@pytest.fixture()
def pg_url():
    base = os.environ.get("MCA_TEST_DATABASE_URL")
    if not base:
        pytest.skip("set MCA_TEST_DATABASE_URL to run the Postgres tests")
    import psycopg

    name = f"mca_test_{uuid.uuid4().hex[:8]}"
    with psycopg.connect(base, autocommit=True) as c:
        c.execute(f"create database {name}")
    url = psycopg.conninfo.make_conninfo(base, dbname=name)
    with psycopg.connect(url, autocommit=True) as c:
        c.execute((Path(__file__).parent / "supabase_shim.sql").read_text())
        for m in MIGRATIONS:
            c.execute(m.read_text())
    yield url
    with psycopg.connect(base, autocommit=True) as c:
        c.execute(f"drop database {name} with (force)")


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
    """A signed-in user reads briefs and market tables; an anonymous sign-in (same role) reads nothing."""
    import json

    import psycopg

    with psycopg.connect(pg_url, autocommit=True) as c:
        c.execute("insert into instruments (ticker, asset_class) values ('SPY', 'equity_index')")
        c.execute("insert into briefs (date, data_pack, text_plain) values ('2026-01-02', '{}', 'x')")
        c.execute("set role authenticated")

        def as_user(claims):
            c.execute("select set_config('request.jwt.claims', %s, false)", (json.dumps(claims) if claims else "",))
            return (c.execute("select count(*) from briefs").fetchone()[0],
                    c.execute("select count(*) from instruments").fetchone()[0])

        sub = str(uuid.uuid4())
        assert as_user({"sub": sub, "role": "authenticated", "is_anonymous": False}) == (1, 1)
        assert as_user({"sub": sub, "role": "authenticated"}) == (1, 1)  # older tokens lack the claim
        assert as_user(None) == (1, 1)
        assert as_user({"sub": sub, "role": "authenticated", "is_anonymous": True}) == (0, 0)
