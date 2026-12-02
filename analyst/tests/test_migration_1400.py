"""Migration 1400 (library_versions, library_board, industry_board, release_first_prints, fund_refetches): code-owned, written once
by the daily job (the table owner), read like the other shared tables (test_demo_access.py covers the accounts)."""

import json

import pytest

from mca import library
from mca.library_sample import sample_entries, sample_first_prints, sample_panel

TABLES = ("library_versions", "library_board", "industry_board", "release_first_prints", "fund_refetches")
COLS = ("id", "version", "kind", "theme", "target_label", "statement", "fails_when", "chain", "test_spec", "display", "spec_text", "units",
        "regimes", "added", "note", "history", "history_error", "superseded_by", "engine_version")
JSONB = {"chain", "test_spec", "display", "history"}


@pytest.fixture(scope="module")
def rows():
    p = sample_panel()
    fps = sample_first_prints(p)
    entries = sample_entries()
    return [library.version_row(e, entries, p, fps) for e in library.current(entries)]


def _insert_version(c, r):
    vals = [json.dumps(r.get(k), default=str) if k in JSONB and r.get(k) is not None
            else library.VERSION if k == "engine_version" else r.get(k) for k in COLS]
    c.execute(f"insert into library_versions ({', '.join(COLS)}) values ({', '.join(['%s'] * len(COLS))})", vals)


def test_every_version_row_fits_and_only_superseded_by_is_ever_set(pg_url, rows):
    import psycopg
    from psycopg.errors import CheckViolation, ForeignKeyViolation

    with psycopg.connect(pg_url, autocommit=True) as c:
        for r in rows:
            _insert_version(c, r)
        assert c.execute("select count(*) from library_versions").fetchone() == (25,)
        got = c.execute("select history, test_spec from library_versions where id = 'cpi_hot_2y_up'").fetchone()
        assert got[0]["n"] == next(r for r in rows if r["id"] == "cpi_hot_2y_up")["history"]["n"]
        fwd = next(r for r in rows if r["kind"] == "forward")
        for bad in ({"fails_when": None}, {"history": None, "history_error": None}, {"units": "x"},
                    {"theme": "growth"}, {"target_label": ""}):
            with pytest.raises(CheckViolation):
                _insert_version(c, {**fwd, "version": 7, **bad})
        with pytest.raises(CheckViolation):
            _insert_version(c, {**next(r for r in rows if r["kind"] == "tracker"), "version": 7,
                                "test_spec": fwd["test_spec"]})
        with pytest.raises(ForeignKeyViolation):        # superseded by a version that does not exist
            c.execute(f"update library_versions set superseded_by = 2 where id = '{fwd['id']}'")
        _insert_version(c, {**fwd, "version": 2})
        c.execute(f"update library_versions set superseded_by = 2 where id = '{fwd['id']}' and version = 1")
        for sql in (f"update library_versions set superseded_by = null where id = '{fwd['id']}' and version = 1",
                    f"update library_versions set statement = 'x' where id = '{fwd['id']}' and version = 2",
                    f"update library_versions set superseded_by = 2, note = 'x' where id = '{fwd['id']}' and version = 1",
                    f"delete from library_versions where id = '{fwd['id']}'"):
            with pytest.raises(CheckViolation):
                c.execute(sql)
        with pytest.raises(CheckViolation):             # a version is superseded only by a later one
            c.execute(f"update library_versions set superseded_by = 1 where id = '{fwd['id']}' and version = 2")
        assert c.execute("select count(*) from library_versions where superseded_by is null").fetchone() == (25,)


