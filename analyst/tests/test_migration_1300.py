"""Migration 1300 (brief_retimes): a retimed card is written once, by the daily job (the table owner), and read
like the other shared tables (test_demo_access.py covers the three accounts)."""

import pandas as pd
import pytest

from mca import store as st


def _row(day, card="c1", **kw):
    return {"date": day, "card_id": card, "ticker": "SPY", "outcome": "retimed", "timing": {"status": "ok", "bars": 78},
            "cause_fit": {"verdict": "fits", "reason": "r"}, "bars": 78, "retime_version": "retime/1", **kw}


def test_a_retime_is_written_once_and_read_back(pg_url):
    import psycopg
    from psycopg.errors import CheckViolation, ForeignKeyViolation

    s = st.PgStore(pg_url)
    assert s.has_retime_table() and s.stored_retimes("2026-11-30") == {}
    with psycopg.connect(pg_url, autocommit=True) as c:
        with pytest.raises(ForeignKeyViolation):           # a retime belongs to a saved day
            c.execute("insert into brief_retimes (date, card_id, outcome, timing, bars, retime_version) "
                      "values ('2026-11-30', 'c1', 'retimed', '{}', 0, 'retime/1')")
        c.execute("insert into briefs (date, data_pack, text_plain) values ('2026-11-30', '{}', '')")
    assert s.save_retime(_row("2026-11-30")) is True
    assert s.save_retime(_row("2026-11-30", outcome="never_served", cause_fit=None, bars=0)) is False   # kept
    got = s.stored_retimes(pd.Timestamp("2026-11-30"))
    assert list(got) == ["c1"] and got["c1"]["outcome"] == "retimed" and got["c1"]["cause_fit"]["verdict"] == "fits"
    assert got["c1"]["date"] == "2026-11-30" and got["c1"]["retimed_at"]
    assert s.save_retime(_row("2026-11-30", card="c2", cause_fit=None)) is True
    assert s.stored_retimes("2026-11-30")["c2"]["cause_fit"] is None
    with psycopg.connect(pg_url, autocommit=True) as c:
        for sql in ("update brief_retimes set bars = 1", "delete from brief_retimes"):
            with pytest.raises(CheckViolation):
                c.execute(sql)
        with pytest.raises(CheckViolation):
            c.execute("insert into brief_retimes (date, card_id, outcome, timing, bars, retime_version) "
                      "values ('2026-11-30', 'c3', 'late', '{}', 0, 'retime/1')")
        assert c.execute("select count(*) from brief_retimes").fetchone() == (2,)
        # The browser writes nothing; anon reads nothing.
        grants = c.execute("select grantee, privilege_type from information_schema.role_table_grants "
                           "where table_name = 'brief_retimes' and grantee in ('anon', 'authenticated')").fetchall()
        assert grants == [("authenticated", "SELECT")]
