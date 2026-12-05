"""Plan 2 (the planner, 2026-12-05): every writer to a stored day but the day's save only fills what is missing. A
second write of the same key with a DIFFERENT value changes no stored value, on both stores. Writers pinned
elsewhere are listed in schema/README.md ("Running a day by hand")."""

import pandas as pd
import pytest

from mca import library
from mca.store import CacheStore, PgStore

DAY = "2026-12-08"


@pytest.fixture(params=["cache", "postgres"])
def store(request, tmp_path):
    if request.param == "cache":
        s = CacheStore(tmp_path)
        (tmp_path / "results").mkdir()
        (tmp_path / "results" / f"{DAY}.json").write_text("{}")     # a stored day
        yield s
        return
    import psycopg

    url = request.getfixturevalue("pg_url")
    with psycopg.connect(url, autocommit=True) as c:
        c.execute("insert into briefs (date, data_pack, text_plain, pack_hash) values (%s, '{}', '', 'h1')", (DAY,))
    s = PgStore(url)
    yield s
    s.close()


def test_a_fund_refetch_is_written_once(store):
    assert store.save_fund_refetch("XRT", DAY, False, "first reason") is True
    assert store.save_fund_refetch("XRT", DAY, False, "second reason") is False
    assert store.stale_funds(DAY) == {"XRT": {"since": DAY, "reason": "first reason"}}


def test_a_library_version_is_written_once(store):
    e = library.load()
    tracker = next(x for x in e if x["kind"] == "tracker")
    row = library.version_row(tracker, e, None) | {"engine_version": library.VERSION}
    assert store.save_library_version(row) is True
    before = store.stored_library_versions()[(tracker["id"], 1)]
    assert store.save_library_version(row | {"statement": "another statement", "engine_version": "x"}) is False
    assert store.stored_library_versions()[(tracker["id"], 1)] == before


def test_a_board_is_written_once_per_pack(store):
    row = {"date": DAY, "pack_hash": "h1", "version": "industries/1", "board": {"asof": DAY}}
    assert store.save_board("industry_board", row) is True
    before = store.stored_board("industry_board", DAY, "h1")
    assert store.save_board("industry_board", row | {"version": "industries/2", "board": {"asof": "x"}}) is False
    assert store.stored_board("industry_board", DAY, "h1") == before


def test_first_prints_are_written_once(store):
    fp = {"series": "ICSA", "release_date": "2026-12-04", "period": "2026-11-29", "value": 221000.0,
          "vintage_date": "2026-12-04"}
    assert store.save_first_prints([fp]) == 1
    assert store.save_first_prints([fp | {"value": 999.0}]) == 0
    assert store.stored_first_prints()["ICSA"]["value"].tolist() == [221000.0]


def test_a_price_row_is_inserted_only_where_none_is_stored(store):
    """The late closes' write (jobs._write_prices): on conflict do nothing."""
    store.upsert_instruments(pd.DataFrame({"name": ["Hilton"], "asset_class": ["stock"]}, index=["HLT"]))
    row = pd.DataFrame({"ticker": ["HLT"], "date": [pd.Timestamp("2026-12-04")], "open": [1.0], "high": [1.0],
                        "low": [1.0], "close": [100.0], "adj_close": [100.0], "volume": [5.0], "source": ["eodhd"]})
    assert store.insert_prices_if_absent(row) == 1
    before = store.price_rows(["HLT"], "2026-12-04", "2026-12-04").to_json(date_format="iso")
    assert store.insert_prices_if_absent(row.assign(close=110.0, adj_close=110.0)) == 0
    assert store.price_rows(["HLT"], "2026-12-04", "2026-12-04").to_json(date_format="iso") == before


def test_usage_is_appended_and_no_entry_is_replaced(store):
    store.record_usage(DAY, {"at": "2026-12-08T23:30:00Z", "written_by": "model", "cost_usd": 0.5})
    first = store.brief_state(DAY)["usage"]
    store.record_usage(DAY, {"at": "2026-12-09T00:20:00Z", "written_by": "code", "cost_usd": 0.0})
    usage = store.brief_state(DAY)["usage"]
    assert usage[:1] == first and len(usage) == 2 and usage[1]["written_by"] == "code"
    assert pd.Timestamp(usage[0]["at"]) == pd.Timestamp("2026-12-08T23:30:00Z")