@pytest.mark.parametrize("table", ["library_board", "industry_board"])
def test_a_board_is_written_once_per_day_and_pack(pg_url, table):
    import psycopg
    from psycopg.errors import CheckViolation, ForeignKeyViolation, NotNullViolation

    ins = f"insert into {table} (date, pack_hash, version, board) values (%s, %s, 'v/1', %s) on conflict do nothing"
    with psycopg.connect(pg_url, autocommit=True) as c:
        with pytest.raises(ForeignKeyViolation):        # a board belongs to a saved day
            c.execute(ins, ("2026-12-08", "sha256:a", '{"n": 1}'))
        c.execute("insert into briefs (date, data_pack, text_plain, pack_hash) "
                  "values ('2026-12-08', '{}', '', 'sha256:a')")
        assert c.execute(ins, ("2026-12-08", "sha256:a", '{"n": 1}')).rowcount == 1
        assert c.execute(ins, ("2026-12-08", "sha256:a", '{"n": 2}')).rowcount == 0     # the first snapshot is kept
        assert c.execute(f"select board from {table}").fetchone() == ({"n": 1},)
        assert c.execute(ins, ("2026-12-08", "sha256:b", '{"n": 3}')).rowcount == 1     # a redone day's new pack
        for h in (None, ""):
            with pytest.raises((CheckViolation, NotNullViolation)):
                c.execute(ins, ("2026-12-08", h, "{}"))
        with pytest.raises(CheckViolation):
            c.execute(ins, ("2026-12-08", "sha256:c", "[]"))
        for sql in (f"update {table} set board = '{{}}'", f"delete from {table}"):
            with pytest.raises(CheckViolation):
                c.execute(sql)
        # The page's read: the latest day's board for the day's current pack.
        got = c.execute(f"select b.board from {table} b join briefs r on r.date = b.date and r.pack_hash = b.pack_hash "
                        "order by b.date desc limit 1").fetchone()
        assert got == ({"n": 1},)


def test_first_prints_are_written_once_and_dated_on_their_release(pg_url):
    import psycopg
    from psycopg.errors import CheckViolation

    ins = ("insert into release_first_prints (series, release_date, period, value, vintage_date) "
           "values (%s, %s, %s, %s, %s) on conflict do nothing")
    with psycopg.connect(pg_url, autocommit=True) as c:
        assert c.execute(ins, ("CPILFESL", "2026-11-13", "2026-10-01", 0.31, "2026-11-13")).rowcount == 1
        assert c.execute(ins, ("CPILFESL", "2026-11-13", "2026-10-01", 0.4, "2026-11-13")).rowcount == 0
        for bad in (("ICSA", "2026-11-13", "2026-11-08", 220000, "2026-11-14"),    # a later vintage is not a first print
                    ("ICSA", "2026-11-13", "2026-11-20", 220000, "2026-11-13"),    # a period after its release
                    ("ICSA", "2026-11-13", "2026-11-08", float("nan"), "2026-11-13"),
                    ("icsa", "2026-11-13", "2026-11-08", 220000, "2026-11-13")):
            with pytest.raises(CheckViolation):
                c.execute(ins, bad)
        for sql in ("update release_first_prints set value = 0", "delete from release_first_prints"):
            with pytest.raises(CheckViolation):
                c.execute(sql)


def test_fund_refetches_are_written_once_and_say_which_funds_are_stale(pg_url):
    import psycopg
    from psycopg.errors import CheckViolation

    from mca.store import PgStore

    s = PgStore(pg_url)
    assert s.has_fund_refetch_table() and s.stale_funds("2026-12-08") == {}
    assert s.save_fund_refetch("XRT", "2026-12-08", False, "history not re-fetched (down)")
    assert not s.save_fund_refetch("XRT", "2026-12-08", False, "again")          # written once
    assert s.save_fund_refetch("XRT", "2026-12-09", False, "still down")
    assert s.stale_funds("2026-12-09") == {"XRT": {"since": "2026-12-08", "reason": "still down"}}
    assert s.stale_funds("2026-12-07") == {}
    assert s.save_fund_refetch("XRT", "2026-12-10", True)
    assert s.stale_funds("2026-12-10") == {} and "XRT" in s.stale_funds("2026-12-09")
    with psycopg.connect(pg_url, autocommit=True) as c:
        for sql in ("insert into fund_refetches (ticker, day, ok, reason) values ('JETS', '2026-12-08', false, null)",
                    "insert into fund_refetches (ticker, day, ok, reason) values ('JETS', '2026-12-08', true, 'x')",
                    "update fund_refetches set ok = true", "delete from fund_refetches"):
            with pytest.raises(CheckViolation):
                c.execute(sql)


def test_the_browser_reads_through_can_read_and_writes_nothing(pg_url):
    import psycopg

    with psycopg.connect(pg_url, autocommit=True) as c:
        for t in TABLES:
            grants = c.execute("select grantee, privilege_type from information_schema.role_table_grants "
                               "where table_name = %s and grantee in ('anon', 'authenticated')", (t,)).fetchall()
            assert grants == [("authenticated", "SELECT")], t
            assert c.execute("select relrowsecurity from pg_class where relname = %s", (t,)).fetchone() == (True,)
            pol = c.execute("select roles, cmd, qual from pg_policies where tablename = %s", (t,)).fetchall()
            assert len(pol) == 1 and pol[0][1] == "SELECT" and "can_read()" in pol[0][2], t
